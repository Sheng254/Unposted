import 'server-only';
import { env } from '@/server/env';
import { isPlausibleCompanyName } from '@/lib/signals/extract';
import type { Json } from '@/lib/database.types';
import type { Industry } from '@/lib/taxonomy';
import { decodeXmlEntities, fetchText, mapLimit, SourceError, type FetchOptions, type RawSignal } from '../types';
import { countryCodeFor, US_STATES } from './places';

/**
 * SEC EDGAR Form D (exempt offering notices): a US company just raised private capital.
 * SEC requires a User-Agent with contact details, so this source runs only when SEC_USER_AGENT is set.
 */

const FEED = 'https://www.sec.gov/cgi-bin/browse-edgar?action=getcurrent&type=D&count=100&output=atom';
/** Filings whose primary document is fetched for address / industry / amount (SEC asks for ≤10 req/s). */
const MAX_DETAIL_LOOKUPS = 25;
const DETAIL_CONCURRENCY = 2;

/** Form D industry groups that are investment vehicles or property, not operating employers. */
const NON_OPERATING_INDUSTRIES = new Set(['pooled investment fund', 'investing', 'reits and finance', 'reits & finance', 'residential', 'commercial']);

/** Pooled vehicles file Form D too; they are not employers worth contacting. */
const INVESTMENT_VEHICLE =
  /\b(fund|funds|capital|partners|investors|investments?|holdings|trust|ventures|l\.?p\.?|spv|co-invest|a series of|series \d+|feeder|offshore|reit|real estate|realty|properties|portfolio|opportunit(?:y|ies)|equity|secondaries|master|income|credit|lending|mortgage|apartments|rv group|scsp|asset|assets|acquisition corp)\b/i;

/** Form D `industryGroupType` → taxonomy industry. Groups too broad to place ("Other", "Business Services") map to nothing. */
const SEC_INDUSTRY: Record<string, Industry> = {
  agriculture: 'Agriculture',
  'commercial banking': 'Financial services',
  'investment banking': 'Financial services',
  'other banking and financial services': 'Financial services',
  'other banking & financial services': 'Financial services',
  insurance: 'Insurance',
  'health insurance': 'Insurance',
  'coal mining': 'Climate & Energy',
  'electric utilities': 'Climate & Energy',
  'energy conservation': 'Climate & Energy',
  'environmental services': 'Climate & Energy',
  'oil and gas': 'Climate & Energy',
  'oil & gas': 'Climate & Energy',
  'other energy': 'Climate & Energy',
  biotechnology: 'Biotech',
  'hospitals and physicians': 'Healthcare providers',
  'hospitals & physicians': 'Healthcare providers',
  pharmaceuticals: 'Pharma',
  'other health care': 'Healthcare',
  manufacturing: 'Manufacturing',
  construction: 'Construction & Real estate',
  'other real estate': 'Construction & Real estate',
  retailing: 'Retail & E-commerce',
  restaurants: 'Food & Beverage',
  computers: 'Hardware & Semiconductors',
  telecommunications: 'Telecom',
  'airlines and airports': 'Hospitality & Travel',
  'airlines & airports': 'Hospitality & Travel',
  'lodging and conventions': 'Hospitality & Travel',
  'lodging & conventions': 'Hospitality & Travel',
  'tourism and travel services': 'Hospitality & Travel',
  'tourism & travel services': 'Hospitality & Travel',
  'other travel': 'Hospitality & Travel',
};

export function secIndustry(group: string | undefined): Industry | undefined {
  return group ? SEC_INDUSTRY[group.trim().toLowerCase()] : undefined;
}

interface Entry {
  title: string;
  link: string;
  updated: string;
  form: string;
}

function parseEntries(xml: string): Entry[] {
  const entries = xml.match(/<entry>[\s\S]*?<\/entry>/g) ?? [];
  return entries.map((e) => ({
    title: decodeXmlEntities(e.match(/<title>([\s\S]*?)<\/title>/)?.[1] ?? '').trim(),
    link: e.match(/<link[^>]*href="([^"]+)"/)?.[1] ?? '',
    updated: e.match(/<updated>([\s\S]*?)<\/updated>/)?.[1]?.trim() ?? '',
    form: e.match(/<category[^>]*term="([^"]+)"/)?.[1] ?? '',
  }));
}

function titleCase(s: string): string {
  return s.toLowerCase().replace(/\b([a-z])/g, (c) => c.toUpperCase());
}

/** "D - Hudl Communications, Inc. (0002164732) (Filer)" → { name: "Hudl Communications", cik: "0002164732" }. */
export function parseFilerTitle(title: string): { name: string; cik: string } | null {
  const m = title.match(/^D\s+-\s+(.+?)\s+\((\d{10})\)\s+\(Filer\)$/);
  if (!m) return null;
  const raw = m[1];
  if (INVESTMENT_VEHICLE.test(raw)) return null;
  let name = raw
    .replace(/,?\s+(inc|llc|ltd|l\.l\.c|corp|corporation|co|company|pbc|plc|limited)\.?$/i, '')
    .replace(/[,.]+$/, '')
    .trim();
  if (name === name.toUpperCase()) name = titleCase(name);
  return isPlausibleCompanyName(name) ? { name, cik: m[2] } : null;
}

export interface FormDDetails {
  entityName: string;
  city?: string;
  /** ISO alpha-2: 'US' for US states, otherwise the foreign country when recognised. */
  country?: string;
  stateOrCountry: string;
  /** Raw Form D industry group, e.g. "Other Technology". */
  industryGroup?: string;
  /** Taxonomy industry when the group maps to one. */
  industry?: Industry;
  amountUsd: number | null;
  /** True for pooled funds and real-estate vehicles. */
  nonOperating: boolean;
  revenueRange?: string;
  dateOfFirstSale?: string;
}

function xmlValue(xml: string, name: string): string | undefined {
  const m = xml.match(new RegExp(`<(?:\\w+:)?${name}>([\\s\\S]*?)</(?:\\w+:)?${name}>`));
  const v = m ? decodeXmlEntities(m[1]).trim() : '';
  return v || undefined;
}

function positiveNumber(v: string | undefined): number | null {
  if (!v || !/^\d+(?:\.\d+)?$/.test(v)) return null;
  const n = Number(v);
  return n > 0 ? Math.round(n) : null;
}

/** Parse a Form D `primary_doc.xml`: issuer address, industry group and offering amounts. */
export function parseFormD(xml: string): FormDDetails | null {
  const issuer = xml.match(/<primaryIssuer>([\s\S]*?)<\/primaryIssuer>/)?.[1];
  if (!issuer) return null;
  const address = issuer.match(/<issuerAddress>([\s\S]*?)<\/issuerAddress>/)?.[1] ?? '';
  const rawCity = xmlValue(address, 'city');
  const stateOrCountry = (xmlValue(address, 'stateOrCountry') ?? '').toUpperCase();
  const description = xmlValue(address, 'stateOrCountryDescription') ?? '';
  const country = US_STATES[stateOrCountry] ? 'US' : countryCodeFor(description) ?? undefined;
  const city = rawCity ? (rawCity === rawCity.toUpperCase() ? titleCase(rawCity) : rawCity) : undefined;

  const offering = xml.match(/<offeringData>([\s\S]*?)<\/offeringData>/)?.[1] ?? '';
  const industryRaw = xmlValue(offering.match(/<industryGroup>([\s\S]*?)<\/industryGroup>/)?.[1] ?? '', 'industryGroupType');
  const amounts = offering.match(/<offeringSalesAmounts>([\s\S]*?)<\/offeringSalesAmounts>/)?.[1] ?? '';
  const amountUsd = positiveNumber(xmlValue(amounts, 'totalAmountSold')) ?? positiveNumber(xmlValue(amounts, 'totalOfferingAmount'));
  const nonOperating =
    (industryRaw ? NON_OPERATING_INDUSTRIES.has(industryRaw.toLowerCase()) : false) || /<investmentFundInfo>/.test(offering);
  const firstSale = offering.match(/<dateOfFirstSale>([\s\S]*?)<\/dateOfFirstSale>/)?.[1];

  return {
    entityName: xmlValue(issuer, 'entityName') ?? '',
    ...(city ? { city } : {}),
    ...(country ? { country } : {}),
    stateOrCountry,
    ...(industryRaw ? { industryGroup: industryRaw } : {}),
    ...(secIndustry(industryRaw) ? { industry: secIndustry(industryRaw) } : {}),
    amountUsd,
    nonOperating,
    ...(xmlValue(offering, 'revenueRange') ? { revenueRange: xmlValue(offering, 'revenueRange') } : {}),
    ...(firstSale && xmlValue(firstSale, 'value') ? { dateOfFirstSale: xmlValue(firstSale, 'value') } : {}),
  };
}

/** ".../000216473225000001/0002164732-25-000001-index.htm" → ".../000216473225000001/primary_doc.xml". */
export function primaryDocUrl(indexUrl: string): string | null {
  const m = indexUrl.match(/^(https:\/\/www\.sec\.gov\/Archives\/edgar\/data\/\d+\/\d+)\//);
  return m ? `${m[1]}/primary_doc.xml` : null;
}

export async function fetchSignals({ signal, sinceHours }: FetchOptions): Promise<RawSignal[]> {
  const userAgent = env.secUserAgent();
  if (!userAgent) throw new SourceError('sec', 'SEC_USER_AGENT is not set');

  let xml: string;
  try {
    xml = await fetchText(FEED, signal, { 'User-Agent': userAgent, Accept: 'application/atom+xml' });
  } catch (err) {
    throw new SourceError('sec', err instanceof Error ? err.message : 'feed failed');
  }
  if (!xml.includes('<feed')) throw new SourceError('sec', 'unexpected response from EDGAR');

  const cutoff = Date.now() - sinceHours * 3600_000;
  const candidates: Array<{ entry: Entry; filer: { name: string; cik: string }; published: Date }> = [];
  for (const entry of parseEntries(xml)) {
    if (entry.form !== 'D' || !entry.link) continue; // skip amendments (D/A) and other forms
    const filer = parseFilerTitle(entry.title);
    const published = new Date(entry.updated);
    if (!filer || Number.isNaN(published.getTime()) || published.getTime() < cutoff) continue;
    candidates.push({ entry, filer, published });
  }

  // Primary documents: address, industry and amount for the newest filings.
  let detailFailures = 0;
  const details = await mapLimit(candidates.slice(0, MAX_DETAIL_LOOKUPS), DETAIL_CONCURRENCY, async ({ entry }) => {
    const url = primaryDocUrl(entry.link);
    if (!url) return null;
    try {
      return parseFormD(await fetchText(url, signal, { 'User-Agent': userAgent, Accept: 'application/xml' }));
    } catch (err) {
      detailFailures++;
      throw err;
    }
  });

  const out: RawSignal[] = [];
  candidates.forEach(({ entry, filer, published }, i) => {
    const d = i < details.length ? details[i] : null;
    if (d?.nonOperating) return;
    const metadata: Record<string, Json> = { cik: filer.cik, form: 'D', filing_title: entry.title };
    if (d?.industryGroup) metadata.industry_group = d.industryGroup;
    if (d?.stateOrCountry) metadata.state_or_country = d.stateOrCountry;
    if (d?.revenueRange) metadata.revenue_range = d.revenueRange;
    if (d?.dateOfFirstSale) metadata.date_of_first_sale = d.dateOfFirstSale;
    out.push({
      source: 'sec',
      kind: 'funding',
      companyName: filer.name,
      title: `${filer.name} filed a Form D notice of a private funding round`,
      url: entry.link,
      summary: 'Form D is filed with the SEC within 15 days of the first sale in an exempt securities offering.',
      amountUsd: d?.amountUsd ?? null,
      publishedAt: published.toISOString(),
      metadata,
      ...(d?.city ? { companyCity: d.city } : {}),
      ...(d?.country ? { companyCountry: d.country } : {}),
      ...(d?.city || d?.country ? { locationSource: 'sec' as const } : {}),
      ...(d?.city && d.country ? { companyLocation: d.country === 'US' && d.stateOrCountry ? `${d.city}, ${d.stateOrCountry}` : d.city } : {}),
      ...(d?.industry ? { companyIndustry: d.industry } : {}),
      outlet: 'SEC EDGAR',
      extraction: 'structured',
      sourceReliability: 0.95,
    });
  });
  if (detailFailures > 0) {
    throw new SourceError('sec', `${detailFailures} of ${Math.min(candidates.length, MAX_DETAIL_LOOKUPS)} Form D documents failed`, out);
  }
  return out;
}
