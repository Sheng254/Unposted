import 'server-only';
import type { CompanyPersonRow, CompanyRow, EventRow, IngestRunRow, Json, JobRow, MatchRow, SignalKind, SignalRow } from '@/lib/database.types';
import { describeEvent, describeSignal, diversify, formatAgo, hiringLikelihood, isLocationUnknown, type JobsSummary } from '@/lib/matching/score';
import { parseEventPriors } from '@/lib/matching/priors';
import { countryName, industrySynonyms, normalizeCountry, normalizeIndustry } from '@/lib/taxonomy';
import type { Sql } from '@/server/db/client';
import { COMPANY_OUTREACH_LIMIT } from '@/server/queries/outreach';

/**
 * Page reads. Always called with the session's RLS handle (`session.db`), never an admin handle,
 * so Postgres only ever returns the caller's own matches. Nothing here fetches external sources.
 */

const MAX_LIST = 200;
const NEW_ROLE_DAYS = 14;
const TOP_MOVE_FRESH_DAYS = 14;
const TOP_MOVE_POOL = 60;

/** The latest clustered event for a company: how many outlets reported it and how sure we are. */
export type EventSummary = Pick<EventRow, 'id' | 'kind' | 'title' | 'amount_usd' | 'round' | 'location' | 'sources_count' | 'confidence' | 'first_seen_at'>;

export interface OpenRoles {
  open: number;
  /** Roles first seen in the last 14 days. */
  new14d: number;
}

export interface MatchedCompany {
  company: CompanyRow;
  match: MatchRow;
  latestSignal: SignalRow | null;
  signalCount: number;
  event: EventSummary | null;
  openRoles: OpenRoles;
  /** We could not tell where the company is or hires ("Location unknown"). */
  locationUnknown: boolean;
}

export interface MatchFilters {
  q?: string;
  kind?: SignalKind;
  minScore?: number;
  includeDismissed?: boolean;
  limit?: number;
  /** ISO code or country name ("SG", "Singapore"). */
  country?: string;
  /** Canonical industry or a synonym ("Fintech", "payments"). */
  industry?: string;
}

// ---------------------------------------------------------------------------
// Shared decoration: latest event, open roles and location certainty for many companies at once
// ---------------------------------------------------------------------------

type JobAggregate = { company_id: string; open: number; new14d: number; locations: string[]; remote: boolean };

async function loadDecorations(
  db: Sql,
  companyIds: string[],
): Promise<{ events: Map<string, EventSummary>; jobs: Map<string, JobAggregate> }> {
  if (companyIds.length === 0) return { events: new Map(), jobs: new Map() };
  const newSince = new Date(Date.now() - NEW_ROLE_DAYS * 86_400_000).toISOString();
  const [events, jobs] = await Promise.all([
    db.many<EventSummary & { company_id: string }>(
      `select distinct on (company_id) company_id, id, kind, title, amount_usd, round, location, sources_count, confidence, first_seen_at
       from events where company_id = any($1::uuid[])
       order by company_id, first_seen_at desc`,
      [companyIds],
    ),
    db.many<JobAggregate>(
      `select company_id, count(*)::int as open,
              count(*) filter (where first_seen_at >= $2)::int as new14d,
              coalesce((array_agg(distinct location) filter (where location <> ''))[1:30], '{}') as locations,
              bool_or(remote) as remote
       from jobs where closed_at is null and company_id = any($1::uuid[])
       group by company_id`,
      [companyIds, newSince],
    ),
  ]);
  return {
    events: new Map(events.map(({ company_id, ...e }) => [company_id, e])),
    jobs: new Map(jobs.map((j) => [j.company_id, j])),
  };
}

function decorate(company: CompanyRow, decorations: Awaited<ReturnType<typeof loadDecorations>>) {
  const jobs = decorations.jobs.get(company.id);
  return {
    event: decorations.events.get(company.id) ?? null,
    openRoles: { open: jobs?.open ?? 0, new14d: jobs?.new14d ?? 0 },
    locationUnknown: isLocationUnknown(company, jobs?.locations ?? []) && !jobs?.remote,
  };
}

/** Lower-case industry labels that count as the given industry filter (canonical, raw and synonyms). */
function industryTerms(industry: string | undefined): string[] | null {
  const raw = industry?.trim().toLowerCase();
  if (!raw) return null;
  const canonical = normalizeIndustry(raw);
  const terms = new Set([raw]);
  if (canonical) {
    terms.add(canonical.toLowerCase());
    for (const [syn, target] of Object.entries(industrySynonyms)) if (target === canonical) terms.add(syn);
  }
  return [...terms];
}

function countryFilter(country: string | undefined): { code: string | null; name: string | null } {
  const raw = country?.trim();
  if (!raw) return { code: null, name: null };
  const code = normalizeCountry(raw.length === 2 ? raw.toUpperCase() : raw);
  return { code, name: (code ? countryName(code) : raw)?.toLowerCase() ?? raw.toLowerCase() };
}

async function hydrate(db: Sql, ranked: RankedMatch[]): Promise<MatchedCompany[]> {
  if (ranked.length === 0) return [];
  const companyIds = ranked.map((r) => r.company_id);
  const signalIds = ranked.map((r) => r.latest_signal_id).filter((id): id is string => id !== null);
  const [companies, signals, decorations] = await Promise.all([
    db.many<CompanyRow>('select * from companies where id = any($1::uuid[])', [companyIds]),
    signalIds.length > 0 ? db.many<SignalRow>('select * from signals where id = any($1::uuid[])', [signalIds]) : Promise.resolve([]),
    loadDecorations(db, companyIds),
  ]);
  const companyById = new Map(companies.map((c) => [c.id, c]));
  const signalById = new Map(signals.map((s) => [s.id, s]));

  const rows: MatchedCompany[] = [];
  for (const { latest_signal_id, signal_count, ...match } of ranked) {
    const company = companyById.get(match.company_id);
    if (!company) continue;
    rows.push({
      company,
      match,
      latestSignal: latest_signal_id ? (signalById.get(latest_signal_id) ?? null) : null,
      signalCount: signal_count,
      ...decorate(company, decorations),
    });
  }
  return rows;
}

type RankedMatch = MatchRow & { latest_signal_id: string | null; signal_count: number };

/**
 * The user's ranked companies, highest score first. Filters apply within the user's top 200 matches;
 * `q` is a case-insensitive substring match on name, industry, description, location or any tag.
 */
export async function listMatchedCompanies(db: Sql, userId: string, filters: MatchFilters = {}): Promise<MatchedCompany[]> {
  const limit = Math.min(Math.max(filters.limit ?? 50, 1), MAX_LIST);
  const q = filters.q?.trim().toLowerCase() || null;
  const country = countryFilter(filters.country);
  const industries = industryTerms(filters.industry);
  const ranked = await db.many<RankedMatch>(
    `with top as (
       select * from matches
       where user_id = $1 and ($2::boolean or not dismissed) and ($3::int is null or score >= $3)
       order by score desc
       limit ${MAX_LIST}
     )
     select m.*, latest.id as latest_signal_id, stats.n as signal_count
     from top m
     join companies c on c.id = m.company_id
     left join lateral (
       select s.id from signals s where s.company_id = c.id order by s.published_at desc limit 1
     ) latest on true
     cross join lateral (
       select count(*)::int as n from signals s where s.company_id = c.id
     ) stats
     where ($4::text is null or exists (select 1 from signals s where s.company_id = c.id and s.kind = $4))
       and ($5::text is null or exists (
         select 1 from unnest(array[c.name, c.industry, c.description, c.location] || c.tags) as f(v)
         where strpos(lower(f.v), $5) > 0
       ))
       and ($8::text is null
            or ($7::text is not null and c.hq_country = $7)
            or ((c.hq_country = '' or $7::text is null) and strpos(lower(c.location), $8) > 0))
       and ($9::text[] is null or lower(c.industry) = any($9::text[]))
     order by m.score desc
     limit $6`,
    [userId, filters.includeDismissed ?? false, filters.minScore ?? null, filters.kind ?? null, q, limit, country.code, country.name, industries],
  );
  return hydrate(db, ranked);
}

/** One company with the user's match (if any), its signals (newest first), latest event, open roles and location certainty. */
export async function getCompanyDetail(
  db: Sql,
  userId: string,
  companyId: string,
): Promise<{
  company: CompanyRow;
  match: MatchRow | null;
  signals: SignalRow[];
  event: EventSummary | null;
  openRoles: OpenRoles;
  locationUnknown: boolean;
} | null> {
  const [company, match, signals, decorations] = await Promise.all([
    db.one<CompanyRow>('select * from companies where id = $1', [companyId]),
    db.one<MatchRow>('select * from matches where user_id = $1 and company_id = $2', [userId, companyId]),
    db.many<SignalRow>('select * from signals where company_id = $1 order by published_at desc limit 50', [companyId]),
    loadDecorations(db, [companyId]),
  ]);
  if (!company) return null;
  return { company, match, signals, ...decorate(company, decorations) };
}

/** Open roles on the company's job board, newest first. */
export async function getCompanyJobs(db: Sql, companyId: string, limit = 50): Promise<JobRow[]> {
  return db.many<JobRow>(
    'select * from jobs where company_id = $1 and closed_at is null order by first_seen_at desc limit $2',
    [companyId, Math.min(Math.max(limit, 1), 200)],
  );
}

/** People named in public signals about the company (never emails). */
export async function getCompanyPeople(db: Sql, companyId: string): Promise<CompanyPersonRow[]> {
  return db.many<CompanyPersonRow>('select * from company_people where company_id = $1 order by created_at desc limit 50', [companyId]);
}

/** Clustered events for the company, newest first. */
export async function getCompanyEvents(db: Sql, companyId: string): Promise<EventRow[]> {
  return db.many<EventRow>('select * from events where company_id = $1 order by first_seen_at desc limit 50', [companyId]);
}

// ---------------------------------------------------------------------------
// Today: the best few moves
// ---------------------------------------------------------------------------

export interface TopMove extends MatchedCompany {
  /** One line on why to reach out now, e.g. "Posted 6 new roles in the last 14 days". */
  whyNow: string;
  /** 0–1. */
  hiringLikelihood: number;
}

/**
 * The k best moves right now: fresh (signal in the last 14 days), not dismissed, no outreach yet,
 * ranked by hiring likelihood × fit, then spread across industries and event kinds.
 */
export async function listTopMoves(db: Sql, userId: string, k = 3): Promise<TopMove[]> {
  const now = new Date();
  const freshSince = new Date(now.getTime() - TOP_MOVE_FRESH_DAYS * 86_400_000).toISOString();
  const ranked = await db.many<RankedMatch>(
    `with pool as (
       select m.* from matches m
       join companies c on c.id = m.company_id
       where m.user_id = $1 and not m.dismissed and c.last_signal_at >= $2
         and not exists (select 1 from outreach o where o.user_id = m.user_id and o.company_id = m.company_id)
         -- Skip companies enough other people are already writing to, so the best moves spread out.
         and public.company_outreach_others(m.company_id) < $4
       order by m.score desc
       limit $3
     )
     select m.*, latest.id as latest_signal_id, stats.n as signal_count
     from pool m
     left join lateral (
       select s.id from signals s where s.company_id = m.company_id order by s.published_at desc limit 1
     ) latest on true
     cross join lateral (
       select count(*)::int as n from signals s where s.company_id = m.company_id
     ) stats
     order by m.score desc`,
    [userId, freshSince, TOP_MOVE_POOL, COMPANY_OUTREACH_LIMIT],
  );
  if (ranked.length === 0) return [];
  const ids = ranked.map((r) => r.company_id);
  const [rows, events, signals, priorsRow] = await Promise.all([
    hydrate(db, ranked),
    db.many<EventRow>('select * from events where company_id = any($1::uuid[]) and first_seen_at >= $2 order by first_seen_at desc limit 1000', [ids, freshSince]),
    db.many<SignalRow>('select * from signals where company_id = any($1::uuid[]) and published_at >= $2 order by published_at desc limit 1000', [ids, freshSince]),
    db.one<{ report: Json }>(`select report from quality_reports where kind = 'backtest' order by created_at desc limit 1`),
  ]);
  const priors = parseEventPriors(priorsRow?.report);
  const eventsBy = groupBy(events, (e) => e.company_id);
  const signalsBy = groupBy(signals, (s) => s.company_id);

  const scored = rows.map((row) => {
    const evs = eventsBy.get(row.company.id) ?? [];
    const sigs = signalsBy.get(row.company.id) ?? [];
    const jobs: JobsSummary = { ...row.openRoles, departments: [], locations: [], remote: false, roles: [] };
    const likelihood = hiringLikelihood({ events: evs, signals: sigs, jobs, priors, now });
    return {
      ...row,
      hiringLikelihood: Math.round(likelihood.value * 1000) / 1000,
      whyNow: likelihood.label ?? freshestLine(evs, sigs, now) ?? 'New public activity in the last two weeks',
      // A company we can't place is a weaker "best move" than one we know is in the user's area.
      // Fit leads; how likely they are to hire adjusts it. A company we can't place ranks lower.
      rank: (row.match.score / 100) * (0.5 + 0.5 * likelihood.value) * (row.locationUnknown ? 0.5 : 1),
      kind: likelihood.kind,
    };
  });
  // A "best move" must fit the user's kind of work, not just be likely to hire someone:
  // matches with a role reason come first, the rest only fill empty slots.
  const fitsRole = (r: (typeof scored)[number]) => r.match.reasons.some((x) => x.kind === 'role');
  const top = diversify(
    scored.filter((r) => r.rank > 0).sort((a, b) => Number(fitsRole(b)) - Number(fitsRole(a)) || b.rank - a.rank),
    k,
    // rank is 0–1, so +1 puts every role-relevant match ahead of the rest while keeping their order.
    (r) => ({ score: r.rank + (fitsRole(r) ? 1 : 0), industry: r.company.industry, kind: r.kind }),
  );
  return top.map(({ rank: _rank, kind: _kind, ...move }) => move);
}

function freshestLine(events: EventRow[], signals: SignalRow[], now: Date): string | null {
  const candidates = [
    ...events.map((e) => ({ at: e.first_seen_at, text: describeEvent(e) })),
    ...signals.filter((s) => !s.event_id || !events.some((e) => e.id === s.event_id)).map((s) => ({ at: s.published_at, text: describeSignal(s) })),
  ];
  if (candidates.length === 0) return null;
  const freshest = candidates.reduce((a, b) => (b.at > a.at ? b : a));
  return `${freshest.text} ${formatAgo(freshest.at, now)}`;
}

function groupBy<T>(rows: T[], key: (row: T) => string): Map<string, T[]> {
  const out = new Map<string, T[]>();
  for (const r of rows) {
    const k = key(r);
    const list = out.get(k);
    if (list) list.push(r);
    else out.set(k, [r]);
  }
  return out;
}

/** Last ingest activity for "Updated N minutes ago" and source health. */
export async function getLatestIngest(db: Sql): Promise<{ lastRunAt: string | null; lastOkAt: string | null; recent: IngestRunRow[] }> {
  const [recent, ok] = await Promise.all([
    db.many<IngestRunRow>('select * from ingest_runs order by started_at desc limit 12'),
    db.one<{ at: string }>(
      `select coalesce(finished_at, started_at) as at from ingest_runs where status = 'ok' order by started_at desc limit 1`,
    ),
  ]);
  return {
    lastRunAt: recent[0]?.started_at ?? null,
    lastOkAt: ok?.at ?? null,
    recent,
  };
}

/** Non-dismissed matches (top 200 by score) whose company has a signal newer than `sinceIso`. */
export async function countNewMatchesSince(db: Sql, userId: string, sinceIso: string): Promise<number> {
  const row = await db.one<{ n: number }>(
    `select count(*)::int as n
     from (select company_id from matches where user_id = $1 and not dismissed order by score desc limit ${MAX_LIST}) m
     join companies c on c.id = m.company_id
     where c.last_signal_at >= $2`,
    [userId, sinceIso],
  );
  return row?.n ?? 0;
}
