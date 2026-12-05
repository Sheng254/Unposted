import 'server-only';
import type { AtsProvider } from '@/lib/database.types';
import { slugify } from '@/lib/signals/extract';
import { cityToCountry, normalizeCountry } from '@/lib/taxonomy';
import { resolvePlace } from '@/server/signals/sources/places';

/**
 * Public job-board APIs (no key, no account): Greenhouse, Lever and Ashby.
 * Fetching, normalising postings to one shape, guessing board tokens for a company,
 * and checking that a board really belongs to that company.
 */

export const PROVIDERS: readonly AtsProvider[] = ['greenhouse', 'lever', 'ashby'];
export const REQUEST_TIMEOUT_MS = 8_000;

export const PROVIDER_LABEL: Record<AtsProvider, string> = { greenhouse: 'Greenhouse', lever: 'Lever', ashby: 'Ashby' };

/** One open posting, provider-neutral. */
export interface AtsJob {
  externalId: string;
  title: string;
  department: string;
  location: string;
  remote: boolean;
  url: string;
  /** When the provider says the posting was first published (ISO), if it does. */
  postedAt: string | null;
  /** Structured country from the provider (Lever `country`, Ashby postal address), ISO alpha-2. */
  country?: string;
  /** Structured city from the provider (Ashby postal address). */
  city?: string;
}

export interface AtsBoard {
  provider: AtsProvider;
  token: string;
  careersUrl: string;
  /** Company name the board states (Greenhouse only). */
  companyName?: string;
  jobs: AtsJob[];
}

export function careersUrl(provider: AtsProvider, token: string): string {
  const t = encodeURIComponent(token);
  if (provider === 'greenhouse') return `https://job-boards.greenhouse.io/${t}`;
  if (provider === 'lever') return `https://jobs.lever.co/${t}`;
  return `https://jobs.ashbyhq.com/${t}`;
}

export function boardApiUrl(provider: AtsProvider, token: string): string {
  const t = encodeURIComponent(token);
  if (provider === 'greenhouse') return `https://boards-api.greenhouse.io/v1/boards/${t}/jobs?content=false`;
  if (provider === 'lever') return `https://api.lever.co/v0/postings/${t}?mode=json`;
  return `https://api.ashbyhq.com/posting-api/job-board/${t}`;
}

// ---------------------------------------------------------------------------
// Provider payloads (only the fields used)
// ---------------------------------------------------------------------------

export interface GreenhouseJob {
  id: number;
  title: string;
  absolute_url: string;
  location?: { name?: string | null } | null;
  company_name?: string | null;
  first_published?: string | null;
  updated_at?: string | null;
}
export interface GreenhouseJobsResponse {
  jobs: GreenhouseJob[];
}
export interface GreenhouseDepartmentsResponse {
  departments: Array<{ id: number; name: string; jobs: Array<{ id: number }> }>;
}

export interface LeverPosting {
  id: string;
  text: string;
  hostedUrl: string;
  createdAt?: number | null;
  country?: string | null;
  workplaceType?: string | null;
  categories?: { location?: string | null; team?: string | null; department?: string | null; allLocations?: string[] | null } | null;
}

interface AshbyPostalAddress {
  addressLocality?: string | null;
  addressRegion?: string | null;
  addressCountry?: string | null;
}
export interface AshbyJob {
  id: string;
  title: string;
  department?: string | null;
  team?: string | null;
  location?: string | null;
  isRemote?: boolean | null;
  isListed?: boolean | null;
  workplaceType?: string | null;
  publishedAt?: string | null;
  jobUrl: string;
  address?: { postalAddress?: AshbyPostalAddress | null } | null;
}
export interface AshbyJobsResponse {
  jobs: AshbyJob[];
}

// ---------------------------------------------------------------------------
// Normalisation
// ---------------------------------------------------------------------------

const REMOTE = /\bremote\b|\banywhere\b/i;

function isoOrNull(v: string | number | null | undefined): string | null {
  if (v === null || v === undefined || v === '') return null;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

function clean(s: string | null | undefined): string {
  return (s ?? '').replace(/\s+/g, ' ').trim();
}

export function normalizeGreenhouse(data: GreenhouseJobsResponse, departments?: Map<string, string>): AtsJob[] {
  return (data.jobs ?? []).map((j) => {
    const location = clean(j.location?.name);
    return {
      externalId: String(j.id),
      title: clean(j.title),
      department: departments?.get(String(j.id)) ?? '',
      location,
      remote: REMOTE.test(location),
      url: j.absolute_url,
      postedAt: isoOrNull(j.first_published ?? j.updated_at),
    };
  });
}

/** Greenhouse job id → its most specific department name. */
export function greenhouseDepartmentMap(data: GreenhouseDepartmentsResponse): Map<string, string> {
  const map = new Map<string, string>();
  for (const d of data.departments ?? []) {
    if (!d.name || /^no department$/i.test(d.name)) continue;
    for (const j of d.jobs ?? []) map.set(String(j.id), clean(d.name));
  }
  return map;
}

export function normalizeLever(postings: LeverPosting[]): AtsJob[] {
  return postings.map((p) => {
    const location = clean(p.categories?.location ?? (p.categories?.allLocations ?? []).join(', '));
    const country = p.country && /^[A-Z]{2}$/.test(p.country) ? normalizeCountry(p.country) : null;
    return {
      externalId: p.id,
      title: clean(p.text),
      department: clean(p.categories?.department ?? p.categories?.team),
      location,
      remote: (p.workplaceType ?? '').toLowerCase() === 'remote' || REMOTE.test(location),
      url: p.hostedUrl,
      postedAt: isoOrNull(p.createdAt),
      ...(country ? { country } : {}),
    };
  });
}

/** Ashby localities are free text: "New York City" → "New York"; a country name ("United States") is not a city. */
function ashbyCity(locality: string): string {
  if (!locality) return '';
  const known = resolvePlace(locality, { ignoreCase: true });
  if (known?.city) return known.city;
  if (!cityToCountry(locality) && normalizeCountry(locality)) return '';
  return locality;
}

export function normalizeAshby(data: AshbyJobsResponse): AtsJob[] {
  return (data.jobs ?? [])
    .filter((j) => j.isListed !== false)
    .map((j) => {
      const location = clean(j.location);
      const postal = j.address?.postalAddress;
      const country = postal?.addressCountry ? normalizeCountry(postal.addressCountry) : null;
      const city = ashbyCity(clean(postal?.addressLocality));
      return {
        externalId: j.id,
        title: clean(j.title),
        department: clean(j.department ?? j.team),
        location,
        remote: Boolean(j.isRemote) || (j.workplaceType ?? '').toLowerCase() === 'remote' || REMOTE.test(location),
        url: j.jobUrl,
        postedAt: isoOrNull(j.publishedAt),
        ...(country ? { country } : {}),
        ...(country && city ? { city } : {}),
      };
    });
}

// ---------------------------------------------------------------------------
// Fetching
// ---------------------------------------------------------------------------

export type BoardResult = { status: 'ok'; board: AtsBoard } | { status: 'missing' };

class HttpStatusError extends Error {
  constructor(
    readonly status: number,
    host: string,
  ) {
    super(`HTTP ${status} from ${host}`);
  }
}

async function getJson<T>(url: string, signal?: AbortSignal): Promise<T> {
  const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
  const res = await fetch(url, {
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    headers: { 'User-Agent': 'UnpostedBot/2.0', Accept: 'application/json' },
    cache: 'no-store',
  });
  if (!res.ok) throw new HttpStatusError(res.status, new URL(url).hostname);
  return (await res.json()) as T;
}

/**
 * Fetch one board. `missing` when the token does not exist (404, or Greenhouse/Ashby answering with no
 * board); throws on network errors, timeouts and other HTTP failures so callers do not record a false "none".
 */
export async function fetchBoard(
  provider: AtsProvider,
  token: string,
  opts: { signal?: AbortSignal; withDepartments?: boolean } = {},
): Promise<BoardResult> {
  try {
    let jobs: AtsJob[];
    let companyName: string | undefined;
    if (provider === 'greenhouse') {
      const data = await getJson<GreenhouseJobsResponse>(boardApiUrl(provider, token), opts.signal);
      if (!Array.isArray(data.jobs)) return { status: 'missing' };
      let departments: Map<string, string> | undefined;
      if (opts.withDepartments && data.jobs.length > 0) {
        try {
          const url = `https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(token)}/departments`;
          departments = greenhouseDepartmentMap(await getJson<GreenhouseDepartmentsResponse>(url, opts.signal));
        } catch {
          departments = undefined; // departments are a nicety; the jobs list is what matters
        }
      }
      jobs = normalizeGreenhouse(data, departments);
      companyName = data.jobs.map((j) => clean(j.company_name)).find(Boolean);
    } else if (provider === 'lever') {
      const data = await getJson<LeverPosting[]>(boardApiUrl(provider, token), opts.signal);
      if (!Array.isArray(data)) return { status: 'missing' };
      jobs = normalizeLever(data);
    } else {
      const data = await getJson<AshbyJobsResponse>(boardApiUrl(provider, token), opts.signal);
      if (!data || !Array.isArray(data.jobs)) return { status: 'missing' };
      jobs = normalizeAshby(data);
    }
    const unique = new Map(jobs.filter((j) => j.externalId && j.title && j.url).map((j) => [j.externalId, j]));
    return {
      status: 'ok',
      board: { provider, token, careersUrl: careersUrl(provider, token), ...(companyName ? { companyName } : {}), jobs: [...unique.values()] },
    };
  } catch (err) {
    if (err instanceof HttpStatusError && (err.status === 404 || err.status === 410)) return { status: 'missing' };
    throw err;
  }
}

// ---------------------------------------------------------------------------
// Discovery: candidate tokens and board/company consistency
// ---------------------------------------------------------------------------

export interface CompanyIdentity {
  name: string;
  slug: string;
  domain: string | null;
}

/** Tokens that are common words: a board under them is rarely the company we mean. */
const GENERIC_TOKENS = new Set([
  'app', 'apps', 'labs', 'lab', 'ai', 'data', 'cloud', 'health', 'tech', 'team', 'jobs', 'careers', 'the', 'company', 'group',
  'global', 'home', 'world', 'bank', 'capital', 'energy', 'software', 'systems', 'solutions', 'digital', 'studio', 'media',
  'network', 'robotics', 'security', 'finance', 'money', 'pay', 'care', 'bio', 'research', 'ventures', 'partners', 'one',
]);

const DOMAIN_AFFIX = /^(?:get|try|use|join|go|hey|hello|with|meet)(?=[a-z0-9]{3,})|(?<=[a-z0-9]{3,})(?:hq|app|inc|labs|ai)$/;

/** "getacme.co.uk" → ["getacme", "acme"]. */
export function domainLabels(domain: string | null): string[] {
  if (!domain) return [];
  const parts = domain.toLowerCase().replace(/^www\./, '').split('.').filter(Boolean);
  if (parts.length < 2) return [];
  const secondLevelIsSuffix = parts.length > 2 && parts[parts.length - 2].length <= 3;
  const label = parts[parts.length - (secondLevelIsSuffix ? 3 : 2)].replace(/[^a-z0-9-]/g, '');
  const stripped = label.replace(DOMAIN_AFFIX, '');
  return [...new Set([label, stripped].filter((l) => l.length >= 3))];
}

export interface Candidate {
  token: string;
  /** 'domain': the company's own domain label; 'name': the full company name joined or hyphenated. */
  basis: 'domain' | 'name';
}

/** Board tokens worth probing for a company, most likely first (at most `max`). */
export function candidateTokens(company: CompanyIdentity, max = 3): Candidate[] {
  const out: Candidate[] = [];
  const push = (token: string, basis: Candidate['basis']) => {
    const t = token.toLowerCase();
    if (t.length < 3 || GENERIC_TOKENS.has(t) || out.some((c) => c.token === t)) return;
    out.push({ token: t, basis });
  };
  for (const l of domainLabels(company.domain)) push(l, 'domain');
  const joined = slugify(company.name) || company.slug;
  push(joined, 'name');
  const hyphen = company.name
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/,?\s+(inc|llc|ltd|limited|corp|corporation|co|gmbh|plc)\.?$/i, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  if (hyphen.includes('-')) push(hyphen, 'name');
  return out.slice(0, max);
}

const NAME_NOISE = new Set(['inc', 'llc', 'ltd', 'limited', 'corp', 'corporation', 'co', 'gmbh', 'plc', 'pbc', 'technologies', 'technology', 'labs', 'hq', 'group', 'holdings', 'the']);

function nameWords(name: string): string[] {
  return name
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .split(/[^a-z0-9]+/)
    .filter((w) => w && !NAME_NOISE.has(w));
}

export function compactName(name: string): string {
  return nameWords(name).join('');
}

/** Same name, or one is the other plus extra words ("Acme" / "Acme Robotics Inc."), never a mere prefix ("Orbit" / "Orbital"). */
export function namesAgree(a: string, b: string): boolean {
  const x = nameWords(a);
  const y = nameWords(b);
  if (x.length === 0 || y.length === 0) return false;
  if (x.join('') === y.join('')) return true;
  const [short, long] = x.length <= y.length ? [x, y] : [y, x];
  return short.join('').length >= 4 && short.every((w, i) => long[i] === w);
}

function hostOf(url: string): string | null {
  try {
    return new URL(url).hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    return null;
  }
}

const ATS_HOSTS = /(?:^|\.)(?:greenhouse\.io|lever\.co|ashbyhq\.com)$/;

/**
 * Whether a board found under `candidate` really is this company's. Requires at least one open job.
 * - Greenhouse states the company name and often links postings on the company's own site: either must agree.
 * - Lever and Ashby state neither, so the token itself must be strong evidence: the company's own domain label, or,
 *   only when no domain is known, its full (not shortened) name of at least 5 characters.
 * - Postings hosted on some other company's site (a domain that is not the ATS and not ours) are rejected.
 */
export function boardMatchesCompany(board: AtsBoard, company: CompanyIdentity, candidate: Candidate): { ok: boolean; reason: string } {
  if (board.jobs.length === 0) return { ok: false, reason: 'no open jobs' };
  const domain = company.domain?.toLowerCase().replace(/^www\./, '') ?? null;
  const postingHosts = new Set(board.jobs.map((j) => hostOf(j.url)).filter((h): h is string => Boolean(h)));
  const foreignHosts = [...postingHosts].filter((h) => !ATS_HOSTS.test(h));
  const onOurDomain = domain !== null && foreignHosts.some((h) => h === domain || h.endsWith(`.${domain}`));
  if (foreignHosts.length > 0 && domain !== null && !onOurDomain) {
    // Postings live on a different company's site.
    const label = domainLabels(domain)[0];
    if (!label || !foreignHosts.some((h) => h.includes(label))) return { ok: false, reason: `postings hosted on ${foreignHosts[0]}` };
  }
  if (board.provider === 'greenhouse') {
    if (onOurDomain) return { ok: true, reason: 'postings on company domain' };
    if (board.companyName && namesAgree(board.companyName, company.name)) return { ok: true, reason: 'company name matches' };
    return { ok: false, reason: `board belongs to "${board.companyName ?? 'unknown'}"` };
  }
  if (candidate.basis === 'domain') return { ok: true, reason: 'token is the company domain' };
  // With a known domain, a name-only token is weaker than the domain itself ("Runway" vs runwayml.com).
  if (domain !== null) return { ok: false, reason: 'token does not match the company domain' };
  if (candidate.token.replace(/-/g, '').length >= 5 && candidate.token.replace(/-/g, '') === compactName(company.name)) {
    return { ok: true, reason: 'token is the full company name' };
  }
  return { ok: false, reason: 'token too weak to attribute' };
}

// ---------------------------------------------------------------------------
// Locations and velocity
// ---------------------------------------------------------------------------

export interface JobPlace {
  country?: string;
  city?: string;
}

export function jobPlace(job: Pick<AtsJob, 'location' | 'country' | 'city'>): JobPlace {
  const place = job.location ? resolvePlace(job.location, { ignoreCase: true }) : null;
  if (job.country) {
    const city = job.city || (place?.country === job.country ? place.city : undefined);
    return { country: job.country, ...(city ? { city } : {}) };
  }
  if (!job.location) return {};
  if (place) return place;
  const country = normalizeCountry(job.location);
  return country ? { country } : {};
}

/**
 * The company's dominant job location: the country of at least half the postings that state one,
 * and the most common city within it (only when it holds at least a third of that country's postings).
 */
export function dominantLocation(jobs: Array<Pick<AtsJob, 'location' | 'country' | 'city'>>): { country: string; city: string } | null {
  const byCountry = new Map<string, number>();
  const byCity = new Map<string, Map<string, number>>();
  let located = 0;
  for (const j of jobs) {
    const p = jobPlace(j);
    if (!p.country) continue;
    located++;
    byCountry.set(p.country, (byCountry.get(p.country) ?? 0) + 1);
    if (p.city) {
      const cities = byCity.get(p.country) ?? new Map<string, number>();
      cities.set(p.city, (cities.get(p.city) ?? 0) + 1);
      byCity.set(p.country, cities);
    }
  }
  if (located === 0) return null;
  const [country, count] = [...byCountry.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0];
  const runnerUp = [...byCountry.values()].sort((a, b) => b - a)[1] ?? 0;
  if (count / located < 0.5 || count === runnerUp) return null;
  const cities = [...(byCity.get(country) ?? new Map<string, number>()).entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  const city = cities.length > 0 && cities[0][1] / count >= 1 / 3 ? cities[0][0] : '';
  return { country, city };
}

export const VELOCITY_WINDOW_DAYS = 14;
export const MIN_NEW_ROLES = 3;
export const MIN_GROWTH = 0.3;

export interface Velocity {
  openRoles: number;
  newRoles14d: number;
  /** Open roles at the snapshot ~14 days ago, when one exists. */
  previousOpen: number | null;
  growth: number | null;
  /** Top departments among new roles (or all open roles when growth triggered). */
  departments: string[];
  triggered: boolean;
  reason: 'new_roles' | 'growth' | null;
}

export function topDepartments(jobs: Array<Pick<AtsJob, 'department'>>, max = 3): string[] {
  const counts = new Map<string, number>();
  for (const j of jobs) if (j.department) counts.set(j.department, (counts.get(j.department) ?? 0) + 1);
  return [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, max).map(([d]) => d);
}

/** Hiring velocity from open jobs (with their first-seen dates) and the open-role count ~14 days ago. */
export function computeVelocity(
  open: Array<{ department: string; firstSeenAt: string }>,
  previousOpen: number | null,
  now: number = Date.now(),
): Velocity {
  const since = now - VELOCITY_WINDOW_DAYS * 86_400_000;
  const fresh = open.filter((j) => new Date(j.firstSeenAt).getTime() >= since);
  const growth = previousOpen !== null && previousOpen > 0 ? (open.length - previousOpen) / previousOpen : null;
  const byNew = fresh.length >= MIN_NEW_ROLES;
  // Growth must also be at least two roles, so 1 → 2 open roles is not "100% growth".
  const byGrowth = growth !== null && growth >= MIN_GROWTH && open.length - (previousOpen ?? 0) >= 2;
  return {
    openRoles: open.length,
    newRoles14d: fresh.length,
    previousOpen,
    growth,
    departments: topDepartments(byNew || !byGrowth ? fresh : open),
    triggered: byNew || byGrowth,
    reason: byNew ? 'new_roles' : byGrowth ? 'growth' : null,
  };
}

export function velocityTitle(v: Velocity): string {
  const depts = v.departments.length > 0 ? ` (${v.departments.join(', ')})` : '';
  if (v.reason === 'growth' && v.growth !== null) {
    return `Open roles grew ${Math.round(v.growth * 100)}% to ${v.openRoles} in the last ${VELOCITY_WINDOW_DAYS} days${depts}`;
  }
  const n = v.newRoles14d;
  return `Posted ${n} new ${n === 1 ? 'role' : 'roles'} in the last ${VELOCITY_WINDOW_DAYS} days${depts}`;
}
