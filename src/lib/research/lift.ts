/**
 * Signal lift study: pure statistics. See research/signal-lift-protocol.md for the design.
 *
 * Treated anchors are signal dates; control anchors are the 1st and 15th of each month when a company
 * had no signal nearby. Outcomes are postings first published in the window after the anchor. Groups are
 * compared inside strata (half-month × prior posting activity) with Mantel-Haenszel estimators, and
 * uncertainty comes from a company-level cluster bootstrap with a fixed seed.
 */

export const DAY_MS = 86_400_000;
export const CONTROL_QUIET_BEFORE_DAYS = 60;
export const PRIOR_ACTIVITY_DAYS = 90;
export const PLACEBO_SHIFT_DAYS = 90;
export const OCCURRENCE_GAP_DAYS = 14;
export const MIN_ANCHORS = 30;
export const BOOTSTRAP_RESAMPLES = 2000;
export const BOOTSTRAP_SEED = 20261204;

export interface StudyPosting {
  /** Day number (days since epoch, UTC) of the posting's first publish date. */
  day: number;
  /** ISO alpha-2 country when known. */
  country?: string;
}

export interface StudyCompany {
  id: string;
  postings: StudyPosting[];
}

export interface StudyOccurrence {
  companyId: string;
  kind: string;
  day: number;
  /** Country named by an expansion headline. */
  country?: string;
}

export interface Anchor {
  companyId: string;
  day: number;
  treated: boolean;
  stratum: string;
  /** New postings in (day, day + window]. */
  y: number;
  /** Same, limited to `country` when the anchor carries one. */
  yCountry?: number;
  country?: string;
}

export const toDay = (iso: string): number => Math.floor(Date.parse(iso) / DAY_MS);
export const fromDay = (day: number): string => new Date(day * DAY_MS).toISOString().slice(0, 10);

/** Merge same-kind occurrences for a company that fall within `gapDays` of the previous one; keep the first date. */
export function collapseOccurrences(items: StudyOccurrence[], gapDays = OCCURRENCE_GAP_DAYS): StudyOccurrence[] {
  const groups = new Map<string, StudyOccurrence[]>();
  for (const o of items) {
    const key = `${o.companyId}|${o.kind}`;
    groups.set(key, [...(groups.get(key) ?? []), o]);
  }
  const out: StudyOccurrence[] = [];
  for (const list of groups.values()) {
    list.sort((a, b) => a.day - b.day);
    let last = -Infinity;
    for (const o of list) {
      if (o.day - last > gapDays) out.push(o);
      last = o.day;
    }
  }
  return out.sort((a, b) => a.day - b.day || a.companyId.localeCompare(b.companyId));
}

export function activityBand(n: number): string {
  if (n === 0) return '0';
  if (n <= 2) return '1-2';
  if (n <= 9) return '3-9';
  return '10+';
}

/** Half-month label, e.g. "2026-03a" (1st to 15th) or "2026-03b". */
export function halfMonth(day: number): string {
  const d = new Date(day * DAY_MS);
  return `${d.toISOString().slice(0, 7)}${d.getUTCDate() <= 15 ? 'a' : 'b'}`;
}

function countIn(postings: StudyPosting[], from: number, to: number, country?: string): number {
  let n = 0;
  for (const p of postings) if (p.day > from && p.day <= to && (!country || p.country === country)) n++;
  return n;
}

export function makeAnchor(company: StudyCompany, day: number, treated: boolean, window: number, country?: string): Anchor {
  const prior = countIn(company.postings, day - PRIOR_ACTIVITY_DAYS, day);
  return {
    companyId: company.id,
    day,
    treated,
    stratum: `${halfMonth(day)}|${activityBand(prior)}`,
    y: countIn(company.postings, day, day + window),
    ...(country ? { country, yCountry: countIn(company.postings, day, day + window, country) } : {}),
  };
}

export interface AnchorOptions {
  window: number;
  /** First allowed anchor day. */
  start: number;
  /** Day the boards were fetched; an anchor needs `day + window <= fetchedDay`. */
  fetchedDay: number;
}

/** Control anchors: 1st and 15th of every month in range, when the company had no signal in [t-60, t+window]. */
export function controlAnchors(company: StudyCompany, signalDays: number[], o: AnchorOptions): Anchor[] {
  const out: Anchor[] = [];
  const first = new Date(o.start * DAY_MS);
  for (let y = first.getUTCFullYear(), m = first.getUTCMonth(); ; m++) {
    const monthStart = Date.UTC(y, m, 1) / DAY_MS;
    if (monthStart + o.window > o.fetchedDay) break;
    for (const day of [monthStart, monthStart + 14]) {
      if (day < o.start || day + o.window > o.fetchedDay) continue;
      if (signalDays.some((s) => s >= day - CONTROL_QUIET_BEFORE_DAYS && s <= day + o.window)) continue;
      out.push(makeAnchor(company, day, false, o.window));
    }
  }
  return out;
}

export function treatedAnchors(company: StudyCompany, occurrences: StudyOccurrence[], o: AnchorOptions, shiftDays = 0): Anchor[] {
  return occurrences
    .map((occ) => ({ occ, day: occ.day - shiftDays }))
    .filter(({ day }) => day >= o.start && day + o.window <= o.fetchedDay)
    .map(({ occ, day }) => makeAnchor(company, day, true, o.window, occ.country));
}

// ---------------------------------------------------------------------------
// Mantel-Haenszel estimators
// ---------------------------------------------------------------------------

export type Measure =
  | { type: 'rate'; value?: (a: Anchor) => number }
  | { type: 'risk'; event?: (a: Anchor) => boolean };

interface Cell {
  n1: number;
  n0: number;
  /** Treated / control outcome totals: counts for a rate, events for a risk. */
  y1: number;
  y0: number;
}

function outcomeOf(m: Measure, a: Anchor): number {
  if (m.type === 'rate') return (m.value ?? ((x: Anchor) => x.y))(a);
  return (m.event ?? ((x: Anchor) => x.y >= 1))(a) ? 1 : 0;
}

/** Per company, per stratum totals. MH estimates depend on stratum totals only, which keeps the bootstrap cheap. */
function companyCells(anchors: Anchor[], m: Measure): Map<string, Map<string, Cell>> {
  const out = new Map<string, Map<string, Cell>>();
  for (const a of anchors) {
    const byStratum = out.get(a.companyId) ?? new Map<string, Cell>();
    const c = byStratum.get(a.stratum) ?? { n1: 0, n0: 0, y1: 0, y0: 0 };
    const v = outcomeOf(m, a);
    if (a.treated) {
      c.n1++;
      c.y1 += v;
    } else {
      c.n0++;
      c.y0 += v;
    }
    byStratum.set(a.stratum, c);
    out.set(a.companyId, byStratum);
  }
  return out;
}

/** MH ratio from stratum totals; the rate and risk forms share one formula. Null when undefined. */
function mhFromTotals(totals: Iterable<Cell>): number | null {
  let num = 0;
  let den = 0;
  for (const c of totals) {
    if (c.n1 === 0 || c.n0 === 0) continue;
    const N = c.n1 + c.n0;
    num += (c.y1 * c.n0) / N;
    den += (c.y0 * c.n1) / N;
  }
  return den > 0 ? num / den : null;
}

function addInto(target: Map<string, Cell>, cells: Map<string, Cell>, weight: number) {
  for (const [s, c] of cells) {
    const t = target.get(s) ?? { n1: 0, n0: 0, y1: 0, y0: 0 };
    t.n1 += c.n1 * weight;
    t.n0 += c.n0 * weight;
    t.y1 += c.y1 * weight;
    t.y0 += c.y0 * weight;
    target.set(s, t);
  }
}

export function mhRatio(anchors: Anchor[], m: Measure): number | null {
  const totals = new Map<string, Cell>();
  for (const cells of companyCells(anchors, m).values()) addInto(totals, cells, 1);
  return mhFromTotals(totals.values());
}

/** MH rate ratio of counts per anchor. */
export const mhRateRatio = (anchors: Anchor[], value?: (a: Anchor) => number) => mhRatio(anchors, { type: 'rate', value });
/** MH risk ratio of a binary event per anchor (default: at least one new posting). */
export const mhRiskRatio = (anchors: Anchor[], event?: (a: Anchor) => boolean) => mhRatio(anchors, { type: 'risk', event });

// ---------------------------------------------------------------------------
// Cluster bootstrap
// ---------------------------------------------------------------------------

/** Small deterministic PRNG (mulberry32) so intervals are reproducible. */
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface Interval {
  estimate: number | null;
  low: number | null;
  high: number | null;
}

function percentile(sorted: number[], p: number): number {
  const i = (sorted.length - 1) * p;
  const lo = Math.floor(i);
  const hi = Math.ceil(i);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (i - lo);
}

/**
 * Resample companies with replacement (a drawn company brings all its anchors), recompute the MH ratio, and
 * take the 2.5th and 97.5th percentiles of the defined results.
 */
export function clusterBootstrap(anchors: Anchor[], m: Measure, resamples = BOOTSTRAP_RESAMPLES, seed = BOOTSTRAP_SEED): Interval {
  const perCompany = companyCells(anchors, m);
  const ids = [...perCompany.keys()].sort();
  const all = new Map<string, Cell>();
  for (const cells of perCompany.values()) addInto(all, cells, 1);
  const estimate = mhFromTotals(all.values());
  if (estimate === null || ids.length < 2) return { estimate, low: null, high: null };
  const rand = rng(seed);
  const results: number[] = [];
  const weights = new Array<number>(ids.length);
  for (let r = 0; r < resamples; r++) {
    weights.fill(0);
    for (let i = 0; i < ids.length; i++) weights[Math.floor(rand() * ids.length)]++;
    const totals = new Map<string, Cell>();
    for (let i = 0; i < ids.length; i++) if (weights[i] > 0) addInto(totals, perCompany.get(ids[i])!, weights[i]);
    const v = mhFromTotals(totals.values());
    if (v !== null && Number.isFinite(v)) results.push(v);
  }
  if (results.length < resamples * 0.5) return { estimate, low: null, high: null };
  results.sort((a, b) => a - b);
  return { estimate, low: percentile(results, 0.025), high: percentile(results, 0.975) };
}

// ---------------------------------------------------------------------------
// Decision rules (fixed in the protocol)
// ---------------------------------------------------------------------------

export type Verdict = 'not_enough_data' | 'supported' | 'not_supported' | 'unclear';

export function verdict(treatedAnchors: number, primary: Interval, placebo: Interval): Verdict {
  if (treatedAnchors < MIN_ANCHORS || primary.estimate === null) return 'not_enough_data';
  const incremental = placebo.estimate && placebo.estimate > 0 ? primary.estimate / placebo.estimate : null;
  if (primary.low !== null && primary.low > 1 && primary.estimate >= 1.2 && incremental !== null && incremental > 1) return 'supported';
  if (primary.estimate < 1.1) return 'not_supported';
  return 'unclear';
}
