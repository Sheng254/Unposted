import 'server-only';
import type { PGlite } from '@electric-sql/pglite';
import type { FeedbackKind, Json, SignalKind, SignalSource } from '@/lib/database.types';
import { DEFAULT_EVENT_PRIORS, EVENT_KINDS, type EventPriors } from '@/lib/matching/priors';
import { withAdmin, type Sql } from '@/server/db/client';

/**
 * Outcome backtest: do companies with a public signal actually open more roles afterwards?
 *
 * For every company with job-board snapshots we compare open roles on the signal date with
 * 30 / 60 / 90 days later (nearest snapshots), against a control group of snapshot-covered
 * companies with no signal in the prior 60 days or during the window. Windows that have not
 * elapsed yet, or without snapshots near both ends, are skipped — never estimated.
 *
 * "Hiring" in a window = new roles ≥ max(1, 20% of the roles open at the start), where new roles
 * is the larger of the summed `new_roles` in the window and the net growth in open roles.
 */

export const WINDOWS = [30, 60, 90] as const;
type Window = (typeof WINDOWS)[number];

/** Minimum observations in a group before a rate or lift is reported. */
export const MIN_N = 5;
/** Groups smaller than this are shrunk toward the default prior. */
export const SHRINK_N = 20;
const LOOKBACK_DAYS = 400;
const CONTROL_QUIET_DAYS = 60;
const SNAPSHOT_TOLERANCE_DAYS = 10;
const CONTROL_STEP_DAYS = 7;
const MAX_SNAPSHOTS = 300_000;
const MAX_EVENTS = 100_000;

export type GroupStats = {
  n: number;
  hiring_rate: number | null;
  avg_new_roles: number | null;
  lift: number | null;
  insufficient_data: boolean;
};

export type WindowStats = Record<`d${Window}`, GroupStats>;

export type FeedbackPrecision = {
  source: string;
  positive: number;
  negative: number;
  precision: number | null;
};

export type BacktestReport = {
  generated_at: string;
  definition: string;
  insufficient_data: boolean;
  coverage: { companies_with_snapshots: number; snapshot_rows: number; events: number; signals: number };
  control: WindowStats;
  by_kind: Partial<Record<SignalKind, WindowStats>>;
  by_source: Partial<Record<SignalSource, WindowStats>>;
  /** Learned priors (0–1) for kinds with enough data only; other kinds keep their defaults. */
  event_priors: EventPriors;
  feedback_precision: FeedbackPrecision[];
};

// ---------------------------------------------------------------------------
// Pure computation (exported for tests)
// ---------------------------------------------------------------------------

export interface SnapshotPoint {
  company_id: string;
  day: string; // YYYY-MM-DD
  open_roles: number;
  new_roles: number;
}

/** One real-world occurrence of a signal for a company (an event, or a signal not yet clustered). */
export interface Occurrence {
  company_id: string;
  kind: SignalKind;
  source: SignalSource | null;
  at: string; // ISO timestamp
}

interface Snap {
  day: number;
  open: number;
  added: number;
}

interface Outcome {
  hired: boolean;
  newRoles: number;
}

const dayNumber = (isoOrDay: string): number => Math.floor(Date.parse(isoOrDay.length === 10 ? `${isoOrDay}T00:00:00Z` : isoOrDay) / 86_400_000);

function nearest(snaps: Snap[], target: number, opts: { preferBefore: boolean }): Snap | null {
  let best: Snap | null = null;
  let bestScore = Infinity;
  for (const s of snaps) {
    const d = Math.abs(s.day - target);
    if (d > SNAPSHOT_TOLERANCE_DAYS) continue;
    // Small tie-breaker so the start snapshot prefers "at or before" the signal date.
    const score = d + (opts.preferBefore && s.day > target ? 0.5 : 0);
    if (score < bestScore) {
      best = s;
      bestScore = score;
    }
  }
  return best;
}

function outcome(snaps: Snap[], start: number, window: number, today: number): Outcome | null {
  if (start + window > today) return null; // window has not elapsed
  const base = nearest(snaps, start, { preferBefore: true });
  const after = nearest(snaps, start + window, { preferBefore: false });
  if (!base || !after || after.day <= base.day) return null;
  const added = snaps.filter((s) => s.day > base.day && s.day <= after.day).reduce((sum, s) => sum + s.added, 0);
  const newRoles = Math.max(0, added, after.open - base.open);
  return { hired: newRoles >= Math.max(1, Math.ceil(0.2 * base.open)), newRoles };
}

function stats(outcomes: Outcome[], control: GroupStats | null): GroupStats {
  const n = outcomes.length;
  if (n === 0) return { n, hiring_rate: null, avg_new_roles: null, lift: null, insufficient_data: true };
  const rate = outcomes.filter((o) => o.hired).length / n;
  const avg = outcomes.reduce((s, o) => s + o.newRoles, 0) / n;
  const insufficient = n < MIN_N;
  const lift =
    !insufficient && control && !control.insufficient_data && control.hiring_rate !== null && control.hiring_rate > 0
      ? round(rate / control.hiring_rate)
      : null;
  return { n, hiring_rate: round(rate), avg_new_roles: round(avg), lift, insufficient_data: insufficient };
}

const round = (x: number) => Math.round(x * 1000) / 1000;
const windowKey = (w: Window): `d${Window}` => `d${w}`;

export interface BacktestInput {
  snapshots: SnapshotPoint[];
  occurrences: Occurrence[];
  now: Date;
}

export interface BacktestCore {
  insufficient_data: boolean;
  control: WindowStats;
  by_kind: Partial<Record<SignalKind, WindowStats>>;
  by_source: Partial<Record<SignalSource, WindowStats>>;
  event_priors: EventPriors;
  companies_with_snapshots: number;
}

export function computeBacktest({ snapshots, occurrences, now }: BacktestInput): BacktestCore {
  const today = dayNumber(now.toISOString());
  const snapsByCompany = new Map<string, Snap[]>();
  for (const s of snapshots) {
    const list = snapsByCompany.get(s.company_id) ?? [];
    list.push({ day: dayNumber(s.day), open: s.open_roles, added: s.new_roles });
    snapsByCompany.set(s.company_id, list);
  }
  for (const list of snapsByCompany.values()) list.sort((a, b) => a.day - b.day);

  const covered = occurrences.filter((o) => snapsByCompany.has(o.company_id));
  const occDaysByCompany = new Map<string, number[]>();
  for (const o of covered) {
    const list = occDaysByCompany.get(o.company_id) ?? [];
    list.push(dayNumber(o.at));
    occDaysByCompany.set(o.company_id, list);
  }

  // Control: weekly anchors per company, only where the company was quiet before and during the window.
  const control = {} as WindowStats;
  for (const w of WINDOWS) {
    const outs: Outcome[] = [];
    for (const [companyId, snaps] of snapsByCompany) {
      const events = occDaysByCompany.get(companyId) ?? [];
      const first = snaps[0].day;
      for (let anchor = first; anchor + w <= today; anchor += CONTROL_STEP_DAYS) {
        if (events.some((d) => d >= anchor - CONTROL_QUIET_DAYS && d <= anchor + w)) continue;
        const o = outcome(snaps, anchor, w, today);
        if (o) outs.push(o);
      }
    }
    control[windowKey(w)] = stats(outs, null);
  }

  const groupStats = (items: Occurrence[]): WindowStats => {
    const out = {} as WindowStats;
    for (const w of WINDOWS) {
      const outs: Outcome[] = [];
      for (const o of items) {
        const r = outcome(snapsByCompany.get(o.company_id) ?? [], dayNumber(o.at), w, today);
        if (r) outs.push(r);
      }
      out[windowKey(w)] = stats(outs, control[windowKey(w)]);
    }
    return out;
  };

  // By kind: one observation per distinct occurrence (sources collapsed).
  const byKindItems = new Map<SignalKind, Occurrence[]>();
  const seenKind = new Set<string>();
  for (const o of covered) {
    const key = `${o.company_id}|${o.kind}|${dayNumber(o.at)}`;
    if (seenKind.has(key)) continue;
    seenKind.add(key);
    byKindItems.set(o.kind, [...(byKindItems.get(o.kind) ?? []), o]);
  }
  const by_kind: Partial<Record<SignalKind, WindowStats>> = {};
  for (const [kind, items] of byKindItems) by_kind[kind] = groupStats(items);

  const bySourceItems = new Map<SignalSource, Occurrence[]>();
  const seenSource = new Set<string>();
  for (const o of covered) {
    if (!o.source) continue;
    const key = `${o.source}|${o.company_id}|${o.kind}|${dayNumber(o.at)}`;
    if (seenSource.has(key)) continue;
    seenSource.add(key);
    bySourceItems.set(o.source, [...(bySourceItems.get(o.source) ?? []), o]);
  }
  const by_source: Partial<Record<SignalSource, WindowStats>> = {};
  for (const [source, items] of bySourceItems) by_source[source] = groupStats(items);

  const event_priors = learnPriors(by_kind);
  const anySufficient = Object.values(by_kind).some((s) => WINDOWS.some((w) => !s[windowKey(w)].insufficient_data));
  const controlSufficient = WINDOWS.some((w) => !control[windowKey(w)].insufficient_data);

  return {
    insufficient_data: !(anySufficient && controlSufficient),
    control,
    by_kind,
    by_source,
    event_priors,
    companies_with_snapshots: snapsByCompany.size,
  };
}

/**
 * Per kind: hiring rate in the 60-day window (else 30, else 90), normalised so the best kind is 1,
 * then shrunk toward the default prior when n < 20. Kinds without enough data are left out.
 */
export function learnPriors(byKind: Partial<Record<SignalKind, WindowStats>>): EventPriors {
  const picked: Array<{ kind: SignalKind; rate: number; n: number }> = [];
  for (const kind of EVENT_KINDS) {
    const s = byKind[kind];
    if (!s) continue;
    const g = [s.d60, s.d30, s.d90].find((x) => !x.insufficient_data && x.hiring_rate !== null);
    if (g && g.hiring_rate !== null) picked.push({ kind, rate: g.hiring_rate, n: g.n });
  }
  const max = Math.max(0, ...picked.map((p) => p.rate));
  if (picked.length === 0 || max <= 0) return {};
  const priors: EventPriors = {};
  for (const p of picked) {
    const w = Math.min(1, p.n / SHRINK_N);
    priors[p.kind] = round(w * (p.rate / max) + (1 - w) * DEFAULT_EVENT_PRIORS[p.kind]);
  }
  return priors;
}

// ---------------------------------------------------------------------------
// Feedback precision
// ---------------------------------------------------------------------------

const POSITIVE: FeedbackKind[] = ['relevant', 'got_reply', 'got_interview'];
const NEGATIVE: FeedbackKind[] = ['not_relevant', 'wrong_company', 'not_hiring'];

async function feedbackPrecisionWith(sql: Sql): Promise<FeedbackPrecision[]> {
  // Feedback is attributed to the source of its signal, or else the company's latest signal before the feedback.
  const rows = await sql.many<{ source: string; positive: number; negative: number }>(
    `select src.source,
            count(*) filter (where f.kind = any($1::text[]))::int as positive,
            count(*) filter (where f.kind = any($2::text[]))::int as negative
     from feedback f
     cross join lateral (
       select coalesce(
         (select s.source from signals s where s.id = f.signal_id),
         (select s.source from signals s where s.company_id = f.company_id and s.published_at <= f.created_at
          order by s.published_at desc limit 1),
         'unknown'
       ) as source
     ) src
     group by src.source
     order by src.source`,
    [POSITIVE, NEGATIVE],
  );
  return rows.map((r) => ({
    source: r.source,
    positive: r.positive,
    negative: r.negative,
    precision: r.positive + r.negative > 0 ? round(r.positive / (r.positive + r.negative)) : null,
  }));
}

/** Per source: share of positive feedback (relevant / got a reply / interview) among rated companies. */
export async function feedbackPrecision(db?: PGlite): Promise<FeedbackPrecision[]> {
  return withAdmin(feedbackPrecisionWith, db);
}

// ---------------------------------------------------------------------------
// Loading + persistence
// ---------------------------------------------------------------------------

async function loadInput(sql: Sql, now: Date): Promise<{ snapshots: SnapshotPoint[]; occurrences: Occurrence[]; events: number; signals: number }> {
  const cutoff = new Date(now.getTime() - LOOKBACK_DAYS * 86_400_000).toISOString();
  const snapshots = await sql.many<SnapshotPoint>(
    `select company_id, captured_on::text as day, open_roles, new_roles
     from job_snapshots where captured_on >= $1::date
     order by company_id, captured_on limit $2`,
    [cutoff.slice(0, 10), MAX_SNAPSHOTS],
  );
  // Clustered events (one per real-world event) and the signals behind them, for snapshot-covered companies only.
  const events = await sql.many<{ company_id: string; kind: SignalKind; at: string }>(
    `select e.company_id, e.kind, e.first_seen_at as at from events e
     where e.first_seen_at >= $1 and exists (select 1 from job_snapshots j where j.company_id = e.company_id)
     order by e.first_seen_at limit $2`,
    [cutoff, MAX_EVENTS],
  );
  const signals = await sql.many<{ company_id: string; kind: SignalKind; source: SignalSource; at: string }>(
    `select s.company_id, s.kind, s.source, coalesce(e.first_seen_at, s.published_at) as at
     from signals s left join events e on e.id = s.event_id
     where s.published_at >= $1 and exists (select 1 from job_snapshots j where j.company_id = s.company_id)
     order by s.published_at limit $2`,
    [cutoff, MAX_EVENTS],
  );

  const occurrences: Occurrence[] = [
    ...events.map((e) => ({ company_id: e.company_id, kind: e.kind, source: null, at: e.at })),
    // Each signal counts for its source. A clustered signal carries its event's date, so the per-kind
    // de-duplication collapses it with the event; an unclustered signal stands in for its missing event.
    ...signals.map((s) => ({ company_id: s.company_id, kind: s.kind, source: s.source, at: s.at })),
  ];
  return { snapshots, occurrences, events: events.length, signals: signals.length };
}

const DEFINITION =
  'Hiring = new roles in the window ≥ max(1, 20% of roles open at the signal date). Control = snapshot-covered companies ' +
  'with no signal in the prior 60 days or during the window, sampled weekly. Lift = hiring rate ÷ control hiring rate. ' +
  `Groups with fewer than ${MIN_N} observations are marked insufficient.`;

/** Runs the outcome backtest, stores it as a `backtest` quality report and returns it. */
export async function runBacktest(db?: PGlite, now: Date = new Date()): Promise<BacktestReport> {
  return withAdmin(async (sql) => {
    const input = await loadInput(sql, now);
    const core = computeBacktest({ snapshots: input.snapshots, occurrences: input.occurrences, now });
    const report: BacktestReport = {
      generated_at: now.toISOString(),
      definition: DEFINITION,
      insufficient_data: core.insufficient_data,
      coverage: {
        companies_with_snapshots: core.companies_with_snapshots,
        snapshot_rows: input.snapshots.length,
        events: input.events,
        signals: input.signals,
      },
      control: core.control,
      by_kind: core.by_kind,
      by_source: core.by_source,
      event_priors: core.event_priors,
      feedback_precision: await feedbackPrecisionWith(sql),
    };
    await sql.run(`insert into quality_reports (kind, report) values ('backtest', $1::jsonb)`, [JSON.stringify(report)]);
    return report;
  }, db);
}

/** Latest stored backtest report, if any. */
export async function latestBacktest(db?: PGlite): Promise<{ report: Json; created_at: string } | null> {
  return withAdmin(
    (sql) =>
      sql.one<{ report: Json; created_at: string }>(
        `select report, created_at from quality_reports where kind = 'backtest' order by created_at desc limit 1`,
      ),
    db,
  );
}
