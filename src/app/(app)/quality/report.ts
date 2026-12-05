import type { Json } from '@/lib/database.types';

/**
 * Tolerant readers for the jsonb quality reports. The reports are written by the quality job; these
 * functions only pick out what the page shows and never invent values: a missing field stays null.
 */

type Obj = Record<string, Json | undefined>;

function isObj(v: unknown): v is Obj {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function pick(o: Obj, keys: string[]): Json | undefined {
  for (const k of keys) if (o[k] !== undefined && o[k] !== null) return o[k];
  return undefined;
}

function num(o: Obj, ...keys: string[]): number | null {
  const v = pick(o, keys);
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v))) return Number(v);
  return null;
}

function str(o: Obj, ...keys: string[]): string | null {
  const v = pick(o, keys);
  return typeof v === 'string' && v ? v : null;
}

function bool(o: Obj, ...keys: string[]): boolean | null {
  const v = pick(o, keys);
  return typeof v === 'boolean' ? v : null;
}

/** A share as a fraction 0..1. Accepts 0..1 or 0..100 inputs. */
function share(o: Obj, ...keys: string[]): number | null {
  const v = num(o, ...keys);
  if (v === null) return null;
  return v > 1 ? Math.min(v / 100, 1) : Math.max(v, 0);
}

function rows(o: Obj, ...keys: string[]): Obj[] {
  const v = pick(o, keys);
  if (Array.isArray(v)) return v.filter(isObj);
  // Also accept { key: {...} } maps, keyed by the row's name.
  if (isObj(v)) return Object.entries(v).flatMap(([name, row]) => (isObj(row) ? [{ name, ...row }] : []));
  return [];
}

export interface SourceHealth {
  source: string;
  ok: boolean | null;
  lastRunAt: string | null;
  found: number | null;
  inserted: number | null;
  error: string | null;
}

export interface CountryShare {
  country: string;
  companies: number;
}

export interface Coverage {
  companies: number | null;
  signals: number | null;
  locationKnown: number | null;
  industryKnown: number | null;
  domainKnown: number | null;
  nonUs: number | null;
  nonTech: number | null;
  duplicateRate: number | null;
  sources: SourceHealth[];
  byCountry: CountryShare[];
}

export function readCoverage(report: unknown): Coverage {
  const r = isObj(report) ? report : {};
  return {
    companies: num(r, 'companies', 'companies_total', 'total_companies'),
    signals: num(r, 'signals', 'signals_total', 'total_signals'),
    locationKnown: share(r, 'location_known', 'location_known_pct', 'location_known_rate'),
    industryKnown: share(r, 'industry_known', 'industry_known_pct', 'industry_known_rate'),
    domainKnown: share(r, 'domain_known', 'domain_known_pct', 'domain_known_rate'),
    nonUs: share(r, 'non_us', 'non_us_pct', 'non_us_share', 'non_us_rate'),
    nonTech: share(r, 'non_tech', 'non_tech_pct', 'non_tech_share', 'non_tech_rate'),
    duplicateRate: share(r, 'duplicate_event_rate', 'duplicate_rate', 'duplicates', 'duplicate_pct'),
    sources: rows(r, 'sources', 'source_health', 'by_source').map((s) => ({
      source: str(s, 'source', 'name') ?? 'Unknown',
      ok: bool(s, 'ok', 'healthy') ?? (str(s, 'status') ? str(s, 'status') === 'ok' : null),
      lastRunAt: str(s, 'last_run_at', 'last_ok_at', 'started_at'),
      found: num(s, 'found'),
      inserted: num(s, 'inserted'),
      error: str(s, 'error', 'last_error'),
    })),
    byCountry: rows(r, 'by_country', 'countries')
      .map((c) => ({ country: str(c, 'country', 'code', 'name') ?? '', companies: num(c, 'companies', 'signals', 'count', 'n') ?? 0 }))
      .sort((a, b) => b.companies - a.companies),
  };
}

export interface BacktestKind {
  kind: string;
  /** Window (days after the signal) the numbers are for. */
  windowDays: number | null;
  n: number | null;
  hiringRate: number | null;
  controlRate: number | null;
  lift: number | null;
  insufficient: boolean;
}

export interface SourcePrecision {
  source: string;
  positive: number;
  negative: number;
  /** Share of positive ratings, null when nobody has rated this source yet. */
  precision: number | null;
}

export interface Backtest {
  insufficient: boolean;
  companiesWithSnapshots: number | null;
  kinds: BacktestKind[];
  /** Everyone's feedback, attributed to the source of the signal. */
  feedback: SourcePrecision[];
}

/** Windows in order of preference: 60 days balances speed and signal, then 30, then 90. */
const WINDOW_PREFERENCE = ['d60', 'd30', 'd90'] as const;

function windowStats(stats: Obj): { key: string; group: Obj } | null {
  const present = WINDOW_PREFERENCE.filter((k) => isObj(stats[k])).map((k) => ({ key: k, group: stats[k] as Obj }));
  if (present.length === 0) return null;
  return present.find((w) => bool(w.group, 'insufficient_data') === false) ?? present.find((w) => w.key === 'd30') ?? present[0];
}

/**
 * Reads the outcome backtest. Shape: `{ insufficient_data, coverage: { companies_with_snapshots },
 * control: { d30, d60, d90 }, by_kind: { funding: { d30: { n, hiring_rate, lift, insufficient_data } } } }`.
 */
export function readBacktest(report: unknown): Backtest {
  const r = isObj(report) ? report : {};
  const control = isObj(r.control) ? r.control : {};
  const byKind = isObj(r.by_kind) ? r.by_kind : {};
  const kinds: BacktestKind[] = [];
  for (const [kind, stats] of Object.entries(byKind)) {
    if (!isObj(stats)) continue;
    const w = windowStats(stats);
    if (!w) continue;
    const c = isObj(control[w.key]) ? (control[w.key] as Obj) : {};
    kinds.push({
      kind,
      windowDays: Number(w.key.slice(1)) || null,
      n: num(w.group, 'n'),
      hiringRate: share(w.group, 'hiring_rate'),
      controlRate: share(c, 'hiring_rate'),
      lift: num(w.group, 'lift'),
      insufficient: bool(w.group, 'insufficient_data') ?? true,
    });
  }
  kinds.sort((a, b) => Number(a.insufficient) - Number(b.insufficient) || (b.lift ?? 0) - (a.lift ?? 0) || (b.n ?? 0) - (a.n ?? 0));
  const coverage = isObj(r.coverage) ? r.coverage : {};
  return {
    insufficient: bool(r, 'insufficient_data') ?? kinds.every((k) => k.insufficient),
    companiesWithSnapshots: num(coverage, 'companies_with_snapshots'),
    kinds,
    feedback: rows(r, 'feedback_precision')
      .map((f) => ({
        source: str(f, 'source', 'name') ?? 'unknown',
        positive: num(f, 'positive') ?? 0,
        negative: num(f, 'negative') ?? 0,
        precision: share(f, 'precision'),
      }))
      .filter((f) => f.positive + f.negative > 0),
  };
}

/** The backtest needs at least one full 30-day window of job-board snapshots. */
export const MIN_HISTORY_DAYS = 30;

/** Weeks of snapshot history still needed before the shortest window can be measured (0 when enough). */
export function weeksOfHistoryNeeded(firstSnapshotDay: string | null, now: Date = new Date()): number {
  if (!firstSnapshotDay) return Math.ceil(MIN_HISTORY_DAYS / 7);
  const start = Date.parse(firstSnapshotDay.length === 10 ? `${firstSnapshotDay}T00:00:00Z` : firstSnapshotDay);
  if (!Number.isFinite(start)) return Math.ceil(MIN_HISTORY_DAYS / 7);
  const days = Math.floor((now.getTime() - start) / 86_400_000);
  return Math.max(0, Math.ceil((MIN_HISTORY_DAYS - days) / 7));
}

export function formatShare(v: number | null): string {
  if (v === null) return 'Not measured';
  const pct = v * 100;
  return `${pct > 0 && pct < 1 ? pct.toFixed(1) : Math.round(pct)}%`;
}

export function formatLift(v: number | null): string {
  if (v === null) return 'Not measured';
  return `${v.toFixed(1)}×`;
}
