import 'server-only';
import type { PGlite } from '@electric-sql/pglite';
import { isTechIndustry } from '@/lib/taxonomy';
import { withAdmin } from '@/server/db/client';

/**
 * Live coverage metrics (proposal §3.9.3), recomputed after each ingest and stored in quality_reports
 * (kind 'coverage'). Percentages are 0–100 with one decimal.
 */
export interface CoverageReport {
  generated_at: string;
  companies: number;
  signals: number;
  events: number;
  people: number;
  /** Companies with a known head-office country. */
  location_known_pct: number;
  /** Companies with a known industry. */
  industry_known_pct: number;
  /** Companies with a known domain. */
  domain_known_pct: number;
  by_source: Record<
    string,
    {
      signals: number;
      avg_confidence: number;
      failures_7d: number;
      /** Latest ingest run for this source. */
      status: 'running' | 'ok' | 'error' | null;
      found: number | null;
      inserted: number | null;
      last_run_at: string | null;
      error: string | null;
    }
  >;
  by_kind: Record<string, number>;
  /** Signals by country (company home or event place), top 15. */
  by_country: Array<{ country: string; signals: number }>;
  /** Of signals with a known country, the share outside the US. */
  non_us_pct: number;
  /** Of companies with a known industry, the share outside tech. */
  non_tech_pct: number;
  /** Events that still look like a duplicate of another (same company + kind within 7 days): clustering misses. */
  duplicate_event_rate: number;
  /** Signals that were an extra report of an event already counted (what clustering removed). */
  duplicate_signal_rate: number;
  /** Events reported by two or more distinct outlets/sources. */
  corroborated_event_pct: number;
  /** Signals whose company/kind came from the LLM fallback. */
  llm_extracted_pct: number;
  /** Average signal confidence across all signals (0–1). */
  avg_confidence: number;
}

const pct = (part: number, whole: number) => (whole > 0 ? Math.round((1000 * part) / whole) / 10 : 0);
const round2 = (n: number) => Math.round(n * 100) / 100;

export async function computeCoverageReport(db?: PGlite): Promise<CoverageReport> {
  return withAdmin(async (sql) => {
    const totals = await sql.one<{
      companies: number; signals: number; events: number; people: number;
      located: number; industry_known: number; domain_known: number;
      llm: number; avg_confidence: number | null; in_events: number; corroborated: number;
    }>(
      `select
         (select count(*)::int from companies) as companies,
         (select count(*)::int from signals) as signals,
         (select count(*)::int from events) as events,
         (select count(*)::int from company_people) as people,
         (select count(*)::int from companies where hq_country <> '') as located,
         (select count(*)::int from companies where industry <> '') as industry_known,
         (select count(*)::int from companies where coalesce(domain, '') <> '') as domain_known,
         (select count(*)::int from signals where extraction = 'llm') as llm,
         (select avg(confidence)::float8 from signals) as avg_confidence,
         (select count(*)::int from signals where event_id is not null) as in_events,
         (select count(*)::int from events where sources_count > 1) as corroborated`,
    );
    if (!totals) throw new Error('coverage: no totals');

    const industries = await sql.many<{ industry: string; n: number }>(
      `select industry, count(*)::int as n from companies where industry <> '' group by industry`,
    );
    const knownIndustry = industries.reduce((s, r) => s + r.n, 0);
    const nonTech = industries.filter((r) => !isTechIndustry(r.industry)).reduce((s, r) => s + r.n, 0);

    const sources = await sql.many<{
      source: string; signals: number; avg_confidence: number | null; failures: number;
      status: 'running' | 'ok' | 'error' | null; found: number | null; inserted: number | null; last_run_at: string | null; error: string | null;
    }>(
      `with s as (select source, count(*)::int as signals, avg(confidence)::float8 as avg_confidence from signals group by source),
            f as (select source, count(*)::int as failures from ingest_runs
                   where status = 'error' and started_at > now() - interval '7 days' group by source),
            r as (select distinct on (source) source, status, found, inserted, started_at, error
                    from ingest_runs order by source, started_at desc)
       select coalesce(s.source, f.source, r.source) as source, coalesce(s.signals, 0) as signals, s.avg_confidence,
              coalesce(f.failures, 0) as failures, r.status, r.found, r.inserted, r.started_at as last_run_at, r.error
         from s full outer join f on f.source = s.source full outer join r on r.source = coalesce(s.source, f.source)
        order by 2 desc`,
    );
    const kinds = await sql.many<{ kind: string; n: number }>(`select kind, count(*)::int as n from signals group by kind order by 2 desc`);
    const countries = await sql.many<{ country: string; n: number }>(
      `select coalesce(nullif(s.country, ''), c.hq_country) as country, count(*)::int as n
         from signals s join companies c on c.id = s.company_id
        where coalesce(nullif(s.country, ''), c.hq_country) <> ''
        group by 1 order by 2 desc, 1`,
    );
    const knownCountry = countries.reduce((s, r) => s + r.n, 0);
    const us = countries.find((r) => r.country === 'US')?.n ?? 0;

    const dup = await sql.one<{ dup: number }>(
      `select count(*)::int as dup from events e
        where exists (select 1 from events o
                       where o.company_id = e.company_id and o.kind = e.kind and o.id <> e.id
                         and abs(extract(epoch from (o.first_seen_at - e.first_seen_at))) <= 7 * 86400
                         and (e.kind <> 'funding' or e.amount_usd is null or o.amount_usd is null
                              or abs(e.amount_usd - o.amount_usd)::float8 / greatest(e.amount_usd, o.amount_usd) <= 0.15))`,
    );
    const eventsWithSignals = await sql.one<{ n: number }>(`select count(distinct event_id)::int as n from signals where event_id is not null`);

    return {
      generated_at: new Date().toISOString(),
      companies: totals.companies,
      signals: totals.signals,
      events: totals.events,
      people: totals.people,
      location_known_pct: pct(totals.located, totals.companies),
      industry_known_pct: pct(totals.industry_known, totals.companies),
      domain_known_pct: pct(totals.domain_known, totals.companies),
      by_source: Object.fromEntries(
        sources.map((s) => [
          s.source,
          {
            signals: s.signals,
            avg_confidence: round2(s.avg_confidence ?? 0),
            failures_7d: s.failures,
            status: s.status,
            found: s.found,
            inserted: s.inserted,
            last_run_at: s.last_run_at,
            error: s.error,
          },
        ]),
      ),
      by_kind: Object.fromEntries(kinds.map((k) => [k.kind, k.n])),
      by_country: countries.slice(0, 15).map((c) => ({ country: c.country, signals: c.n })),
      non_us_pct: pct(knownCountry - us, knownCountry),
      non_tech_pct: pct(nonTech, knownIndustry),
      duplicate_event_rate: pct(dup?.dup ?? 0, totals.events),
      duplicate_signal_rate: pct(totals.in_events - (eventsWithSignals?.n ?? 0), totals.in_events),
      corroborated_event_pct: pct(totals.corroborated, totals.events),
      llm_extracted_pct: pct(totals.llm, totals.signals),
      avg_confidence: round2(totals.avg_confidence ?? 0),
    };
  }, db);
}

/** Stores a report in quality_reports (kind 'coverage') and returns its id. */
export async function saveCoverageReport(report: CoverageReport, db?: PGlite): Promise<string | null> {
  const row = await withAdmin(
    (sql) => sql.one<{ id: string }>(`insert into quality_reports (kind, report) values ('coverage', $1::jsonb) returning id`, [JSON.stringify(report)]),
    db,
  );
  return row?.id ?? null;
}

/** The most recent stored coverage report, or null. */
export async function latestCoverageReport(db?: PGlite): Promise<CoverageReport | null> {
  const row = await withAdmin(
    (sql) => sql.one<{ report: CoverageReport }>(`select report from quality_reports where kind = 'coverage' order by created_at desc limit 1`),
    db,
  );
  return row?.report ?? null;
}
