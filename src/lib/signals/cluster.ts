import type { SignalKind } from '@/lib/database.types';

/**
 * Event clustering: one real-world event (e.g. a funding round) is often reported by several outlets.
 * Signals for the same company and kind within a 7-day window are one event; for funding, amounts
 * (when both are known) must be within ±15% and round labels (when both are known) must agree.
 *
 * Pure: the caller loads candidate events and applies the plan.
 */

export const EVENT_WINDOW_DAYS = 7;
export const AMOUNT_TOLERANCE = 0.15;
const DAY_MS = 86_400_000;

export interface ClusterSignal {
  companyId: string;
  kind: SignalKind;
  publishedAt: string;
  amountUsd: number | null;
  round?: string | null;
}

export interface ClusterEvent {
  id: string;
  companyId: string;
  kind: SignalKind;
  firstSeenAt: string;
  lastSeenAt: string;
  amountUsd: number | null;
  round?: string | null;
}

/** For each input signal: an existing event id, or the index of a new event in `created`. */
export type Assignment = { event: 'existing'; id: string } | { event: 'new'; index: number };

export interface ClusterPlan {
  assignments: Assignment[];
  /** New events, each with the indexes of the signals that formed it (first is the earliest). */
  created: Array<{ companyId: string; kind: SignalKind; members: number[] }>;
}

export function amountsCompatible(a: number | null | undefined, b: number | null | undefined): boolean {
  if (!a || !b) return true;
  const hi = Math.max(a, b);
  return Math.abs(a - b) / hi <= AMOUNT_TOLERANCE;
}

function roundsCompatible(a: string | null | undefined, b: string | null | undefined): boolean {
  if (!a || !b) return true;
  return a.trim().toLowerCase() === b.trim().toLowerCase();
}

interface Bucket {
  ref: Assignment;
  companyId: string;
  kind: SignalKind;
  first: number;
  last: number;
  amountUsd: number | null;
  round: string | null;
}

function fits(bucket: Bucket, s: ClusterSignal, t: number): boolean {
  if (bucket.companyId !== s.companyId || bucket.kind !== s.kind) return false;
  // Within the window of the event's first report (both directions: articles can arrive out of order).
  if (t < bucket.last - EVENT_WINDOW_DAYS * DAY_MS || t > bucket.first + EVENT_WINDOW_DAYS * DAY_MS) return false;
  if (s.kind === 'funding') {
    if (!amountsCompatible(bucket.amountUsd, s.amountUsd)) return false;
    if (!roundsCompatible(bucket.round, s.round)) return false;
  }
  return true;
}

/** Event key for logging and tests: company + kind + window start day (+ amount band for funding). */
export function eventKey(s: ClusterSignal): string {
  const day = Math.floor(new Date(s.publishedAt).getTime() / (EVENT_WINDOW_DAYS * DAY_MS));
  const band = s.kind === 'funding' && s.amountUsd ? `|${Math.round(Math.log(s.amountUsd) / Math.log(1 + AMOUNT_TOLERANCE))}` : '';
  return `${s.companyId}|${s.kind}|${day}${band}`;
}

/**
 * Assign each signal to an existing event or a new one. Signals are processed oldest first so the
 * first report anchors the window; the closest matching event wins when several fit.
 */
export function planEvents(signals: ClusterSignal[], existing: ClusterEvent[]): ClusterPlan {
  const buckets: Bucket[] = existing.map((e) => ({
    ref: { event: 'existing', id: e.id },
    companyId: e.companyId,
    kind: e.kind,
    first: new Date(e.firstSeenAt).getTime(),
    last: new Date(e.lastSeenAt).getTime(),
    amountUsd: e.amountUsd,
    round: e.round ?? null,
  }));
  const created: ClusterPlan['created'] = [];
  const assignments: Assignment[] = new Array(signals.length);

  const order = signals
    .map((s, i) => ({ s, i, t: new Date(s.publishedAt).getTime() }))
    .sort((a, b) => a.t - b.t || a.i - b.i);

  for (const { s, i, t } of order) {
    let best: Bucket | null = null;
    let bestDistance = Infinity;
    for (const b of buckets) {
      if (!fits(b, s, t)) continue;
      const distance = Math.abs(t - b.first);
      if (distance < bestDistance) {
        best = b;
        bestDistance = distance;
      }
    }
    if (best) {
      assignments[i] = best.ref;
      best.first = Math.min(best.first, t);
      best.last = Math.max(best.last, t);
      best.amountUsd ??= s.amountUsd;
      best.round ??= s.round ?? null;
      if (best.ref.event === 'new') created[best.ref.index].members.push(i);
      continue;
    }
    const ref: Assignment = { event: 'new', index: created.length };
    created.push({ companyId: s.companyId, kind: s.kind, members: [i] });
    buckets.push({ ref, companyId: s.companyId, kind: s.kind, first: t, last: t, amountUsd: s.amountUsd, round: s.round ?? null });
    assignments[i] = ref;
  }
  return { assignments, created };
}

/** Distinct reporters of an event: the outlet when known (TechCrunch vs Reuters), else the source. */
export function reporterKey(source: string, outlet: string | null | undefined): string {
  const o = (outlet ?? '').trim().toLowerCase();
  return o ? `outlet:${o}` : `source:${source}`;
}

export function distinctReporters(members: Array<{ source: string; outlet?: string | null }>): number {
  return new Set(members.map((m) => reporterKey(m.source, m.outlet))).size;
}
