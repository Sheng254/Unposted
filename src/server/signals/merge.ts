import 'server-only';
import type { PGlite } from '@electric-sql/pglite';
import { withAdmin, type Sql } from '@/server/db/client';
import { planCompanyMerges, type CompanyForMerge, type MergePlan } from '@/lib/signals/dedupe';
import { locationRankSql } from '@/lib/signals/location';
import { foldCompanyEvents } from './events';

const MAX_TAGS = 20;

/**
 * Finds duplicate companies (see lib/signals/dedupe.ts) and folds each group into one row:
 * signals, events, people, jobs, feedback, outreach and matches move to the keeper, missing facts are filled from the
 * duplicates, and the duplicates are deleted. One transaction, safe to run repeatedly.
 */
export async function mergeDuplicateCompanies(db?: PGlite): Promise<{ groups: number; removed: number }> {
  return withAdmin(async (sql) => {
    const companies = await sql.many<CompanyForMerge>(
      `select c.id, c.name, c.slug, nullif(c.domain, '') as domain, c.created_at as "createdAt",
              (select count(*)::int from signals s where s.company_id = c.id) as "signalCount"
         from companies c`,
    );
    const plans = planCompanyMerges(companies);
    for (const plan of plans) await applyMerge(sql, plan);
    return { groups: plans.length, removed: plans.reduce((n, p) => n + p.mergeIds.length, 0) };
  }, db);
}

async function applyMerge(sql: Sql, { keeperId, mergeIds, name, slug }: MergePlan): Promise<void> {
  const all = [keeperId, ...mergeIds];

  // Matches: keep one row per user (the keeper's if it exists, else the best score), then repoint.
  await sql.run(
    `delete from matches m
      using (
        select user_id, company_id,
               row_number() over (
                 partition by user_id
                 order by (company_id = $1) desc, dismissed desc, score desc, company_id
               ) as rank
          from matches where company_id = any($2::uuid[])
      ) ranked
      where m.user_id = ranked.user_id and m.company_id = ranked.company_id and ranked.rank > 1`,
    [keeperId, all],
  );
  await sql.run('update matches set company_id = $1 where company_id = any($2::uuid[])', [keeperId, mergeIds]);
  await sql.run('update signals set company_id = $1 where company_id = any($2::uuid[])', [keeperId, mergeIds]);
  await sql.run('update outreach set company_id = $1 where company_id = any($2::uuid[])', [keeperId, mergeIds]);
  await sql.run('update events set company_id = $1 where company_id = any($2::uuid[])', [keeperId, mergeIds]);
  await sql.run('update jobs set company_id = $1 where company_id = any($2::uuid[])', [keeperId, mergeIds]);
  // Unique per company: keep the keeper's row (or the earliest duplicate's), move the rest.
  await sql.run(
    `delete from company_people p using company_people k
      where p.company_id = any($2::uuid[]) and k.company_id = $1 and k.name = p.name`,
    [keeperId, mergeIds],
  );
  await sql.run(
    `delete from company_people p using company_people k
      where p.company_id = any($1::uuid[]) and k.company_id = any($1::uuid[]) and k.name = p.name
        and (k.created_at, k.id) < (p.created_at, p.id)`,
    [mergeIds],
  );
  await sql.run('update company_people set company_id = $1 where company_id = any($2::uuid[])', [keeperId, mergeIds]);
  await sql.run(
    `delete from feedback f using feedback k
      where f.company_id = any($2::uuid[]) and k.company_id = $1 and k.user_id = f.user_id and k.kind = f.kind`,
    [keeperId, mergeIds],
  );
  await sql.run(
    `delete from feedback f using feedback k
      where f.company_id = any($1::uuid[]) and k.company_id = any($1::uuid[]) and k.user_id = f.user_id and k.kind = f.kind
        and (k.created_at, k.id) < (f.created_at, f.id)`,
    [mergeIds],
  );
  await sql.run('update feedback set company_id = $1 where company_id = any($2::uuid[])', [keeperId, mergeIds]);
  await sql.run(
    `delete from job_snapshots s where s.company_id = any($2::uuid[])
        and exists (select 1 from job_snapshots k where k.company_id = $1 and k.captured_on = s.captured_on)`,
    [keeperId, mergeIds],
  );
  await sql.run(
    `delete from job_snapshots s where s.company_id = any($1::uuid[])
        and exists (select 1 from job_snapshots k where k.company_id = any($1::uuid[]) and k.captured_on = s.captured_on
                      and k.company_id < s.company_id)`,
    [mergeIds],
  );
  await sql.run('update job_snapshots set company_id = $1 where company_id = any($2::uuid[])', [keeperId, mergeIds]);

  // Fill the keeper's gaps from the duplicates, then drop them and take the canonical slug and name.
  await sql.run(
    `update companies k set
        website = coalesce(nullif(k.website, ''), d.website),
        domain = coalesce(nullif(k.domain, ''), d.domain),
        description = coalesce(nullif(k.description, ''), d.description, ''),
        industry = coalesce(nullif(k.industry, ''), d.industry, ''),
        location = coalesce(nullif(k.location, ''), d.location, ''),
        hq_city = case when ${locationRankSql('d.location_source')} > ${locationRankSql('k.location_source')} then d.hq_city else k.hq_city end,
        hq_country = case when ${locationRankSql('d.location_source')} > ${locationRankSql('k.location_source')} then d.hq_country else k.hq_country end,
        location_source = case when ${locationRankSql('d.location_source')} > ${locationRankSql('k.location_source')} then d.location_source else k.location_source end,
        stage = coalesce(nullif(k.stage, ''), d.stage, ''),
        size_band = coalesce(nullif(k.size_band, ''), d.size_band, ''),
        careers_url = coalesce(nullif(k.careers_url, ''), d.careers_url, ''),
        ats_provider = case when k.ats_provider = '' then coalesce(d.ats_provider, '') else k.ats_provider end,
        ats_token = case when k.ats_provider = '' then coalesce(d.ats_token, '') else k.ats_token end,
        tags = (select coalesce(array_agg(t order by first_seen), '{}') from (
                  select t, min(ord) as first_seen
                    from unnest(k.tags || d.tags) with ordinality as u(t, ord) group by t
                ) tags_in_order)[1:${MAX_TAGS}],
        last_signal_at = greatest(k.last_signal_at, d.last_signal_at)
       from (
         select max(nullif(website, '')) as website, max(nullif(domain, '')) as domain,
                max(nullif(description, '')) as description, max(nullif(industry, '')) as industry,
                max(nullif(location, '')) as location,
                (array_agg(hq_city order by ${locationRankSql('location_source')} desc))[1] as hq_city,
                (array_agg(hq_country order by ${locationRankSql('location_source')} desc))[1] as hq_country,
                (array_agg(location_source order by ${locationRankSql('location_source')} desc))[1] as location_source,
                max(nullif(stage, '')) as stage, max(nullif(size_band, '')) as size_band,
                max(nullif(careers_url, '')) as careers_url,
                (array_agg(ats_provider order by (ats_provider not in ('', 'none')) desc, (ats_provider = 'none') desc))[1] as ats_provider,
                (array_agg(ats_token order by (ats_provider not in ('', 'none')) desc, (ats_provider = 'none') desc))[1] as ats_token,
                coalesce(array_agg(t) filter (where t is not null), '{}') as tags,
                max(last_signal_at) as last_signal_at
           from companies c left join lateral unnest(c.tags) as t on true
          where c.id = any($2::uuid[])
       ) d
      where k.id = $1`,
    [keeperId, mergeIds],
  );
  await sql.run('delete from companies where id = any($1::uuid[])', [mergeIds]);
  await sql.run('update companies set name = $2, slug = $3 where id = $1', [keeperId, name, slug]);
  // Two former duplicates may each have an event for the same funding round: fold them.
  await foldCompanyEvents(sql, keeperId);
}
