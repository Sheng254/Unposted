import 'server-only';
import type { PGlite } from '@electric-sql/pglite';
import type { Json, SignalKind } from '@/lib/database.types';
import { cleanCompanyName, extractSignal, isPlausibleCompanyName, mightBeSignal, stripPublisherSuffix } from '@/lib/signals/extract';
import { withAdmin } from '@/server/db/client';
import { decodeXmlEntities, fetchText, mapLimit, SourceError, type FetchOptions, type RawSignal } from '../types';
import { countryCodeFor, countryName, headlinePlace, resolvePlace, type PlaceMention } from './places';

/**
 * Google News RSS. Base queries plus queries generated from what active users target
 * (countries and industries), including non-tech industries and expansion / office-opening news.
 * Best effort: Google intermittently serves a "Sorry…" block page, which is detected and
 * reported as a source error rather than parsed.
 */

const BASE_QUERIES = [
  '"raises" ("Series A" OR "Series B" OR "Series C")',
  '"raises" ("seed round" OR "seed funding")',
  '"startup" "raises" million',
  '"is hiring" engineers startup',
  '("appoints" OR "names") ("CTO" OR "VP of Engineering")',
  '"acquires" startup',
  '("opens office" OR "new office in" OR "expands to" OR "new headquarters") company',
  '"to hire" jobs company',
];

/** Industries that always get coverage, so non-tech candidates see companies too. */
export const NON_TECH_INDUSTRIES = [
  'healthcare', 'hospital', 'pharma', 'bank', 'insurance', 'retail', 'manufacturing', 'logistics', 'education',
  'hospitality', 'energy', 'construction',
];

/** Countries covered even when no user targets them, rotated across runs. */
export const DEFAULT_COUNTRIES = [
  'SG', 'GB', 'IN', 'AU', 'CA', 'DE', 'FR', 'NL', 'IE', 'IL', 'JP', 'KR', 'ID', 'MY', 'PH', 'VN', 'TH', 'AE', 'NG',
  'KE', 'ZA', 'BR', 'MX', 'ES', 'IT', 'SE',
];

/**
 * Countries with an English Google News edition (verified: other `ceid`s silently fall back to US:en).
 * Countries without one use the US edition with the country named in the query.
 */
const ENGLISH_EDITIONS = new Set(['US', 'SG', 'GB', 'IN', 'AU', 'CA', 'IE', 'IL', 'NG', 'KE', 'ZA', 'PH', 'NZ', 'MY', 'ID', 'PK']);

export interface Locale {
  hl: string;
  gl: string;
  ceid: string;
}

export function localeFor(country: string | undefined): Locale {
  const c = country && ENGLISH_EDITIONS.has(country) ? country : 'US';
  return { hl: `en-${c}`, gl: c, ceid: `${c}:en` };
}

/** Profile industry labels (src/lib/taxonomy.ts INDUSTRIES, plus older labels) → news search terms. Unknown labels are used as written. */
const INDUSTRY_TERMS: Record<string, string> = {
  'ai / machine learning': 'AI',
  'developer tools': 'developer tools',
  infrastructure: 'cloud infrastructure',
  'data & analytics': 'data analytics',
  security: 'cybersecurity',
  fintech: 'fintech',
  'financial services': 'bank',
  insurance: 'insurance',
  healthcare: 'healthcare',
  'healthcare providers': 'hospital',
  biotech: 'biotech',
  pharma: 'pharma',
  'medical devices': 'medtech',
  'climate & energy': 'energy',
  robotics: 'robotics',
  'hardware & semiconductors': 'semiconductor',
  'space & aerospace': 'aerospace',
  defense: 'defense',
  'mobility & automotive': 'automotive',
  manufacturing: 'manufacturing',
  'construction & real estate': 'construction',
  'real estate': 'real estate',
  'retail & e-commerce': 'retail',
  'e-commerce': 'ecommerce',
  consumer: 'consumer brand',
  'food & beverage': 'food company',
  'hospitality & travel': 'hospitality',
  'logistics & supply chain': 'logistics',
  education: 'education',
  'media & entertainment': 'media company',
  gaming: 'gaming',
  crypto: 'crypto',
  'hr & recruiting': 'HR tech',
  'marketing & advertising': 'marketing agency',
  legal: 'law firm',
  'government & public sector': 'govtech',
  nonprofit: 'nonprofit',
  agriculture: 'agriculture',
  telecom: 'telecom',
  'enterprise software': 'software',
};

export function industryTerm(label: string): string | null {
  const key = label.trim().toLowerCase();
  if (!key || key === 'other') return null;
  if (INDUSTRY_TERMS[key]) return INDUSTRY_TERMS[key];
  const cleaned = key.replace(/[&/]+/g, ' ').replace(/[^\p{L}\p{N} -]/gu, '').replace(/\s+/g, ' ').trim();
  return cleaned.length >= 2 ? cleaned : null;
}

export interface NewsTargets {
  /** ISO codes, most-targeted first. */
  countries: string[];
  /** Search terms, most-targeted first. */
  industries: string[];
}

export interface NewsFeed {
  key: string;
  query: string;
  locale: Locale;
  /** Set when the query is scoped to one country. */
  country?: string;
  industry?: string;
  /** True for feeds generated from users' targets (prioritised every run). */
  targeted: boolean;
}

function byFrequency(values: string[]): string[] {
  const counts = new Map<string, number>();
  for (const v of values) counts.set(v, (counts.get(v) ?? 0) + 1);
  return [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([v]) => v);
}

/** Distinct countries / industries of onboarded users. Never throws. */
export async function loadNewsTargets(db?: PGlite): Promise<NewsTargets> {
  try {
    const rows = await withAdmin(
      (sql) =>
        sql.many<{ target_locations: string[]; home_country: string; target_industries: string[] }>(
          `select target_locations, home_country, target_industries from profiles
            where onboarded_at is not null`,
        ),
      db,
    );
    return targetsFromProfiles(rows);
  } catch (err) {
    console.error('[news] could not read profile targets', err);
    return { countries: [], industries: [] };
  }
}

export function targetsFromProfiles(
  rows: Array<{ target_locations: string[]; home_country: string; target_industries: string[] }>,
): NewsTargets {
  const countries: string[] = [];
  const industries: string[] = [];
  for (const r of rows) {
    const mine = new Set<string>();
    if (r.home_country && countryName(r.home_country.toUpperCase())) mine.add(r.home_country.toUpperCase());
    for (const loc of r.target_locations ?? []) {
      const code = countryCodeFor(loc);
      if (code) mine.add(code);
    }
    countries.push(...mine);
    const terms = new Set((r.target_industries ?? []).map(industryTerm).filter((t): t is string => Boolean(t)));
    industries.push(...terms);
  }
  return { countries: byFrequency(countries), industries: byFrequency(industries) };
}

function countryFeeds(code: string, targeted: boolean): NewsFeed[] {
  const name = countryName(code);
  if (!name) return [];
  const locale = localeFor(code);
  const q = (kind: string, query: string): NewsFeed => ({ key: `country:${code}:${kind}`, query, locale, country: code, targeted });
  return [
    q('funding', `("raises" OR "secures") (funding OR million OR "Series A" OR "seed") "${name}"`),
    q('hiring', `("to hire" OR "will hire" OR "to create") jobs "${name}"`),
    q('expansion', `("opens office" OR "new office" OR "expands to" OR "new headquarters" OR "opens new") "${name}"`),
  ];
}

function industryFeeds(term: string, targeted: boolean): NewsFeed[] {
  const locale = localeFor('US');
  return [
    { key: `industry:${term}:funding`, query: `"${term}" ("raises" OR "secures") million`, locale, industry: term, targeted },
    {
      key: `industry:${term}:expansion`,
      query: `"${term}" ("opens" OR "expands" OR "to hire" OR "new headquarters") jobs`,
      locale,
      industry: term,
      targeted,
    },
  ];
}

/** Every feed worth fetching, most important first. US base queries lead; user targets next; defaults rotate. */
export function buildNewsFeeds(targets: NewsTargets): NewsFeed[] {
  const feeds: NewsFeed[] = BASE_QUERIES.map((query, i) => ({ key: `base:${i}`, query, locale: localeFor('US'), targeted: false }));
  const userCountries = targets.countries.filter((c) => countryName(c));
  for (const c of userCountries) if (c !== 'US') feeds.push(...countryFeeds(c, true));
  for (const term of targets.industries) {
    feeds.push(...industryFeeds(term, true));
    for (const c of userCountries.slice(0, 3)) {
      const name = countryName(c);
      if (name) {
        feeds.push({
          key: `country-industry:${c}:${term}`,
          query: `"${term}" ("raises" OR "expands" OR "opens" OR "to hire") "${name}"`,
          locale: localeFor(c),
          country: c,
          industry: term,
          targeted: true,
        });
      }
    }
  }
  for (const c of DEFAULT_COUNTRIES) if (!userCountries.includes(c)) feeds.push(...countryFeeds(c, false));
  for (const term of NON_TECH_INDUSTRIES) if (!targets.industries.includes(term)) feeds.push(...industryFeeds(term, false));
  const seen = new Set<string>();
  return feeds.filter((f) => (seen.has(f.key) ? false : (seen.add(f.key), true)));
}

export const MAX_FEEDS_PER_RUN = 30;
const MAX_FIXED = 16;

/**
 * The feeds for this run: base queries and the top user-targeted feeds every time, the rest
 * rotated in a window that advances every hour (deterministic for a given hour).
 */
export function selectFeedsForRun(feeds: NewsFeed[], hourIndex: number, cap = MAX_FEEDS_PER_RUN): NewsFeed[] {
  if (feeds.length <= cap) return feeds;
  const fixedCount = Math.min(MAX_FIXED, cap - 1);
  const fixed = feeds.slice(0, fixedCount);
  const pool = feeds.slice(fixedCount);
  const window = cap - fixed.length;
  const start = ((hourIndex * window) % pool.length + pool.length) % pool.length;
  const rotated = Array.from({ length: Math.min(window, pool.length) }, (_, i) => pool[(start + i) % pool.length]);
  return [...fixed, ...rotated];
}

export function feedUrl(feed: NewsFeed, days: number): string {
  const q = `${feed.query} when:${days}d`;
  return `https://news.google.com/rss/search?${new URLSearchParams({ q, ...feed.locale })}`;
}

// ---------------------------------------------------------------------------
// Parsing
// ---------------------------------------------------------------------------

export interface Item {
  title: string;
  link: string;
  pubDate: string;
  source: string;
}

function tag(xml: string, name: string): string {
  const m = xml.match(new RegExp(`<${name}[^>]*>([\\s\\S]*?)</${name}>`));
  return m ? decodeXmlEntities(m[1]).trim() : '';
}

export function parseRss(xml: string): Item[] {
  const items = xml.match(/<item>[\s\S]*?<\/item>/g) ?? [];
  return items.map((it) => ({
    title: tag(it, 'title'),
    link: tag(it, 'link'),
    pubDate: tag(it, 'pubDate'),
    source: tag(it, 'source'),
  }));
}

function isBlockPage(body: string): boolean {
  return !body.includes('<rss') || /<title>\s*Sorry/i.test(body) || /unusual traffic/i.test(body);
}

// ---------------------------------------------------------------------------
// Expansion / hiring-volume headlines ("X opens office in Singapore", "X to hire 500 in Dublin")
// ---------------------------------------------------------------------------

export interface ExpansionHeadline {
  companyName: string;
  kind: Extract<SignalKind, 'expansion' | 'hiring'>;
  /** Raw place text from the headline, e.g. "Singapore". */
  place?: string;
  jobs?: number;
}

const FACILITY =
  '(?:office|offices|hub|headquarters|hq|campus|engineering (?:center|centre)|r&d (?:center|centre)|tech (?:center|centre)|innovation (?:center|centre)|(?:data )?(?:center|centre)|facility|plant|factory|clinic|hospital|store|branch|base|operations|presence)';
const OPEN_VERB =
  '(?:opens|opened|to open|will open|plans to open|is opening|unveils|sets up|to set up|establishes|launches|inaugurates|breaks ground on)';
const OPENS_RE = new RegExp(
  `^(.+?)\\s+${OPEN_VERB}\\s+(?:(?:a|an|its|new|first|second|third|larger|bigger|regional|global|international|flagship|european|asian|apac|emea|us|u\\.s\\.|uk|\\$?[\\d.]+\\s?(?:m|million|bn|billion))\\s+){0,3}(?:[\\p{Lu}][\\p{L}.-]*\\s+){0,2}${FACILITY}\\b(.*)$`,
  'iu',
);
const EXPANDS_RE =
  /^(.+?)\s+(?:expands|expanding|expanded|to expand|will expand|plans to expand|is expanding)\s+(?:(?:its\s+)?(?:operations|presence|footprint|business|team)\s+)?(?:in|into|to)\s+(.+)$/i;
const MOVES_HQ_RE =
  /^(.+?)\s+(?:moves|relocates|to move|to relocate|will move|shifts)\s+(?:its\s+)?(?:global\s+)?(?:headquarters|hq|head office)\s+to\s+(.+)$/i;
const HIRE_N_RE =
  /^(.+?)\s+(?:to|will|plans to|set to|is set to|aims to|looks to|wants to|is to)\s+(?:hire|create|add|recruit)\s+(?:up to\s+|over\s+|more than\s+|nearly\s+|about\s+|around\s+|another\s+)?([\d,]+)\s+(?:new\s+)?(?:jobs|workers|employees|staff|people|roles|engineers|positions|nurses|hires)\b(.*)$/i;
const CREATING_N = /\b(?:creating|to create|adding|with)\s+([\d,]+)\s+(?:new\s+)?(?:jobs|roles|positions)\b/i;

const PLACE_STOP = /^(?:to|as|with|for|and|amid|after|creating|on|in|by|from|at|while|that|which|despite|following|plans|will|is)$/i;

/** First capitalised run after "in"/"to" ("… office in São Paulo to serve …" → "São Paulo"). */
export function placeAfterPreposition(rest: string, leading = /\b(?:in|at|to|into)\s+/i): string | undefined {
  const m = rest.match(new RegExp(`${leading.source}(.+)$`, 'i'));
  const text = (m ? m[1] : rest).replace(/^the\s+/i, '');
  const words: string[] = [];
  for (const w of text.split(/\s+/)) {
    const clean = w.replace(/[,;:!?'"’)(]+$/g, '');
    if (!clean || PLACE_STOP.test(clean) || !/^[\p{Lu}]/u.test(clean)) break;
    words.push(clean);
    if (words.length >= 4 || /[,;:]$/.test(w)) break;
  }
  return words.length ? words.join(' ') : undefined;
}

function plausible(rawName: string): string | null {
  const name = cleanCompanyName(rawName);
  return isPlausibleCompanyName(name) ? name : null;
}

export function extractExpansion(headline: string): ExpansionHeadline | null {
  const title = headline.replace(/[‘’]/g, "'").replace(/\s+/g, ' ').trim();
  const hire = title.match(HIRE_N_RE);
  if (hire) {
    const name = plausible(hire[1]);
    const jobs = Number(hire[2].replace(/,/g, ''));
    if (name && jobs > 0) return { companyName: name, kind: 'hiring', jobs, place: placeAfterPreposition(hire[3], /\b(?:in|at)\s+/i) };
  }
  const moves = title.match(MOVES_HQ_RE);
  if (moves) {
    const name = plausible(moves[1]);
    if (name) return { companyName: name, kind: 'expansion', place: placeAfterPreposition(moves[2], /^/) };
  }
  const opens = title.match(OPENS_RE);
  if (opens) {
    const name = plausible(opens[1]);
    if (name) {
      // "X opens Singapore office" puts the place before the facility word.
      const before = title.slice(opens[1].length).match(new RegExp(`((?:[\\p{Lu}][\\p{L}.-]*\\s+){1,2})${FACILITY}\\b`, 'u'));
      const placeBefore = before ? before[1].trim() : undefined;
      const place = placeAfterPreposition(opens[2], /\b(?:in|at)\s+/i) ?? (placeBefore && resolvePlace(placeBefore) ? placeBefore : undefined);
      const jobs = title.match(CREATING_N);
      return { companyName: name, kind: 'expansion', place, ...(jobs ? { jobs: Number(jobs[1].replace(/,/g, '')) } : {}) };
    }
  }
  const expands = title.match(EXPANDS_RE);
  if (expands) {
    const name = plausible(expands[1]);
    const place = placeAfterPreposition(expands[2], /^/);
    // "expands into PC gaming" is a market, not a place: require a recognised place.
    if (name && place && resolvePlace(place)) return { companyName: name, kind: 'expansion', place };
  }
  return null;
}

/** City + country for an expansion place: known places resolve, unknown capitalised places stay as a city. */
function placeFields(place: string | undefined, fallbackCountry: string | undefined): PlaceMention | null {
  if (!place) return fallbackCountry ? { country: fallbackCountry } : null;
  const resolved = resolvePlace(place);
  if (resolved) return resolved;
  // An unrecognised phrase ("new manufacturing facility") is never stored as a city.
  return fallbackCountry ? { country: fallbackCountry } : null;
}

/** VC funds raising a fund are not employers worth contacting ("Acme Ventures closes $200M Fund II"). */
export function isInvestmentVehicle(companyName: string, title: string): boolean {
  if (/\b(?:ventures|capital|partners|fund|funds|vc|investments)$/i.test(companyName)) return true;
  // "T. Rowe Price raises $880M for late-stage startups": an investor raising money to invest.
  if (/\braises?\s+(?:a\s+)?[$€£]?[\d.,]+\s?(?:m|bn|b|million|billion)?\s+(?:for|to back|to invest in)\s+(?:[\w-]+\s+){0,2}(?:startups|companies|founders)\b/i.test(title)) return true;
  return /\b(?:new|debut|first|second|third|fourth|maiden|venture|growth|seed|opportunity|[$€£][\d.,]+\s?(?:m|bn|b|million|billion))\s+fund\b|\bfund\s+(?:I{1,3}|IV|V|VI{0,3}|\d)\b/i.test(title);
}

// ---------------------------------------------------------------------------
// Item → RawSignal
// ---------------------------------------------------------------------------

export function toRawSignal(item: Item, cutoffMs: number, feed?: Pick<NewsFeed, 'country' | 'industry'>): RawSignal | null {
  if (!item.title || !item.link) return null;
  const published = new Date(item.pubDate);
  if (Number.isNaN(published.getTime()) || published.getTime() < cutoffMs) return null;
  const headline = stripPublisherSuffix(item.title);

  const expansion = extractExpansion(headline);
  const extracted = expansion ? null : extractSignal(headline);
  if (!expansion && !extracted) {
    // The rules can't read it. If it might still be a signal, pass it on without a company so the AI model
    // reads it during ingest; if the model can't name a company and a signal, it is dropped there.
    if (!mightBeSignal(headline)) return null;
    return {
      source: 'news',
      kind: 'growth',
      companyName: '',
      title: headline,
      url: item.link,
      summary: '',
      amountUsd: null,
      publishedAt: published.toISOString(),
      metadata: {
        publisher: item.source,
        ...(feed?.country ? { feed_country: feed.country } : {}),
        ...(feed?.industry ? { feed_industry: feed.industry } : {}),
      },
      ...(item.source ? { outlet: item.source } : {}),
      extraction: 'rules',
      extractionConfidence: 0,
    };
  }
  const companyName = expansion?.companyName ?? (extracted as NonNullable<typeof extracted>).companyName;
  const kind: SignalKind = expansion?.kind ?? (extracted as NonNullable<typeof extracted>).kind;
  if (kind === 'funding' && isInvestmentVehicle(companyName, headline)) return null;

  // Location: the expansion's own place, else the headline's framing, else the feed's country.
  const framed = headlinePlace(headline, companyName);
  // The feed's country is never used as a default: "Yutong opens Chile centre" in the Singapore feed is not Singapore.
  const place = expansion ? placeFields(expansion.place, framed?.country) : framed;
  // Only a place the headline names; a regional feed's country is kept in metadata, not asserted as HQ.
  const country = place?.country;
  const city = place?.city ?? (expansion?.place && !resolvePlace(expansion.place) ? expansion.place : undefined);

  const metadata: Record<string, Json> = {
    publisher: item.source,
    ...(feed?.country ? { feed_country: feed.country } : {}),
    ...(feed?.industry ? { feed_industry: feed.industry } : {}),
    ...(expansion?.place ? { place: expansion.place } : {}),
    ...(expansion?.jobs ? { jobs: expansion.jobs } : {}),
  };
  if (extracted) {
    if (extracted.roundLabel) metadata.round = extracted.roundLabel;
    if (extracted.currency) metadata.currency = extracted.currency;
    if (extracted.batch) metadata.batch = extracted.batch;
    if (extracted.role) metadata.role = extracted.role;
    if (extracted.target) metadata.target = extracted.target;
  }

  return {
    source: 'news',
    kind,
    companyName,
    title: headline,
    url: item.link,
    summary: '',
    amountUsd: extracted?.amountUsd ?? null,
    publishedAt: published.toISOString(),
    metadata,
    ...(item.source ? { outlet: item.source } : {}),
    ...(extracted?.roundLabel ? { round: extracted.roundLabel } : {}),
    ...(city ? { companyCity: city } : {}),
    ...(country ? { companyCountry: country, locationSource: 'article' as const } : {}),
    extraction: 'rules',
  };
}

export async function fetchSignals(opts: FetchOptions): Promise<RawSignal[]> {
  return fetchNewsSignals(opts, await loadNewsTargets());
}

/** Fetch this run's feeds for the given targets (exported so tests and live checks need no database). */
export async function fetchNewsSignals(
  { signal, sinceHours }: FetchOptions,
  targets: NewsTargets,
  now: number = Date.now(),
): Promise<RawSignal[]> {
  const days = Math.max(1, Math.min(7, Math.ceil(sinceHours / 24)));
  const feeds = selectFeedsForRun(buildNewsFeeds(targets), Math.floor(now / 3600_000));
  let blocked = 0;
  const results = await mapLimit(feeds, 4, async (feed) => {
    const body = await fetchText(feedUrl(feed, days), signal, {
      'User-Agent': 'Mozilla/5.0 (compatible; UnpostedBot/2.0)',
      Accept: 'application/rss+xml, application/xml, text/xml',
    });
    if (isBlockPage(body)) {
      blocked++;
      throw new Error('blocked');
    }
    return parseRss(body).map((item) => ({ item, feed }));
  });

  if (results.every((f) => f === null)) {
    throw new SourceError('news', blocked > 0 ? 'Google News served a block page' : signal.aborted ? 'timed out' : 'every feed failed');
  }

  const cutoff = now - sinceHours * 3600_000;
  const seenKeys = new Set<string>();
  const seenUrls = new Set<string>();
  const out: RawSignal[] = [];
  for (const { item, feed } of results.flatMap((f) => f ?? [])) {
    if (seenUrls.has(item.link)) continue;
    seenUrls.add(item.link);
    const raw = toRawSignal(item, cutoff, feed);
    if (!raw) continue;
    // The same story syndicates across publishers: keep one per company + kind + amount.
    // Headlines left for the AI model have no company yet, so those are keyed by their text.
    const key = raw.companyName ? `${raw.companyName.toLowerCase()}|${raw.kind}|${raw.amountUsd ?? ''}` : `?|${raw.title.toLowerCase()}`;
    if (seenKeys.has(key)) continue;
    seenKeys.add(key);
    out.push(raw);
  }
  const failed = results.filter((f) => f === null).length;
  if (failed > 0) {
    const reason = blocked > 0 ? `Google News blocked ${blocked} of ${feeds.length} feeds` : `${failed} of ${feeds.length} feeds failed`;
    throw new SourceError('news', reason, out);
  }
  return out;
}
