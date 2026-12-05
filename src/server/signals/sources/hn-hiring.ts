import 'server-only';
import type { Json } from '@/lib/database.types';
import { companyDomainFromUrl, domainMatchesCompany, isPlausibleCompanyName } from '@/lib/signals/extract';
import { fetchJson, SourceError, type FetchOptions, type RawSignal } from '../types';
import { resolvePlace } from './places';

/**
 * Hacker News "Ask HN: Who is hiring?" — the monthly thread where companies state they are hiring,
 * with location / remote / visa details in a pipe-separated first line.
 */

const ALGOLIA = 'https://hn.algolia.com/api/v1';

interface StoryHit {
  objectID: string;
  title: string | null;
  created_at_i: number;
}

interface CommentHit {
  objectID: string;
  comment_text: string | null;
  parent_id: number | null;
  story_id: number | null;
  created_at_i: number;
  author: string | null;
}

function decodeHtml(s: string): string {
  return s
    .replace(/&#x([0-9a-f]+);/gi, (_, h: string) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, n: string) => String.fromCodePoint(Number(n)))
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&');
}

function stripTags(html: string): string {
  return html.replace(/<a [^>]*>([\s\S]*?)<\/a>/gi, '$1').replace(/<[^>]+>/g, ' ');
}

const ROLE_WORDS =
  /\b(engineer|engineers|engineering|developer|developers|designer|designers|manager|scientist|scientists|researcher|researchers|analyst|analysts|architect|lead|head of|founding|director|devops|sre|sales|marketing|recruiter|account executive|support|product|ml|data|frontend|front-end|backend|back-end|full[- ]?stack|fullstack|mobile|ios|android|security|operations|ops|intern|interns|nurse|clinician|accountant|counsel|writer|fde|qa|infrastructure|platform|all roles|multiple roles|various roles)\b/i;
const EMPLOYMENT = /\b(full[- ]?time|part[- ]?time|contract|contractor|freelance|internship|interns?)\b/i;
const ONSITE = /\b(on[- ]?site|onsite|in[- ]office|hybrid|in[- ]person)\b/i;
const REMOTE = /\bremote\b/i;
const VISA = /\bvisa\b/i;
const NO_VISA = /\bno visa|visa(?:s)? (?:not|unavailable)|not sponsor|no sponsorship|without visa\b/i;
const URLISH = /https?:\/\/|www\.|\.[a-z]{2,6}\/?$/i;
const SALARY = /[$€£]\s?\d|\d+\s?k\b/i;

export interface HiringHeader {
  companyName: string;
  website?: string;
  roles: string[];
  remote: boolean;
  /** true = sponsors visas, false = explicitly does not, null = not stated. */
  visa: boolean | null;
  onsite: boolean;
  employment: string[];
  locationText: string;
  city?: string;
  country?: string;
  body: string;
}

function splitHeader(line: string): string[] {
  const pipes = line.split(/\s*\|\s*/);
  if (pipes.length >= 2) return pipes;
  return line.split(/\s+(?:--|—|–)\s+/);
}

/** Company span: drop parentheticals ("Taskade (https://…)"), a trailing domain, and legal suffixes. */
function cleanName(segment: string): string {
  return segment
    .replace(/\([^)]*\)?/g, ' ')
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/,?\s+(inc|llc|ltd|gmbh|corp|co)\.?$/i, '')
    .replace(/\s+/g, ' ')
    .replace(/^[\s"'*-]+|[\s"'*:,.-]+$/g, '')
    .trim();
}

/** Parse the first line of a top-level "Who is hiring?" comment. Null when it is not a company post. */
export function parseHiringHeader(commentHtml: string): HiringHeader | null {
  const html = commentHtml.trim();
  if (!html) return null;
  const firstBreak = html.search(/<p>|\n/);
  const headerHtml = firstBreak >= 0 ? html.slice(0, firstBreak) : html;
  const header = decodeHtml(stripTags(headerHtml)).replace(/\s+/g, ' ').trim();
  const body = decodeHtml(stripTags(firstBreak >= 0 ? html.slice(firstBreak) : '')).replace(/\s+/g, ' ').trim();
  const segments = splitHeader(header).map((s) => s.trim()).filter(Boolean);
  if (segments.length < 2) return null;

  const companyName = cleanName(segments[0]);
  if (!isPlausibleCompanyName(companyName, { allowLowercase: true }) || (ROLE_WORDS.test(companyName) && companyName.split(' ').length > 2)) {
    return null;
  }

  // Website: first link in the header (href carries the full URL even when the text is truncated).
  const hrefs = [...headerHtml.matchAll(/href="([^"]+)"/g)].map((m) => decodeHtml(m[1]));
  const domainInText = segments.map((s) => s.match(/\b([a-z0-9-]+\.(?:com|io|ai|dev|co|app|org|net|tech|so|xyz|health|bio))\b/i)?.[1]).find(Boolean);
  const candidates = [...hrefs, ...(domainInText ? [domainInText] : [])];
  const domain = candidates.map((u) => companyDomainFromUrl(u)).find((d): d is string => Boolean(d && domainMatchesCompany(d, companyName)));

  const roles: string[] = [];
  const locationParts: string[] = [];
  const employment = new Set<string>();
  let remote = false;
  let onsite = false;
  let visa: boolean | null = null;

  for (const seg of segments.slice(1)) {
    if (VISA.test(seg)) visa = !NO_VISA.test(seg);
    if (REMOTE.test(seg)) remote = true;
    if (ONSITE.test(seg)) onsite = true;
    const emp = seg.match(EMPLOYMENT);
    if (emp) employment.add(emp[1].toLowerCase().replace(/[- ]/g, '-').replace(/^interns?$/, 'internship'));
    if (URLISH.test(seg) || SALARY.test(seg)) continue;
    const place = resolvePlace(seg, { ignoreCase: true });
    if (place || REMOTE.test(seg) || ONSITE.test(seg)) {
      locationParts.push(seg);
      continue;
    }
    if (ROLE_WORDS.test(seg) && !EMPLOYMENT.test(seg.replace(ROLE_WORDS, ''))) {
      for (const r of seg.split(/\s*(?:,|;|\/(?!\w+\))| and | & )\s*/)) {
        const role = r.replace(/^[[\s]+|[\]\s]+$/g, '').trim();
        if (role && role.length <= 60 && !EMPLOYMENT.test(role) && roles.length < 10) roles.push(role);
      }
    }
  }

  const locationText = locationParts.join(' | ');
  const place = locationText ? resolvePlace(locationText, { ignoreCase: true }) : null;
  return {
    companyName,
    ...(domain ? { website: domain } : {}),
    roles,
    remote,
    visa,
    onsite,
    employment: [...employment],
    locationText,
    ...(place?.city ? { city: place.city } : {}),
    ...(place?.country ? { country: place.country } : {}),
    body,
  };
}

export function itemUrl(id: string): string {
  return `https://news.ycombinator.com/item?id=${id}`;
}

export function toRawSignal(hit: CommentHit, threadId: string, threadTitle: string): RawSignal | null {
  if (!hit.comment_text || String(hit.parent_id) !== threadId) return null;
  const h = parseHiringHeader(hit.comment_text);
  if (!h) return null;
  const rolesText = h.roles.slice(0, 3).join(', ');
  const where = h.city ?? (h.remote ? 'remote' : '');
  const title = `${h.companyName} is hiring${rolesText ? `: ${rolesText}` : ''}${where ? ` (${where})` : ''}`.slice(0, 200);
  const metadata: Record<string, Json> = {
    roles: h.roles,
    remote: h.remote,
    visa: h.visa,
    onsite: h.onsite,
    employment: h.employment,
    location_text: h.locationText,
    hn_id: hit.objectID,
    thread_id: threadId,
    thread_title: threadTitle,
  };
  return {
    source: 'hn_hiring',
    kind: 'hiring',
    companyName: h.companyName,
    title,
    url: itemUrl(hit.objectID),
    summary: h.body.slice(0, 300),
    amountUsd: null,
    publishedAt: new Date(hit.created_at_i * 1000).toISOString(),
    metadata,
    ...(h.website ? { companyWebsite: `https://${h.website}`, companyDomain: h.website } : {}),
    ...(h.locationText ? { companyLocation: h.locationText.slice(0, 120) } : {}),
    ...(h.city ? { companyCity: h.city } : {}),
    ...(h.country ? { companyCountry: h.country } : {}),
    ...(h.city || h.country ? { locationSource: 'article' as const } : {}),
    outlet: 'Hacker News',
    extraction: 'structured',
    sourceReliability: 0.9,
  };
}

/** Latest "Ask HN: Who is hiring? (Month YYYY)" story. */
export async function latestThread(signal: AbortSignal): Promise<StoryHit | null> {
  const params = new URLSearchParams({ tags: 'story,author_whoishiring', hitsPerPage: '10' });
  const data = await fetchJson<{ hits: StoryHit[] }>(`${ALGOLIA}/search_by_date?${params}`, signal);
  return data.hits.find((h) => /^Ask HN: Who is hiring\?/i.test(h.title ?? '')) ?? null;
}

export async function fetchSignals({ signal, sinceHours }: FetchOptions): Promise<RawSignal[]> {
  let thread: StoryHit | null;
  try {
    thread = await latestThread(signal);
  } catch (err) {
    throw new SourceError('hn_hiring', err instanceof Error ? err.message : 'thread lookup failed');
  }
  if (!thread) throw new SourceError('hn_hiring', 'no "Who is hiring?" thread found');

  let comments: CommentHit[];
  try {
    const params = new URLSearchParams({ tags: `comment,story_${thread.objectID}`, hitsPerPage: '1000' });
    comments = (await fetchJson<{ hits: CommentHit[] }>(`${ALGOLIA}/search?${params}`, signal)).hits;
  } catch (err) {
    throw new SourceError('hn_hiring', err instanceof Error ? err.message : 'comments failed');
  }

  const cutoff = Date.now() / 1000 - sinceHours * 3600;
  const byCompany = new Map<string, RawSignal>();
  for (const c of comments) {
    if (c.created_at_i < cutoff) continue;
    const raw = toRawSignal(c, thread.objectID, thread.title ?? '');
    if (!raw) continue;
    const key = raw.companyName.toLowerCase();
    if (!byCompany.has(key)) byCompany.set(key, raw); // one post per company per thread
  }
  return [...byCompany.values()];
}
