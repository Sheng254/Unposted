import 'server-only';
import type { CompanyRow, EventRow, JobRow, SignalKind, SignalRow } from '@/lib/database.types';
import { adminSql } from '../db/client';
import { getCompanyEvents, getCompanyJobs } from './companies';

/**
 * Public Explore pages: companies with recent signals, readable without an account. Only shared, public data
 * (companies, signals, events, job posts) is read here. Nothing about any user, and nothing personal.
 */

export const EXPLORE_DAYS = 30;
const EXPLORE_LIMIT = 60;

export interface ExploreCompany {
  id: string;
  name: string;
  industry: string;
  location: string;
  hqCity: string;
  hqCountry: string;
  locationSource: CompanyRow['location_source'];
  website: string;
  signalCount: number;
  openRoles: number;
  latest: Pick<SignalRow, 'id' | 'title' | 'url' | 'kind' | 'source' | 'published_at'>;
}

export interface ExploreFilters {
  q?: string;
  kind?: SignalKind;
}

type Row = Omit<ExploreCompany, 'latest'> & {
  latest_id: string;
  latest_title: string;
  latest_url: string;
  latest_kind: SignalKind;
  latest_source: SignalRow['source'];
  latest_published_at: string;
};

/** Companies with a signal in the last 30 days, most recent news first. */
export async function listExploreCompanies(filters: ExploreFilters = {}): Promise<ExploreCompany[]> {
  const q = filters.q?.trim().toLowerCase().slice(0, 80) || null;
  const rows = await adminSql.many<Row>(
    `select c.id, c.name, c.industry, c.location, c.hq_city as "hqCity", c.hq_country as "hqCountry", c.location_source as "locationSource", c.website,
            recent.n as "signalCount",
            (select count(*)::int from jobs j where j.company_id = c.id and j.closed_at is null) as "openRoles",
            latest.id as latest_id, latest.title as latest_title, latest.url as latest_url,
            latest.kind as latest_kind, latest.source as latest_source, latest.published_at as latest_published_at
       from companies c
       cross join lateral (
         select count(*)::int as n from signals s
          where s.company_id = c.id and s.published_at > now() - make_interval(days => $3)
            and ($1::text is null or s.kind = $1)
       ) recent
       join lateral (
         select s.id, s.title, s.url, s.kind, s.source, s.published_at from signals s
          where s.company_id = c.id and s.published_at > now() - make_interval(days => $3)
            and ($1::text is null or s.kind = $1)
          order by s.published_at desc limit 1
       ) latest on true
      where recent.n > 0
        and ($2::text is null or exists (
          select 1 from unnest(array[c.name, c.industry, c.description, c.location] || c.tags) as f(v)
           where strpos(lower(f.v), $2) > 0
        ))
      order by latest.published_at desc
      limit $4`,
    [filters.kind ?? null, q, EXPLORE_DAYS, EXPLORE_LIMIT],
  );
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    industry: r.industry,
    location: r.location,
    hqCity: r.hqCity,
    hqCountry: r.hqCountry,
    locationSource: r.locationSource,
    website: r.website,
    signalCount: r.signalCount,
    openRoles: r.openRoles,
    latest: {
      id: r.latest_id,
      title: r.latest_title,
      url: r.latest_url,
      kind: r.latest_kind,
      source: r.latest_source,
      published_at: r.latest_published_at,
    },
  }));
}

/** One company's public facts, signals, events and open roles. */
export async function getExploreCompany(
  id: string,
): Promise<{ company: CompanyRow; signals: SignalRow[]; events: EventRow[]; jobs: JobRow[] } | null> {
  const [company, signals, events, jobs] = await Promise.all([
    adminSql.one<CompanyRow>('select * from companies where id = $1', [id]),
    adminSql.many<SignalRow>('select * from signals where company_id = $1 order by published_at desc limit 50', [id]),
    getCompanyEvents(adminSql, id),
    getCompanyJobs(adminSql, id, 20),
  ]);
  if (!company) return null;
  return { company, signals, events, jobs };
}
