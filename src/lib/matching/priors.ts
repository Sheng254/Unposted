import type { Json, SignalKind } from '@/lib/database.types';

/** Every event kind, in display order. */
export const EVENT_KINDS: readonly SignalKind[] = ['hiring', 'expansion', 'funding', 'leadership', 'growth', 'launch', 'engineering'];

/**
 * Default prior (0–1) that an event of this kind is followed by new hiring.
 * Used until the outcome backtest has enough data; then overridden per kind by its learned priors.
 */
export const DEFAULT_EVENT_PRIORS: Readonly<Record<SignalKind, number>> = {
  hiring: 1,
  expansion: 0.8,
  funding: 0.7,
  leadership: 0.5,
  growth: 0.5,
  launch: 0.4,
  engineering: 0.35,
};

export type EventPriors = Partial<Record<SignalKind, number>>;

function isKind(k: string): k is SignalKind {
  return (EVENT_KINDS as readonly string[]).includes(k);
}

/** Reads `event_priors` from a stored backtest report; ignores anything malformed. */
export function parseEventPriors(report: Json | undefined | null): EventPriors {
  if (!report || typeof report !== 'object' || Array.isArray(report)) return {};
  const raw = report.event_priors;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out: EventPriors = {};
  for (const [k, v] of Object.entries(raw)) {
    if (isKind(k) && typeof v === 'number' && Number.isFinite(v)) out[k] = Math.max(0, Math.min(1, v));
  }
  return out;
}

export function priorFor(kind: SignalKind, overrides: EventPriors = {}): number {
  return overrides[kind] ?? DEFAULT_EVENT_PRIORS[kind];
}
