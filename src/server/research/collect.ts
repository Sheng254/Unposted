import 'server-only';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { AtsProvider } from '@/lib/database.types';
import { slugify } from '@/lib/signals/extract';
import { jobPlace, normalizeAshby, normalizeLever, type AshbyJobsResponse, type GreenhouseJobsResponse, type LeverPosting } from '@/server/jobs/ats';
import { parseRss, type Item } from '@/server/signals/sources/news';
import { parseHiringHeader } from '@/server/signals/sources/hn-hiring';

/**
 * Signal lift study: data collection. Every response is cached on disk, so a rerun repeats the analysis on
 * exactly the same data. See research/signal-lift-protocol.md.
 */

const ALGOLIA = 'https://hn.algolia.com/api/v1';
const UA = 'UnpostedResearch/1.0';
const NEWS_DELAY_MS = 4000;
/** Waits after Google News refuses a request (rate limit), before trying again. */
const NEWS_BACKOFF_MS = [60_000, 120_000, 300_000, 600_000];

export interface BoardRef {
  provider: AtsProvider;
  token: string;
  /** Company name from the "Who is hiring?" post, if parsed. */
  hnName?: string;
}

export interface StudyBoard extends BoardRef {
  name: string;
  status: 'ok' | 'missing' | 'error';
  fetchedAt: string;
  /** Open postings with a first publish date: [ISO date, country or ''] */
  postings: Array<[string, string]>;
  undated: number;
}

export class Cache {
  constructor(readonly dir: string) {}
  private file(kind: string, key: string) {
    return path.join(this.dir, kind, `${slugify(key).slice(0, 80) || 'x'}.json`);
  }
  async get<T>(kind: string, key: string): Promise<T | null> {
    try {
      return JSON.parse(await readFile(this.file(kind, key), 'utf8')) as T;
    } catch {
      return null;
    }
  }
  async put(kind: string, key: string, value: unknown) {
    const f = this.file(kind, key);
    await mkdir(path.dirname(f), { recursive: true });
    await writeFile(f, JSON.stringify(value));
  }
}

async function getJson<T>(url: string): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(url, { headers: { 'User-Agent': UA, Accept: 'application/json' }, signal: AbortSignal.timeout(30_000) });
    if (res.ok) return (await res.json()) as T;
    if (attempt >= 3 || (res.status !== 429 && res.status < 500)) throw new Error(`HTTP ${res.status} ${new URL(url).hostname}`);
    await new Promise((r) => setTimeout(r, 2000 * (attempt + 1)));
  }
}

// ---------------------------------------------------------------------------
// Universe: boards linked from "Who is hiring?" threads
// ---------------------------------------------------------------------------

const BOARD_LINK =
  /(?:job-boards|boards)(?:\.eu)?\.greenhouse\.io\/(?:embed\/job_board\?for=)?([a-z0-9_-]+)|jobs\.lever\.co\/([a-z0-9_.-]+)|jobs\.ashbyhq\.com\/([a-z0-9_.%-]+)/gi;
const NOT_A_TOKEN = new Set(['embed', 'jobs', 'job_board', 'v1', 'api', 'search']);

function decodeHtml(s: string): string {
  return s
    .replace(/&#x([0-9a-f]+);/gi, (_, h: string) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, n: string) => String.fromCodePoint(Number(n)))
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&');
}

/** Board links in one comment, as provider + lowercased token. */
export function boardLinksIn(commentHtml: string): Array<{ provider: AtsProvider; token: string }> {
  const text = decodeHtml(commentHtml);
  const out = new Map<string, { provider: AtsProvider; token: string }>();
  for (const m of text.matchAll(BOARD_LINK)) {
    const provider: AtsProvider = m[1] ? 'greenhouse' : m[2] ? 'lever' : 'ashby';
    const token = decodeURIComponent(m[1] ?? m[2] ?? m[3]).toLowerCase().replace(/[.]+$/, '');
    if (!token || NOT_A_TOKEN.has(token)) continue;
    out.set(`${provider}:${token}`, { provider, token });
  }
  return [...out.values()];
}

interface StoryHit {
  objectID: string;
  title: string;
  created_at_i: number;
}
interface CommentHit {
  objectID: string;
  parent_id: number | null;
  comment_text: string | null;
}

export async function hiringThreads(fromIso: string, toIso: string): Promise<StoryHit[]> {
  const from = Math.floor(Date.parse(fromIso) / 1000);
  const to = Math.floor(Date.parse(toIso) / 1000);
  const url = `${ALGOLIA}/search_by_date?${new URLSearchParams({
    tags: 'story,author_whoishiring',
    numericFilters: `created_at_i>=${from},created_at_i<${to}`,
    hitsPerPage: '200',
  })}`;
  const data = await getJson<{ hits: StoryHit[] }>(url);
  return data.hits.filter((h) => /who is hiring\?/i.test(h.title));
}

export async function boardsInThread(threadId: string, cache: Cache): Promise<BoardRef[]> {
  const cached = await cache.get<BoardRef[]>('threads', threadId);
  if (cached) return cached;
  const found = new Map<string, BoardRef>();
  for (const term of ['greenhouse', 'lever', 'ashbyhq']) {
    for (let page = 0; ; page++) {
      const url = `${ALGOLIA}/search?${new URLSearchParams({ tags: `comment,story_${threadId}`, query: term, hitsPerPage: '500', page: String(page) })}`;
      const data = await getJson<{ hits: CommentHit[]; nbPages: number }>(url);
      for (const h of data.hits) {
        if (String(h.parent_id) !== threadId || !h.comment_text) continue;
        const name = parseHiringHeader(h.comment_text)?.companyName;
        for (const b of boardLinksIn(h.comment_text)) {
          const key = `${b.provider}:${b.token}`;
          if (!found.has(key)) found.set(key, { ...b, ...(name ? { hnName: name } : {}) });
        }
      }
      if (page + 1 >= data.nbPages) break;
    }
  }
  const refs = [...found.values()];
  await cache.put('threads', threadId, refs);
  return refs;
}

// ---------------------------------------------------------------------------
// Boards: open postings with first publish dates
// ---------------------------------------------------------------------------

const day = (iso: string | null | undefined): string | null => {
  if (!iso) return null;
  const t = Date.parse(iso);
  return Number.isNaN(t) ? null : new Date(t).toISOString().slice(0, 10);
};

function countryOf(location: string, structured?: string): string {
  if (structured) return structured;
  return jobPlace({ location }).country ?? '';
}

export async function fetchStudyBoard(ref: BoardRef, cache: Cache): Promise<StudyBoard> {
  const key = `${ref.provider}-${ref.token}`;
  const cached = await cache.get<StudyBoard>('boards', key);
  if (cached) return cached;
  const t = encodeURIComponent(ref.token);
  const base = { ...ref, fetchedAt: new Date().toISOString(), postings: [] as Array<[string, string]>, undated: 0 };
  let board: StudyBoard;
  try {
    if (ref.provider === 'greenhouse') {
      // Only `first_published` is a publish date; `updated_at` changes on edits and is never used.
      const data = await getJson<GreenhouseJobsResponse>(`https://boards-api.greenhouse.io/v1/boards/${t}/jobs?content=false`);
      const jobs = data.jobs ?? [];
      const postings: Array<[string, string]> = [];
      let undated = 0;
      for (const j of jobs) {
        const d = day(j.first_published);
        if (d) postings.push([d, countryOf(j.location?.name ?? '')]);
        else undated++;
      }
      const name = jobs.map((j) => (j.company_name ?? '').trim()).find(Boolean) ?? ref.hnName ?? ref.token;
      board = { ...base, name, status: 'ok', postings, undated };
    } else if (ref.provider === 'lever') {
      const data = await getJson<LeverPosting[]>(`https://api.lever.co/v0/postings/${t}?mode=json`);
      const jobs = normalizeLever(Array.isArray(data) ? data : []);
      board = {
        ...base,
        name: ref.hnName ?? ref.token,
        status: 'ok',
        postings: jobs.filter((j) => j.postedAt).map((j) => [day(j.postedAt)!, countryOf(j.location, j.country)]),
        undated: jobs.filter((j) => !j.postedAt).length,
      };
    } else {
      const data = await getJson<AshbyJobsResponse>(`https://api.ashbyhq.com/posting-api/job-board/${t}`);
      const jobs = normalizeAshby(data);
      board = {
        ...base,
        name: ref.hnName ?? ref.token,
        status: 'ok',
        postings: jobs.filter((j) => j.postedAt).map((j) => [day(j.postedAt)!, countryOf(j.location, j.country)]),
        undated: jobs.filter((j) => !j.postedAt).length,
      };
    }
  } catch (err) {
    const missing = /HTTP 404/.test(String(err));
    board = { ...base, name: ref.hnName ?? ref.token, status: missing ? 'missing' : 'error' };
    if (!missing) return board; // transient: do not cache
  }
  await cache.put('boards', key, board);
  return board;
}

// ---------------------------------------------------------------------------
// News: Google News RSS for a fixed date range
// ---------------------------------------------------------------------------

export function newsUrl(name: string, after: string, before: string): string {
  const q = `"${name}" after:${after} before:${before}`;
  return `https://news.google.com/rss/search?${new URLSearchParams({ q, hl: 'en-US', gl: 'US', ceid: 'US:en' })}`;
}

let lastNewsFetch = 0;

export async function fetchNews(name: string, after: string, before: string, cache: Cache): Promise<Item[]> {
  const key = `${name}|${after}|${before}`;
  const cached = await cache.get<Item[]>('news', key);
  if (cached) return cached;
  for (let attempt = 0; ; attempt++) {
    const wait = lastNewsFetch + NEWS_DELAY_MS + Math.random() * 1500 - Date.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    lastNewsFetch = Date.now();
    const res = await fetch(newsUrl(name, after, before), { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(30_000) });
    const body = await res.text();
    if (res.ok && body.includes('<rss') && !/unusual traffic/i.test(body)) {
      const items = parseRss(body);
      await cache.put('news', key, items);
      return items;
    }
    if (attempt >= NEWS_BACKOFF_MS.length) {
      throw new Error(`Google News refused the request (HTTP ${res.status}). Stop and retry later; cached results are kept.`);
    }
    console.log(`[study] Google News refused (HTTP ${res.status}); waiting ${NEWS_BACKOFF_MS[attempt] / 1000}s`);
    await new Promise((r) => setTimeout(r, NEWS_BACKOFF_MS[attempt]));
  }
}
