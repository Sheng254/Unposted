import { cityToCountry, normalizeCountry } from '@/lib/taxonomy';

/**
 * Reads public metadata from a company homepage: <title>, meta/og description, og:site_name
 * and schema.org Organization JSON-LD (address, description). Pure; the caller fetches the HTML.
 */

export interface HomepageFacts {
  title: string;
  description: string;
  siteName: string;
  /** From schema.org address when present. */
  city: string;
  /** ISO alpha-2 from schema.org addressCountry (or its city), '' when not stated. */
  country: string;
}

function decode(s: string): string {
  return s
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n: string) => String.fromCharCode(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n: string) => String.fromCharCode(parseInt(n, 16)))
    .replace(/\s+/g, ' ')
    .trim();
}

function meta(html: string, key: string): string {
  const re = new RegExp(
    `<meta\\s+[^>]*(?:name|property)\\s*=\\s*["']${key}["'][^>]*>|<meta\\s+[^>]*content\\s*=\\s*["'][^"']*["'][^>]*(?:name|property)\\s*=\\s*["']${key}["'][^>]*>`,
    'i',
  );
  const tag = html.match(re)?.[0];
  if (!tag) return '';
  const content = tag.match(/content\s*=\s*"([^"]*)"/i)?.[1] ?? tag.match(/content\s*=\s*'([^']*)'/i)?.[1] ?? '';
  return decode(content);
}

type JsonValue = string | number | boolean | null | JsonValue[] | { [k: string]: JsonValue };

function isRecord(v: JsonValue | undefined): v is { [k: string]: JsonValue } {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function asText(v: JsonValue | undefined): string {
  if (typeof v === 'string') return decode(v);
  if (isRecord(v)) return asText(v.name);
  if (Array.isArray(v)) return asText(v[0]);
  return '';
}

const ORG_TYPES = /^(Organization|Corporation|LocalBusiness|Company|NGO|MedicalOrganization|Hospital|EducationalOrganization|FinancialService|Store|Restaurant|ProfessionalService|GovernmentOrganization|OnlineBusiness|NewsMediaOrganization)$/i;

function findOrganizations(node: JsonValue | undefined, out: Array<{ [k: string]: JsonValue }>, depth = 0): void {
  if (depth > 6 || node === undefined || node === null) return;
  if (Array.isArray(node)) {
    for (const n of node) findOrganizations(n, out, depth + 1);
    return;
  }
  if (!isRecord(node)) return;
  const type = node['@type'];
  const types = Array.isArray(type) ? type.map(asText) : [asText(type)];
  if (types.some((t) => ORG_TYPES.test(t))) out.push(node);
  if (node['@graph']) findOrganizations(node['@graph'], out, depth + 1);
}

function addressOf(org: { [k: string]: JsonValue }): { city: string; country: string } {
  const addresses = Array.isArray(org.address) ? org.address : [org.address];
  for (const a of addresses) {
    if (typeof a === 'string') {
      const country = normalizeCountry(a);
      if (country) return { city: '', country };
      continue;
    }
    if (!isRecord(a)) continue;
    const city = asText(a.addressLocality);
    const countryText = asText(a.addressCountry);
    const country = normalizeCountry(countryText) ?? cityToCountry(city) ?? '';
    if (country) return { city, country };
  }
  return { city: '', country: '' };
}

export function parseHomepage(html: string): HomepageFacts {
  const head = html.slice(0, 400_000);
  const title = decode(head.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] ?? '').slice(0, 200);
  let description = (meta(head, 'description') || meta(head, 'og:description') || meta(head, 'twitter:description')).slice(0, 400);
  const siteName = meta(head, 'og:site_name').slice(0, 120);

  let city = '';
  let country = '';
  const scripts = head.match(/<script[^>]*type\s*=\s*["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi) ?? [];
  for (const block of scripts) {
    const body = block.replace(/^<script[^>]*>/i, '').replace(/<\/script>$/i, '').trim();
    let parsed: JsonValue;
    try {
      parsed = JSON.parse(body) as JsonValue;
    } catch {
      continue;
    }
    const orgs: Array<{ [k: string]: JsonValue }> = [];
    findOrganizations(parsed, orgs);
    for (const org of orgs) {
      if (!country) ({ city, country } = addressOf(org));
      if (!description) description = asText(org.description).slice(0, 400);
    }
  }
  return { title, description, siteName, city, country };
}

/** Hosts we never fetch: IP literals, localhost and internal names. */
export function isFetchableHost(host: string): boolean {
  const h = host.toLowerCase().replace(/\.$/, '');
  if (!h.includes('.') || h === 'localhost' || h.endsWith('.localhost')) return false;
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(h) || h.includes(':') || h.startsWith('[')) return false;
  if (/\.(local|internal|lan|home|corp|intranet|test|invalid|example)$/.test(h)) return false;
  return /^[a-z0-9.-]+$/.test(h);
}
