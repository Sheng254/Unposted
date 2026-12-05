import type { Json, SignalKind, SignalSource } from '@/lib/database.types';

/** One observation from a live source, before it is attached to a company row. */
export interface RawSignal {
  source: SignalSource;
  kind: SignalKind;
  companyName: string;
  title: string;
  url: string;
  summary: string;
  amountUsd: number | null;
  publishedAt: string;
  metadata: Record<string, Json>;
  companyWebsite?: string;
  companyDomain?: string;
  companyLocation?: string;
  companyDescription?: string;
  tags?: string[];
  /** Source-specific engagement normalised to 0–1, used for signal strength. */
  sourceScore?: number;
  /** City of the company or of the event (e.g. a new office), when the source states it. */
  companyCity?: string;
  /** ISO 3166-1 alpha-2 country of the company/event when the source states it ('SG', 'US'). */
  companyCountry?: string;
  /** Where the location came from, for trust ordering. */
  locationSource?: 'ats' | 'sec' | 'article' | 'website' | 'llm';
  /** Industry when the source states it (e.g. SEC Form D industry group). */
  companyIndustry?: string;
  /** Publisher / outlet, e.g. 'TechCrunch', 'Reuters'. */
  outlet?: string;
  /** Funding round label when known ('Seed', 'Series A'). */
  round?: string;
  /** How the fields were obtained: parsed by rules, by the LLM, or taken from structured data (SEC, ATS). */
  extraction?: 'rules' | 'llm' | 'structured';
  /** Source-level prior that this observation is accurate (0–1); confidence is computed from it. */
  sourceReliability?: number;
  /** How sure the extractor (rules or LLM) is about company and kind (0–1). Filled by ingest when absent. */
  extractionConfidence?: number;
  /** People named in the story with their role (public information only; never contact details). */
  people?: Array<{ name: string; title: string }>;
}

export interface FetchOptions {
  signal: AbortSignal;
  sinceHours: number;
}

export type SignalFetcher = (opts: FetchOptions) => Promise<RawSignal[]>;

/**
 * Thrown by a source that failed (blocked, rate-limited, down). When some requests succeeded,
 * `partial` carries the real signals gathered so ingest can store them and still record the failure.
 */
export class SourceError extends Error {
  readonly partial: RawSignal[];
  constructor(source: SignalSource, message: string, partial: RawSignal[] = []) {
    super(`${source}: ${message}`);
    this.name = 'SourceError';
    this.partial = partial;
  }
}

/** Fetch with a user agent and the caller's abort signal; throws on non-2xx. */
export async function fetchText(url: string, signal: AbortSignal, headers: Record<string, string> = {}): Promise<string> {
  const res = await fetch(url, { signal, headers: { 'User-Agent': 'UnpostedBot/2.0', ...headers }, cache: 'no-store' });
  if (!res.ok) throw new Error(`HTTP ${res.status} from ${new URL(url).hostname}`);
  return res.text();
}

export async function fetchJson<T>(url: string, signal: AbortSignal, headers: Record<string, string> = {}): Promise<T> {
  const text = await fetchText(url, signal, { Accept: 'application/json', ...headers });
  return JSON.parse(text) as T;
}

/** Run async work over items with bounded concurrency; failures resolve to null. */
export async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<Array<R | null>> {
  const results: Array<R | null> = new Array(items.length).fill(null);
  let next = 0;
  async function worker() {
    while (next < items.length) {
      const i = next++;
      try {
        results[i] = await fn(items[i]);
      } catch {
        results[i] = null;
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

export function decodeXmlEntities(s: string): string {
  return s
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n: string) => String.fromCharCode(Number(n)))
    .replace(/&amp;/g, '&');
}
