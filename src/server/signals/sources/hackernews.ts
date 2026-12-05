import 'server-only';
import { companyDomainFromUrl, domainMatchesCompany, extractSignal } from '@/lib/signals/extract';
import { fetchJson, mapLimit, SourceError, type FetchOptions, type RawSignal } from '../types';

/** Hacker News via the Algolia search API (no key, generous limits). */

const API = 'https://hn.algolia.com/api/v1/search_by_date';
const LAUNCH_MIN_POINTS = 10;
/** A Show HN with no company domain is usually a hobby project; keep it only when it is a big hit. */
const SHOW_HN_NO_DOMAIN_MIN_POINTS = 100;
const MAX_LOOKBACK_HOURS = 24 * 7;

interface Query {
  query: string;
  tags: string;
  numericFilters?: string;
}

const QUERIES: Query[] = [
  { query: 'raises', tags: 'story' },
  { query: '"Series A"', tags: 'story' },
  { query: '"Series B"', tags: 'story' },
  { query: '"seed round"', tags: 'story' },
  { query: 'acquires', tags: 'story' },
  { query: '"Launch HN"', tags: 'story', numericFilters: `points>=${LAUNCH_MIN_POINTS}` },
  { query: '"Show HN"', tags: 'show_hn', numericFilters: `points>=${LAUNCH_MIN_POINTS}` },
  { query: '"is hiring"', tags: '(story,job)' },
  { query: 'YC', tags: '(story,job)' },
];

export interface Hit {
  objectID: string;
  title: string | null;
  url: string | null;
  points: number | null;
  num_comments: number | null;
  created_at: string;
  created_at_i: number;
  _tags?: string[];
}

function itemUrl(id: string): string {
  return `https://news.ycombinator.com/item?id=${id}`;
}

export function toRawSignal(hit: Hit): RawSignal | null {
  if (!hit.title) return null;
  const extracted = extractSignal(hit.title);
  if (!extracted) return null;
  const points = hit.points ?? 0;
  const isLaunch = extracted.kind === 'launch';
  if (isLaunch && points < LAUNCH_MIN_POINTS) return null;

  // For launches the story URL is usually the product's own site.
  const linked = isLaunch || extracted.kind === 'hiring' ? companyDomainFromUrl(hit.url) : null;
  const website = linked && domainMatchesCompany(linked, extracted.companyName) ? linked : null;
  const isJob = hit._tags?.includes('job') ?? false;
  // Launch HN posts are YC companies; Show HN posts need a company domain (or real traction).
  const isShowHn = /^Show HN:/i.test(hit.title.trim());
  if (isShowHn && !website && points < SHOW_HN_NO_DOMAIN_MIN_POINTS) return null;

  return {
    source: 'hackernews',
    kind: extracted.kind,
    companyName: extracted.companyName,
    title: hit.title,
    url: hit.url || itemUrl(hit.objectID),
    summary: '',
    amountUsd: extracted.amountUsd,
    publishedAt: new Date(hit.created_at_i * 1000).toISOString(),
    metadata: {
      hn_id: hit.objectID,
      hn_url: itemUrl(hit.objectID),
      points,
      num_comments: hit.num_comments ?? 0,
      ...(isJob ? { job_post: true } : {}),
      ...(extracted.roundLabel ? { round: extracted.roundLabel } : {}),
      ...(extracted.currency ? { currency: extracted.currency } : {}),
      ...(extracted.batch ? { batch: extracted.batch } : {}),
      ...(extracted.role ? { role: extracted.role } : {}),
      ...(extracted.target ? { target: extracted.target } : {}),
    },
    ...(website ? { companyWebsite: `https://${website}`, companyDomain: website } : {}),
    ...(extracted.batch ? { tags: ['Y Combinator'] } : {}),
    sourceScore: Math.min(1, points / 300),
    outlet: 'Hacker News',
    extraction: 'rules',
  };
}

export async function fetchSignals({ signal, sinceHours }: FetchOptions): Promise<RawSignal[]> {
  const since = Math.floor(Date.now() / 1000) - Math.min(sinceHours, MAX_LOOKBACK_HOURS) * 3600;
  const pages = await mapLimit(QUERIES, 4, async (q) => {
    const filters = [`created_at_i>${since}`, q.numericFilters].filter(Boolean).join(',');
    const params = new URLSearchParams({ query: q.query, tags: q.tags, hitsPerPage: '50', numericFilters: filters });
    const data = await fetchJson<{ hits: Hit[] }>(`${API}?${params}`, signal);
    return data.hits;
  });

  if (pages.every((p) => p === null)) {
    throw new SourceError('hackernews', signal.aborted ? 'timed out' : 'every query failed');
  }

  const byUrl = new Map<string, RawSignal>();
  for (const hit of pages.flatMap((p) => p ?? [])) {
    const raw = toRawSignal(hit);
    if (raw && !byUrl.has(raw.url)) byUrl.set(raw.url, raw);
  }
  const signals = [...byUrl.values()];
  const failed = pages.filter((p) => p === null).length;
  if (failed > 0) throw new SourceError('hackernews', `${failed} of ${QUERIES.length} queries failed`, signals);
  return signals;
}
