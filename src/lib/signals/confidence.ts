import type { SignalSource } from '@/lib/database.types';

/**
 * How much to believe a signal.
 *
 *   confidence = source_reliability × extraction_confidence × corroboration_bonus
 *
 * - source_reliability: prior that this source/outlet reports real, correctly attributed events.
 * - extraction_confidence: how sure we are we read the company and event correctly (rules / LLM / structured).
 * - corroboration_bonus: min(1, 0.8 + 0.1 · (distinct sources − 1)) — one outlet 0.8, three or more 1.0.
 *
 * Pure and isomorphic.
 */

export type Extraction = 'rules' | 'llm' | 'structured';

export const SOURCE_RELIABILITY: Readonly<Record<SignalSource, number>> = {
  sec: 0.95,
  ats: 0.95,
  hn_hiring: 0.9,
  rss: 0.8,
  news: 0.7,
  hackernews: 0.7,
  github: 0.6,
};

/** Outlets with editorial standards for funding/hiring news. Matched case-insensitively on the outlet name. */
export const REPUTABLE_OUTLETS: readonly string[] = [
  'reuters', 'bloomberg', 'financial times', 'ft.com', 'wall street journal', 'wsj', 'techcrunch', 'the information', 'axios',
  'cnbc', 'forbes', 'fortune', 'business insider', 'associated press', 'ap news', 'afp', 'bbc', 'the guardian',
  'new york times', 'nytimes', 'washington post', 'the verge', 'wired', 'venturebeat', 'crunchbase news', 'pitchbook',
  'sifted', 'eu-startups', 'tech.eu', 'tech in asia', 'techinasia', 'e27', 'dealstreetasia', 'the straits times',
  'business times', 'the edge', 'nikkei', 'south china morning post', 'scmp', 'economic times', 'the economic times',
  'mint', 'livemint', 'yourstory', 'inc42', 'moneycontrol', 'business standard', 'the hindu businessline', 'techcabal',
  'techpoint africa', 'disrupt africa', 'globes', 'calcalist', 'ctech', 'les echos', 'handelsblatt', 'el país',
  'expansión', 'the australian financial review', 'afr', 'smartcompany', 'betakit', 'the globe and mail', 'globe and mail',
  'fierce healthcare', 'fierce biotech', 'fierce pharma', 'endpoints news', 'stat', 'statnews', 'medtech dive',
  'healthcare dive', 'biopharma dive', 'retail dive', 'supply chain dive', 'construction dive', 'banking dive',
  'american banker', 'finextra', 'fintech futures', 'the block', 'coindesk', 'geekwire', 'silicon republic',
  'irish times', 'the irish times', 'labs.tech', 'rest of world', 'semafor', 'politico',
];

const OUTLET_PATTERNS = REPUTABLE_OUTLETS.map(
  (o) => new RegExp(`(?:^|[^\\p{L}\\p{N}])${o.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:$|[^\\p{L}\\p{N}])`, 'u'),
);

/** "TechCrunch", "Reuters UK", "The Straits Times" → true; "Statesman Journal" → false. */
export function isReputableOutlet(outlet: string | null | undefined): boolean {
  const o = (outlet ?? '').trim().toLowerCase();
  if (!o) return false;
  return OUTLET_PATTERNS.some((re) => re.test(o));
}

/** Source prior: an explicit value from the source wins, then a reputable outlet (0.85), then the source default. */
export function sourceReliability(source: SignalSource, outlet?: string | null, override?: number | null): number {
  if (typeof override === 'number' && Number.isFinite(override)) return clamp(override);
  const base = SOURCE_RELIABILITY[source];
  if ((source === 'news' || source === 'rss') && isReputableOutlet(outlet)) return Math.max(base, 0.85);
  return base;
}

/** Extraction confidence: structured data is taken as read; rules/LLM report their own confidence (defaults when absent). */
export function extractionConfidence(extraction: Extraction, reported?: number | null): number {
  if (extraction === 'structured') return clamp(reported ?? 1);
  const fallback = extraction === 'rules' ? 0.85 : 0.75;
  return clamp(typeof reported === 'number' && Number.isFinite(reported) ? reported : fallback);
}

export function corroborationBonus(distinctSources: number): number {
  return Math.min(1, 0.8 + 0.1 * (Math.max(1, Math.floor(distinctSources)) - 1));
}

export interface ConfidenceInput {
  reliability: number;
  extraction: number;
  distinctSources: number;
}

export function signalConfidence({ reliability, extraction, distinctSources }: ConfidenceInput): number {
  return round2(clamp(reliability) * clamp(extraction) * corroborationBonus(distinctSources));
}

/**
 * Confidence of an event reported by several signals: the best single report (reliability × extraction),
 * boosted by how many distinct outlets/sources reported it.
 */
export function eventConfidence(members: Array<{ reliability: number; extraction: number }>, distinctSources: number): number {
  if (members.length === 0) return 0;
  const best = Math.max(...members.map((m) => clamp(m.reliability) * clamp(m.extraction)));
  return round2(best * corroborationBonus(distinctSources));
}

/** Labels for the UI: below this an event is shown as "Unconfirmed". */
export const UNCONFIRMED_BELOW = 0.5;

function clamp(n: number): number {
  return Math.max(0, Math.min(1, n));
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}
