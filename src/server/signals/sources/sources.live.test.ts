import { describe, expect, it, vi } from 'vitest';
import { SourceError, type RawSignal } from '../types';
import { fetchNewsSignals } from './news';
import { fetchSignals as fetchRss } from './rss';
import { fetchSignals as fetchHnHiring } from './hn-hiring';
import { fetchSignals as fetchSec } from './sec';
import { fetchSignals as fetchHackerNews } from './hackernews';

/**
 * Real network calls to every free source, no database. Run with LIVE=1.
 * News uses fixed targets (a Singapore finance and a UK healthcare candidate) instead of reading profiles.
 */

interface Outcome {
  source: string;
  ok: boolean;
  error?: string;
  signals: number;
  withCountry: number;
  outsideUs: number;
  byKind: Record<string, number>;
  sample: string[];
}

async function measure(source: string, run: () => Promise<RawSignal[]>): Promise<Outcome> {
  let signals: RawSignal[];
  let error: string | undefined;
  try {
    signals = await run();
  } catch (err) {
    error = err instanceof Error ? err.message : String(err);
    signals = err instanceof SourceError ? err.partial : [];
  }
  const byKind: Record<string, number> = {};
  for (const s of signals) byKind[s.kind] = (byKind[s.kind] ?? 0) + 1;
  return {
    source,
    ok: !error,
    ...(error ? { error } : {}),
    signals: signals.length,
    withCountry: signals.filter((s) => s.companyCountry).length,
    outsideUs: signals.filter((s) => s.companyCountry && s.companyCountry !== 'US').length,
    byKind,
    sample: signals.slice(0, 4).map((s) => `${s.companyName} | ${s.kind} | ${s.companyCity ?? ''} ${s.companyCountry ?? ''} | ${s.title.slice(0, 70)}`),
  };
}

describe.skipIf(process.env.LIVE !== '1')('live sources', () => {
  it('fetches real signals from every source', async () => {
    if (!process.env.SEC_USER_AGENT) vi.stubEnv('SEC_USER_AGENT', 'UnpostedBot/2.0 (signal research)');
    const opts = (sinceHours: number) => ({ signal: AbortSignal.timeout(45_000), sinceHours });
    const outcomes = await Promise.all([
      measure('news', () => fetchNewsSignals(opts(24 * 5), { countries: ['SG', 'GB', 'IN'], industries: ['bank', 'healthcare'] })),
      measure('rss', () => fetchRss(opts(24 * 5))),
      measure('hn_hiring', () => fetchHnHiring(opts(24 * 35))),
      measure('sec', () => fetchSec(opts(24 * 3))),
      measure('hackernews', () => fetchHackerNews(opts(24 * 7))),
    ]);
    for (const o of outcomes) console.log('[live sources]', JSON.stringify(o, null, 1));
    const total = outcomes.reduce((n, o) => n + o.signals, 0);
    const withCountry = outcomes.reduce((n, o) => n + o.withCountry, 0);
    const outsideUs = outcomes.reduce((n, o) => n + o.outsideUs, 0);
    console.log('[live sources] total', total, 'with country', `${Math.round((100 * withCountry) / Math.max(1, total))}%`, 'outside US', `${Math.round((100 * outsideUs) / Math.max(1, total))}%`);
    expect(outcomes.filter((o) => o.signals > 0).length).toBeGreaterThanOrEqual(4);
  }, 120_000);
});
