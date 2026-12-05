import 'server-only';
import type { SignalSource } from '@/lib/database.types';
import { env } from '@/server/env';
import type { SignalFetcher } from './types';
import { fetchSignals as fetchHackerNews } from './sources/hackernews';
import { fetchSignals as fetchGitHub } from './sources/github';
import { fetchSignals as fetchNews } from './sources/news';
import { fetchSignals as fetchSec } from './sources/sec';
import { fetchSignals as fetchHnHiring } from './sources/hn-hiring';
import { fetchSignals as fetchRss } from './sources/rss';

export interface SourceDefinition {
  id: SignalSource;
  label: string;
  tier: 'primary' | 'expanded';
  /** How far back each run looks. */
  sinceHours: number;
  enabled: () => boolean;
  fetch: SignalFetcher;
}

/**
 * Ordered: primary sources first. Job boards ('ats') are not a fetcher here: they are synced per company
 * by src/server/jobs/sync.ts after ingest, because they need the company table.
 */
export const SOURCES: readonly SourceDefinition[] = [
  { id: 'hackernews', label: 'Hacker News', tier: 'primary', sinceHours: 24 * 7, enabled: () => true, fetch: fetchHackerNews },
  { id: 'github', label: 'GitHub', tier: 'primary', sinceHours: 24 * 7, enabled: () => true, fetch: fetchGitHub },
  { id: 'hn_hiring', label: 'HN Who is hiring', tier: 'primary', sinceHours: 24 * 35, enabled: () => true, fetch: fetchHnHiring },
  { id: 'news', label: 'Google News', tier: 'expanded', sinceHours: 24 * 5, enabled: () => true, fetch: fetchNews },
  { id: 'rss', label: 'Publisher feeds (TechCrunch, Sifted, Inc42, …)', tier: 'expanded', sinceHours: 24 * 5, enabled: () => true, fetch: fetchRss },
  { id: 'sec', label: 'SEC EDGAR Form D', tier: 'expanded', sinceHours: 24 * 3, enabled: () => Boolean(env.secUserAgent()), fetch: fetchSec },
];

export function enabledSources(only?: SignalSource[]): SourceDefinition[] {
  return SOURCES.filter((s) => s.enabled() && (!only || only.includes(s.id)));
}
