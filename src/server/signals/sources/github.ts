import 'server-only';
import { env } from '@/server/env';
import { companyDomainFromUrl, isPlausibleCompanyName } from '@/lib/signals/extract';
import { fetchJson, mapLimit, SourceError, type FetchOptions, type RawSignal } from '../types';

/**
 * GitHub: newly created, fast-rising repositories owned by organisations.
 * A company shipping new open-source work is growing its engineering effort.
 */

const API = 'https://api.github.com';
const MIN_STARS = 50;
const MAX_ORG_LOOKUPS_AUTHED = 25;
const MAX_ORG_LOOKUPS_ANON = 12; // unauthenticated quota is 60 requests/hour
const SPAM_REPO = /awesome|tutorial|course|homework|dotfiles|cheat-?sheet|interview|leetcode|crack|keygen|download|installer|free-/i;

interface Repo {
  name: string;
  full_name: string;
  html_url: string;
  description: string | null;
  stargazers_count: number;
  language: string | null;
  topics?: string[];
  created_at: string;
  fork: boolean;
  owner: { login: string; type: string };
}

interface Org {
  login: string;
  name: string | null;
  blog: string | null;
  location: string | null;
  description: string | null;
  public_repos: number;
  followers: number;
}

function headers(): Record<string, string> {
  const token = env.githubToken();
  return {
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
  };
}

function isSpam(repo: Repo): boolean {
  if (repo.fork || SPAM_REPO.test(repo.name)) return true;
  return (repo.topics ?? []).some((t) => /-(download|free|installer|setup|crack)$/.test(t));
}

function normaliseWebsite(blog: string | null): string | null {
  const b = blog?.trim();
  if (!b) return null;
  return b.startsWith('http') ? b : `https://${b}`;
}

function tagsFor(repos: Repo[]): string[] {
  const tags = new Set<string>();
  for (const r of repos) {
    if (r.language) tags.add(r.language);
    for (const t of r.topics ?? []) tags.add(t);
  }
  return [...tags].slice(0, 15);
}

/** When the org lookup fails (rate limit), fall back to what the search result itself says. */
function orgFromRepo(repo: Repo): Org {
  return { login: repo.owner.login, name: null, blog: null, location: null, description: null, public_repos: 0, followers: 0 };
}

function toRawSignal(org: Org, repo: Repo, orgRepos: Repo[]): RawSignal | null {
  const companyName = (org.name ?? org.login).trim();
  if (!isPlausibleCompanyName(companyName, { allowLowercase: true })) return null;
  const website = normaliseWebsite(org.blog);
  const domain = companyDomainFromUrl(website);
  return {
    source: 'github',
    kind: 'engineering',
    companyName,
    title: `${companyName} released ${repo.full_name} (${repo.stargazers_count.toLocaleString('en-US')} stars)`,
    url: repo.html_url,
    summary: repo.description?.slice(0, 400) ?? '',
    amountUsd: null,
    publishedAt: new Date(repo.created_at).toISOString(),
    metadata: {
      repo: repo.full_name,
      stars: repo.stargazers_count,
      language: repo.language,
      topics: repo.topics ?? [],
      org: org.login,
      org_followers: org.followers,
    },
    ...(website ? { companyWebsite: website } : {}),
    ...(domain ? { companyDomain: domain } : {}),
    ...(org.location ? { companyLocation: org.location.trim() } : {}),
    ...(org.description ? { companyDescription: org.description.trim().slice(0, 300) } : {}),
    tags: tagsFor(orgRepos),
    sourceScore: Math.min(1, repo.stargazers_count / 2000),
  };
}

export async function fetchSignals({ signal, sinceHours }: FetchOptions): Promise<RawSignal[]> {
  const since = new Date(Date.now() - sinceHours * 3600_000).toISOString().slice(0, 10);
  const q = `created:>${since} stars:>${MIN_STARS}`;
  const params = new URLSearchParams({ q, sort: 'stars', order: 'desc', per_page: '100' });

  let repos: Repo[];
  try {
    repos = (await fetchJson<{ items: Repo[] }>(`${API}/search/repositories?${params}`, signal, headers())).items;
  } catch (err) {
    throw new SourceError('github', err instanceof Error ? err.message : 'search failed');
  }

  const byOrg = new Map<string, Repo[]>();
  for (const repo of repos) {
    if (repo.owner.type !== 'Organization' || isSpam(repo)) continue;
    const list = byOrg.get(repo.owner.login) ?? [];
    list.push(repo);
    byOrg.set(repo.owner.login, list);
  }

  const cap = env.githubToken() ? MAX_ORG_LOOKUPS_AUTHED : MAX_ORG_LOOKUPS_ANON;
  const logins = [...byOrg.keys()].slice(0, cap);
  const orgs = await mapLimit(logins, 5, (login) =>
    fetchJson<Org>(`${API}/orgs/${encodeURIComponent(login)}`, signal, headers()),
  );

  const out: RawSignal[] = [];
  logins.forEach((login, i) => {
    const orgRepos = byOrg.get(login) ?? [];
    const org = orgs[i] ?? orgFromRepo(orgRepos[0]);
    for (const repo of orgRepos) {
      const raw = toRawSignal(org, repo, orgRepos);
      if (raw) out.push(raw);
    }
  });
  const failedLookups = orgs.filter((o) => o === null).length;
  if (failedLookups > 0) {
    const hint = env.githubToken() ? '' : ' (likely the unauthenticated rate limit; set GITHUB_PAT)';
    throw new SourceError('github', `${failedLookups} of ${logins.length} organisation lookups failed${hint}`, out);
  }
  return out;
}
