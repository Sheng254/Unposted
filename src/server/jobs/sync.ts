import 'server-only';
import type { PGlite } from '@electric-sql/pglite';
import type { AtsProvider, Json } from '@/lib/database.types';
import { signalStrength } from '@/lib/signals/extract';
import { countryName } from '@/lib/taxonomy';
import { withAdmin } from '@/server/db/client';
import {
  PROVIDER_LABEL,
  PROVIDERS,
  boardMatchesCompany,
  candidateTokens,
  computeVelocity,
  dominantLocation,
  fetchBoard,
  velocityTitle,
  VELOCITY_WINDOW_DAYS,
  type AtsBoard,
  type CompanyIdentity,
} from './ats';

/**
 * Job-board sync, run after signal ingest:
 * 1. Discovery: for companies without a known board, probe Greenhouse → Lever → Ashby under tokens derived from
 *    the company's domain and name; keep a board only when it plausibly belongs to the company.
 * 2. Sync: upsert open roles, close roles that disappeared, write today's snapshot, set the company's location from
 *    its dominant job location, and record a 'hiring' signal when the company is posting roles quickly.
 */

const MAX_DISCOVERY = 40;
const DEFAULT_MAX_SYNC = 60;
const CONCURRENCY = 3;
const RECHECK_NONE_DAYS = 30;
const RESYNC_HOURS = 20;
/** Only companies with a signal this recent are worth probing. */
const DISCOVERY_RECENCY_DAYS = 90;
/** One velocity signal per company per week at most. */
const SIGNAL_COOLDOWN_DAYS = 7;
const SIGNAL_CONFIDENCE = 0.95;

export interface SyncJobBoardsOptions {
  db?: PGlite;
  /** Boards synced per run (newly discovered boards count towards it). */
  maxCompanies?: number;
  /** Discovery attempts per run (default 40). */
  maxDiscovery?: number;
  /** Stop starting new work after this long; in-flight requests still finish (each is capped at 8 s). */
  timeBudgetMs?: number;
  now?: () => number;
}

export interface SyncJobBoardsResult {
  /** Companies whose board was found this run. */
  discovered: number;
  /** Companies probed for a board this run. */
  probed: number;
  /** Boards whose jobs were synced. */
  synced: number;
  jobsUpserted: number;
  jobsClosed: number;
  hiringSignals: number;
  locationsSet: number;
  errors: number;
  /** True when the time budget ran out before all due work was done. */
  partial: boolean;
}

interface CompanyRef extends CompanyIdentity {
  id: string;
}

interface SyncTarget extends CompanyRef {
  provider: AtsProvider;
  token: string;
  location_source: string;
  /** Board already fetched during discovery this run. */
  board?: AtsBoard;
}

/** Bounded-concurrency pool that stops taking new items once `stop()` is true. Returns how many items were skipped. */
async function pool<T>(items: T[], limit: number, stop: () => boolean, fn: (item: T) => Promise<void>): Promise<number> {
  let next = 0;
  let skipped = 0;
  async function worker() {
    while (next < items.length) {
      const i = next++;
      if (stop()) {
        skipped++;
        continue;
      }
      await fn(items[i]);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return skipped;
}

function day(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

// ---------------------------------------------------------------------------
// Discovery
// ---------------------------------------------------------------------------

async function discoveryQueue(limit: number, db: PGlite | undefined): Promise<CompanyRef[]> {
  return withAdmin(
    (sql) =>
      sql.many<CompanyRef>(
        `select id, name, slug, domain from companies
          where (ats_provider = '' or (ats_provider = 'none' and (ats_checked_at is null or ats_checked_at < now() - make_interval(days => $2))))
            and last_signal_at > now() - make_interval(days => $3)
          order by (coalesce(domain, '') <> '') desc, last_signal_at desc nulls last
          limit $1`,
        [limit, RECHECK_NONE_DAYS, DISCOVERY_RECENCY_DAYS],
      ),
    db,
  );
}

interface Probe {
  found: AtsBoard | null;
  complete: boolean;
}

/** Probe providers × candidate tokens in order. `complete` is false when a request failed (so "none" is not certain). */
async function probeCompany(company: CompanyRef, signal: AbortSignal): Promise<Probe> {
  let complete = true;
  for (const candidate of candidateTokens(company)) {
    for (const provider of PROVIDERS) {
      if (signal.aborted) return { found: null, complete: false };
      try {
        const res = await fetchBoard(provider, candidate.token, { signal, withDepartments: provider === 'greenhouse' });
        if (res.status !== 'ok') continue;
        const verdict = boardMatchesCompany(res.board, company, candidate);
        if (verdict.ok) return { found: res.board, complete: true };
      } catch {
        complete = false;
      }
    }
  }
  return { found: null, complete };
}

// ---------------------------------------------------------------------------
// Sync one board
// ---------------------------------------------------------------------------

interface BoardWrite {
  upserted: number;
  closed: number;
  signal: boolean;
  locationSet: boolean;
}

async function writeBoard(target: SyncTarget, board: AtsBoard, nowMs: number, db: PGlite | undefined): Promise<BoardWrite> {
  const now = new Date(nowMs).toISOString();
  const today = day(nowMs);
  return withAdmin(async (sql) => {
    // Jobs: first_seen_at is the provider's posting date when it states one (so velocity is right on the first sync).
    const rows = board.jobs.map((j) => ({
      provider: board.provider,
      external_id: j.externalId,
      title: j.title.slice(0, 300),
      department: j.department.slice(0, 120),
      location: j.location.slice(0, 200),
      remote: j.remote,
      url: j.url,
      first_seen_at: j.postedAt && new Date(j.postedAt).getTime() <= nowMs ? j.postedAt : now,
    }));
    let upserted = 0;
    for (let i = 0; i < rows.length; i += 200) {
      const batch = rows.slice(i, i + 200);
      upserted += (
        await sql.many<{ id: string }>(
          `insert into jobs as j (company_id, provider, external_id, title, department, location, remote, url, first_seen_at, last_seen_at, closed_at)
           select $1, provider, external_id, title, department, location, remote, url, first_seen_at, $3, null
           from jsonb_to_recordset($2::jsonb) as x(
             provider text, external_id text, title text, department text, location text, remote boolean, url text, first_seen_at timestamptz
           )
           on conflict (provider, external_id) do update set
             company_id = excluded.company_id, title = excluded.title, department = excluded.department,
             location = excluded.location, remote = excluded.remote, url = excluded.url,
             last_seen_at = excluded.last_seen_at, closed_at = null
           returning id`,
          [target.id, JSON.stringify(batch), now],
        )
      ).length;
    }

    const closed = await sql.run(
      `update jobs set closed_at = $4
        where company_id = $1 and provider = $2 and closed_at is null and not (external_id = any($3::text[]))`,
      [target.id, board.provider, board.jobs.map((j) => j.externalId), now],
    );

    const open = await sql.many<{ department: string; first_seen_at: string }>(
      'select department, first_seen_at from jobs where company_id = $1 and closed_at is null',
      [target.id],
    );
    const prev = await sql.one<{ open_roles: number }>(
      `select open_roles from job_snapshots
        where company_id = $1 and captured_on <= ($2::date - $3::int)
        order by captured_on desc limit 1`,
      [target.id, today, VELOCITY_WINDOW_DAYS],
    );
    const v = computeVelocity(
      open.map((o) => ({ department: o.department, firstSeenAt: o.first_seen_at })),
      prev ? prev.open_roles : null,
      nowMs,
    );

    // new_roles: open roles first posted in the 14 days before the capture.
    await sql.run(
      `insert into job_snapshots (company_id, captured_on, open_roles, new_roles) values ($1, $2, $3, $4)
       on conflict (company_id, captured_on) do update set open_roles = excluded.open_roles, new_roles = excluded.new_roles`,
      [target.id, today, v.openRoles, v.newRoles14d],
    );

    // Location from the dominant job location, unless a job board or SEC filing already set it.
    let locationSet = false;
    const place = dominantLocation(board.jobs);
    if (place && target.location_source !== 'ats' && target.location_source !== 'sec') {
      const label = [place.city, countryName(place.country) ?? place.country].filter(Boolean).join(', ');
      locationSet =
        (await sql.run(
          `update companies set hq_city = $2, hq_country = $3, location_source = 'ats',
                  location = case when location = '' then $4 else location end
            where id = $1 and location_source not in ('ats', 'sec')`,
          [target.id, place.city, place.country, label],
        )) > 0;
    }

    await sql.run(
      `update companies set ats_provider = $2, ats_token = $3, careers_url = $4, ats_checked_at = $5 where id = $1`,
      [target.id, board.provider, board.token, board.careersUrl, now],
    );

    // Hiring velocity → one structured 'hiring' signal per company per week at most.
    let signal = false;
    if (v.triggered) {
      const recent = await sql.one<{ id: string }>(
        `select id from signals where company_id = $1 and source = 'ats' and kind = 'hiring'
            and published_at > $2::timestamptz - make_interval(days => $3) limit 1`,
        [target.id, now, SIGNAL_COOLDOWN_DAYS],
      );
      if (!recent) {
        const country = await sql.one<{ hq_country: string }>('select hq_country from companies where id = $1', [target.id]);
        const metadata: Record<string, Json> = {
          open_roles: v.openRoles,
          new_roles_14d: v.newRoles14d,
          departments: v.departments,
          provider: board.provider,
          ...(v.previousOpen !== null ? { previous_open_roles: v.previousOpen } : {}),
          ...(v.growth !== null ? { growth_pct: Math.round(v.growth * 100) } : {}),
          trigger: v.reason,
        };
        const strength = signalStrength({ kind: 'hiring', amountUsd: null, ageHours: 0, sourceScore: Math.min(1, v.newRoles14d / 20) });
        const inserted = await sql.many<{ id: string }>(
          `insert into signals (company_id, source, kind, title, url, summary, amount_usd, strength, published_at, metadata,
                                confidence, extraction, country, outlet)
           values ($1, 'ats', 'hiring', $2, $3, $4, null, $5, $6, $7::jsonb, $8, 'structured', $9, $10)
           on conflict (url) do nothing returning id`,
          [
            target.id,
            velocityTitle(v),
            `${board.careersUrl}#roles-${today}`,
            `${v.openRoles} open ${v.openRoles === 1 ? 'role' : 'roles'} on the company's ${PROVIDER_LABEL[board.provider]} job board.`,
            strength,
            now,
            JSON.stringify(metadata),
            SIGNAL_CONFIDENCE,
            country?.hq_country ?? '',
            PROVIDER_LABEL[board.provider],
          ],
        );
        signal = inserted.length > 0;
        if (signal) {
          await sql.run('update companies set last_signal_at = greatest(last_signal_at, $2::timestamptz) where id = $1', [target.id, now]);
        }
      }
    }
    return { upserted, closed, signal, locationSet };
  }, db);
}

async function markBoardGone(id: string, provider: AtsProvider, nowIso: string, db: PGlite | undefined): Promise<void> {
  await withAdmin(async (sql) => {
    await sql.run(`update jobs set closed_at = $3 where company_id = $1 and provider = $2 and closed_at is null`, [id, provider, nowIso]);
    await sql.run(
      `update companies set ats_provider = 'none', ats_token = '', careers_url = '', ats_checked_at = $2 where id = $1`,
      [id, nowIso],
    );
  }, db);
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

export async function syncJobBoards({
  db,
  maxCompanies = DEFAULT_MAX_SYNC,
  maxDiscovery = MAX_DISCOVERY,
  timeBudgetMs = 40_000,
  now = Date.now,
}: SyncJobBoardsOptions = {}): Promise<SyncJobBoardsResult> {
  const deadline = now() + timeBudgetMs;
  const controller = new AbortController();
  const budgetTimer = setTimeout(() => controller.abort(), timeBudgetMs + 2_000);
  const outOfTime = () => now() >= deadline;
  const result: SyncJobBoardsResult = {
    discovered: 0, probed: 0, synced: 0, jobsUpserted: 0, jobsClosed: 0, hiringSignals: 0, locationsSet: 0, errors: 0, partial: false,
  };

  try {
    // 1. Discovery
    const queue = await discoveryQueue(Math.min(maxDiscovery, MAX_DISCOVERY), db);
    const found: SyncTarget[] = [];
    const skippedDiscovery = await pool(queue, CONCURRENCY, outOfTime, async (company) => {
      result.probed++;
      try {
        const probe = await probeCompany(company, controller.signal);
        const checkedAt = new Date(now()).toISOString();
        const board = probe.found;
        if (board) {
          result.discovered++;
          found.push({ ...company, provider: board.provider, token: board.token, location_source: '', board });
          await withAdmin(
            (sql) =>
              sql.run(`update companies set ats_provider = $2, ats_token = $3, careers_url = $4, ats_checked_at = $5 where id = $1`, [
                company.id, board.provider, board.token, board.careersUrl, checkedAt,
              ]),
            db,
          );
        } else if (probe.complete) {
          await withAdmin(
            (sql) => sql.run(`update companies set ats_provider = 'none', ats_checked_at = $2 where id = $1`, [company.id, checkedAt]),
            db,
          );
        } else {
          result.errors++;
        }
      } catch (err) {
        result.errors++;
        console.error('[jobs] discovery failed for', company.name, err instanceof Error ? err.message : err);
      }
    });

    // 2. Sync: just-discovered boards first (already fetched), then boards due for a refresh.
    const cap = Math.max(0, maxCompanies);
    const due = await withAdmin(
      (sql) =>
        sql.many<SyncTarget>(
          `select id, name, slug, domain, ats_provider as provider, ats_token as token, location_source
             from companies
            where ats_provider in ('greenhouse', 'lever', 'ashby') and ats_token <> ''
              and (ats_checked_at is null or ats_checked_at < now() - make_interval(hours => $2))
              and not (id = any($3::uuid[]))
            order by ats_checked_at asc nulls first
            limit $1`,
          [cap, RESYNC_HOURS, found.map((f) => f.id)],
        ),
      db,
    );
    const locSources = found.length
      ? await withAdmin(
          (sql) => sql.many<{ id: string; location_source: string }>('select id, location_source from companies where id = any($1::uuid[])', [found.map((f) => f.id)]),
          db,
        )
      : [];
    for (const f of found) f.location_source = locSources.find((r) => r.id === f.id)?.location_source ?? '';
    const targets = [...found, ...due].slice(0, cap);

    const skippedSync = await pool(targets, CONCURRENCY, outOfTime, async (target) => {
      try {
        let board = target.board;
        if (!board) {
          const res = await fetchBoard(target.provider, target.token, { signal: controller.signal, withDepartments: true });
          if (res.status === 'missing') {
            await markBoardGone(target.id, target.provider, new Date(now()).toISOString(), db);
            return;
          }
          board = res.board;
        }
        const w = await writeBoard(target, board, now(), db);
        result.synced++;
        result.jobsUpserted += w.upserted;
        result.jobsClosed += w.closed;
        if (w.signal) result.hiringSignals++;
        if (w.locationSet) result.locationsSet++;
      } catch (err) {
        result.errors++;
        console.error('[jobs] sync failed for', target.name, err instanceof Error ? err.message : err);
      }
    });

    result.partial = skippedDiscovery > 0 || skippedSync > 0 || targets.length < found.length + due.length;
    return result;
  } finally {
    clearTimeout(budgetTimer);
  }
}
