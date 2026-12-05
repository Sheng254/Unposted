import 'server-only';
import type { Json, SignalKind } from '@/lib/database.types';
import { cleanCompanyName, extractSignal, isPlausibleCompanyName, mightBeSignal, parseAmount, parseRoundLabel } from '@/lib/signals/extract';
import { decodeXmlEntities, fetchText, mapLimit, SourceError, type FetchOptions, type RawSignal } from '../types';
import { extractExpansion, isInvestmentVehicle } from './news';
import { countryCodeFor, headlinePlace, resolvePlace } from './places';

/**
 * Publisher RSS feeds with higher-quality funding coverage, chosen for regional and non-tech reach.
 * Only funding, launch, hiring and expansion headlines are kept; editorial is skipped.
 * A failed feed is reported as a partial source error and the others are still stored.
 * Not included: EU-Startups, e27 and FinSMEs answer automated clients with a bot challenge (HTTP 403).
 */

export interface PublisherFeed {
  outlet: string;
  url: string;
  /** Country of a single-country outlet, used only when the headline names no place. */
  country?: string;
}

export const FEEDS: PublisherFeed[] = [
  { outlet: 'TechCrunch', url: 'https://techcrunch.com/feed/' },
  { outlet: 'Tech.eu', url: 'https://tech.eu/feed/' },
  { outlet: 'Sifted', url: 'https://sifted.eu/feed' },
  { outlet: 'UKTN', url: 'https://www.uktech.news/feed', country: 'GB' },
  { outlet: 'Inc42', url: 'https://inc42.com/feed/', country: 'IN' },
  { outlet: 'YourStory', url: 'https://yourstory.com/feed', country: 'IN' },
  { outlet: 'Tech in Asia', url: 'https://www.techinasia.com/feed' },
  { outlet: 'TechCabal', url: 'https://techcabal.com/feed/' },
  { outlet: 'BetaKit', url: 'https://betakit.com/feed/', country: 'CA' },
  { outlet: 'Fierce Healthcare', url: 'https://www.fiercehealthcare.com/rss/xml' },
];

const KEEP: ReadonlySet<SignalKind> = new Set<SignalKind>(['funding', 'launch', 'hiring', 'expansion']);

export interface PublisherItem {
  title: string;
  link: string;
  pubDate: string;
  categories: string[];
}

function tag(xml: string, name: string): string {
  const m = xml.match(new RegExp(`<${name}[^>]*>([\\s\\S]*?)</${name}>`));
  return m ? decodeXmlEntities(m[1]).trim() : '';
}

export function parsePublisherRss(xml: string): PublisherItem[] {
  const items = xml.match(/<item>[\s\S]*?<\/item>/g) ?? [];
  return items.map((it) => ({
    title: tag(it, 'title').replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim(),
    link: tag(it, 'link'),
    pubDate: tag(it, 'pubDate'),
    categories: [...it.matchAll(/<category[^>]*>([\s\S]*?)<\/category>/g)].map((m) => decodeXmlEntities(m[1]).trim()),
  }));
}

/** "NVIDIA backs British AI startup Hiverge in €37 million round" → Hiverge. */
const BACKS_RE =
  /^(.+?)\s+(?:backs|leads|co-leads|invests in)\s+(.+?)\s+(?:in|with)\s+(?:a|an|its)?\s*([$€£]\s?[\d.,]+\s?(?:million|billion|m|bn|b)?)\s+(?:[\w-]+\s+){0,2}(?:round|investment|funding|raise)\b/i;

function extractBacked(title: string): { companyName: string; amountUsd: number | null; round?: string } | null {
  const m = title.replace(/[‘’]/g, "'").match(BACKS_RE);
  if (!m) return null;
  const companyName = cleanCompanyName(m[2]);
  if (!isPlausibleCompanyName(companyName)) return null;
  const round = parseRoundLabel(title);
  return { companyName, amountUsd: parseAmount(m[3])?.amountUsd ?? null, ...(round ? { round } : {}) };
}

/** Some publishers tag each story "UK-Startups", "Finland-Startups", …. */
function categoryCountry(categories: string[]): string | undefined {
  const codes = new Set<string>();
  for (const c of categories) {
    const m = c.match(/^(.+)-Startups$/i);
    const code = m ? countryCodeFor(m[1]) : null;
    if (code) codes.add(code);
  }
  return codes.size === 1 ? [...codes][0] : undefined;
}

export function toRawSignal(item: PublisherItem, outlet: string, cutoffMs: number, feedCountry?: string): RawSignal | null {
  if (!item.title || !item.link) return null;
  const published = new Date(item.pubDate);
  if (Number.isNaN(published.getTime()) || published.getTime() < cutoffMs) return null;
  const headline = item.title.replace(/\s+/g, ' ').trim();

  const expansion = extractExpansion(headline);
  const extracted = expansion ? null : extractSignal(headline);
  const backed = expansion || extracted ? null : extractBacked(headline);

  let companyName: string;
  let kind: SignalKind;
  let amountUsd: number | null = null;
  let round: string | undefined;
  if (expansion) {
    companyName = expansion.companyName;
    kind = expansion.kind;
  } else if (extracted) {
    companyName = extracted.companyName;
    kind = extracted.kind;
    amountUsd = extracted.amountUsd;
    round = extracted.roundLabel;
  } else if (backed) {
    companyName = backed.companyName;
    kind = 'funding';
    amountUsd = backed.amountUsd;
    round = backed.round;
  } else {
    // The rules can't read it. If it might still be a signal, the AI model reads it during ingest.
    if (!mightBeSignal(headline)) return null;
    return {
      source: 'rss',
      kind: 'growth',
      companyName: '',
      title: headline,
      url: item.link,
      summary: '',
      amountUsd: null,
      publishedAt: published.toISOString(),
      metadata: { publisher: outlet, categories: item.categories.slice(0, 8) },
      outlet,
      extraction: 'rules',
      extractionConfidence: 0,
      sourceReliability: 0.85,
    };
  }
  if (!KEEP.has(kind)) return null;
  if (kind === 'funding' && isInvestmentVehicle(companyName, headline)) return null;

  const framed = headlinePlace(headline, companyName);
  const fromCategory = categoryCountry(item.categories);
  const expansionPlace = expansion?.place ? resolvePlace(expansion.place) : null;
  const country = expansionPlace?.country ?? framed?.country ?? fromCategory ?? (expansion ? undefined : feedCountry);
  // An unresolved expansion place ("expands into PC gaming") is only a city when a country is known.
  const city = expansionPlace?.city ?? (expansion?.place && !expansionPlace && country ? expansion.place : framed?.city);

  const metadata: Record<string, Json> = {
    publisher: outlet,
    ...(round ? { round } : {}),
    ...(extracted?.currency ? { currency: extracted.currency } : {}),
    ...(extracted?.batch ? { batch: extracted.batch } : {}),
    ...(expansion?.place ? { place: expansion.place } : {}),
    ...(expansion?.jobs ? { jobs: expansion.jobs } : {}),
    categories: item.categories.slice(0, 8),
  };

  return {
    source: 'rss',
    kind,
    companyName,
    title: headline,
    url: item.link,
    summary: '',
    amountUsd,
    publishedAt: published.toISOString(),
    metadata,
    outlet,
    ...(round ? { round } : {}),
    ...(city ? { companyCity: city } : {}),
    ...(country ? { companyCountry: country, locationSource: 'article' as const } : {}),
    extraction: 'rules',
    sourceReliability: 0.85,
  };
}

export async function fetchSignals({ signal, sinceHours }: FetchOptions): Promise<RawSignal[]> {
  const results = await mapLimit(FEEDS, 4, async (feed) => {
    const body = await fetchText(feed.url, signal, {
      'User-Agent': 'Mozilla/5.0 (compatible; UnpostedBot/2.0)',
      Accept: 'application/rss+xml, application/xml, text/xml',
    });
    if (!body.includes('<rss')) throw new Error(`unexpected response from ${feed.outlet}`);
    return parsePublisherRss(body).map((item) => ({ item, feed }));
  });
  if (results.every((r) => r === null)) throw new SourceError('rss', signal.aborted ? 'timed out' : 'every feed failed');

  const cutoff = Date.now() - sinceHours * 3600_000;
  const byUrl = new Map<string, RawSignal>();
  for (const { item, feed } of results.flatMap((r) => r ?? [])) {
    const raw = toRawSignal(item, feed.outlet, cutoff, feed.country);
    if (raw && !byUrl.has(raw.url)) byUrl.set(raw.url, raw);
  }
  const out = [...byUrl.values()];
  const failed = FEEDS.filter((_, i) => results[i] === null).map((f) => f.outlet);
  if (failed.length) throw new SourceError('rss', `${failed.join(', ')} failed`, out);
  return out;
}
