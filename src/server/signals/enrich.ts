import 'server-only';
import type { PGlite } from '@electric-sql/pglite';
import { z } from 'zod';
import type { CompanyStage, SizeBand } from '@/lib/database.types';
import { isFetchableHost, parseHomepage, type HomepageFacts } from '@/lib/signals/homepage';
import { locationRankSql } from '@/lib/signals/location';
import { countryName, INDUSTRIES, normalizeCountry, normalizeIndustry } from '@/lib/taxonomy';
import { withAdmin } from '@/server/db/client';
import { generateJson, isLlmConfigured } from '@/server/llm/client';
import { mapLimit } from './types';

/**
 * Company enrichment for companies missing a location, industry or description (≤25 per run):
 *  1. Homepage metadata when the domain is known (title, meta/og description, schema.org address) → source 'website'.
 *  2. One batched LLM call (fast) classifying industry (taxonomy), stage and size when stated, and a location
 *     ONLY when the given text states it → source 'llm' (lowest trust; never replaces a better location).
 */

export const ENRICH_LIMIT = 25;
const FETCH_TIMEOUT_MS = 8_000;
const MAX_REDIRECTS = 4;
const MAX_HTML_BYTES = 600_000;

const STAGES: readonly CompanyStage[] = ['pre-seed', 'seed', 'series-a', 'series-b', 'series-c+', 'public', 'private', 'nonprofit'];
const SIZES: readonly SizeBand[] = ['1-10', '11-50', '51-200', '201-1000', '1000+'];

export interface EnrichTarget {
  id: string;
  name: string;
  domain: string | null;
  description: string;
  industry: string;
  hq_country: string;
  hq_city: string;
  location_source: string;
  stage: string;
  size_band: string;
  headlines: string[];
}

export interface ClassifyInput {
  id: string;
  name: string;
  text: string;
}

export interface ClassifyResult {
  id: string;
  industry: string;
  description: string;
  stage: CompanyStage | '';
  sizeBand: SizeBand | '';
  hqCity: string;
  hqCountry: string;
}

export interface EnrichDeps {
  /** Fetch a homepage's HTML (null when unreachable). Injected in tests. */
  fetchHomepage?: (domain: string) => Promise<string | null>;
  /** Batched classifier. Injected in tests; defaults to the LLM when configured. */
  classify?: (items: ClassifyInput[]) => Promise<ClassifyResult[]>;
  /** Companies per run (default 25). */
  limit?: number;
}

// ---------------------------------------------------------------------------
// Homepage fetch (public pages only, bounded, no internal hosts)
// ---------------------------------------------------------------------------

export async function fetchHomepageHtml(domain: string): Promise<string | null> {
  let url = `https://${domain.replace(/^https?:\/\//, '').replace(/\/.*$/, '')}/`;
  const signal = AbortSignal.timeout(FETCH_TIMEOUT_MS);
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const parsed = new URL(url);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
    if (!isFetchableHost(parsed.hostname)) return null;
    const res = await fetch(url, {
      signal,
      redirect: 'manual',
      headers: { 'User-Agent': 'Mozilla/5.0 (compatible; UnpostedBot/2.0)', Accept: 'text/html,application/xhtml+xml' },
      cache: 'no-store',
    });
    if (res.status >= 300 && res.status < 400) {
      const next = res.headers.get('location');
      if (!next) return null;
      url = new URL(next, url).toString();
      continue;
    }
    if (!res.ok || !(res.headers.get('content-type') ?? '').includes('html')) return null;
    const reader = res.body?.getReader();
    if (!reader) return null;
    const chunks: Uint8Array[] = [];
    let size = 0;
    while (size < MAX_HTML_BYTES) {
      const { done, value } = await reader.read();
      if (done || !value) break;
      chunks.push(value);
      size += value.byteLength;
    }
    await reader.cancel().catch(() => undefined);
    return new TextDecoder('utf-8', { fatal: false }).decode(Buffer.concat(chunks));
  }
  return null;
}

// ---------------------------------------------------------------------------
// LLM classifier
// ---------------------------------------------------------------------------

const text = z.union([z.string(), z.null()]).optional().transform((v) => (v ?? '').trim());
const classifySchema = z.object({
  companies: z.array(
    z.object({
      id: z.union([z.string(), z.number()]).transform(String),
      industry: text,
      description: text,
      stage: text,
      size_band: text,
      hq_city: text,
      hq_country: text,
    }),
  ),
});

function containsText(haystack: string, needle: string): boolean {
  const norm = (s: string) => s.normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase();
  return needle.trim().length >= 2 && norm(haystack).includes(norm(needle.trim()));
}

/** Location from the model is kept only when the text itself names that place. */
function statedLocation(textGiven: string, city: string, country: string): { city: string; country: string } {
  const code = country ? normalizeCountry(country.length === 2 ? country.toUpperCase() : country) : null;
  if (!code) return { city: '', country: '' };
  const cityOk = city && containsText(textGiven, city);
  const name = countryName(code) ?? '';
  const countryStated = cityOk || containsText(textGiven, name) || normalizeCountry(textGiven) === code;
  if (!countryStated) return { city: '', country: '' };
  return { city: cityOk ? city : '', country: code };
}

export async function classifyWithLlm(items: ClassifyInput[]): Promise<ClassifyResult[]> {
  if (!isLlmConfigured() || items.length === 0) return [];
  const res = await generateJson({
    purpose: 'company-enrich',
    userId: null,
    tier: 'fast',
    temperature: 0,
    maxTokens: 3500,
    deadlineMs: 20_000,
    schema: classifySchema,
    system:
      'You classify companies using only the text given (headlines and the company website description). ' +
      'Never invent facts, customers, numbers or locations. Unknown → empty string. Respond with JSON only.',
    prompt: [
      'For each company return {"companies":[{"id","industry","description","stage","size_band","hq_city","hq_country"}]}:',
      `- industry: the single best of: ${INDUSTRIES.join(', ')}. Use "" if the text does not make it clear.`,
      '- description: one plain line (max 20 words) of what the company does, from the text only; "" if unclear.',
      `- stage: one of ${STAGES.join(', ')} ONLY if the text states it (e.g. "raises Series A" → series-a, "listed" → public), else "".`,
      `- size_band: one of ${SIZES.join(', ')} ONLY if the text states headcount, else "".`,
      '- hq_city, hq_country (ISO 3166-1 alpha-2): the company\'s headquarters ONLY if the text states it; an office being opened is not the HQ. Else "".',
      '',
      ...items.map((i) => JSON.stringify({ id: i.id, name: i.name, text: i.text.slice(0, 1200) })),
    ].join('\n'),
  });
  const byId = new Map(items.map((i) => [i.id, i]));
  return res.companies.flatMap((c) => {
    const input = byId.get(c.id);
    if (!input) return [];
    const loc = statedLocation(input.text, c.hq_city, c.hq_country);
    return [
      {
        id: c.id,
        industry: c.industry,
        description: c.description.slice(0, 300),
        stage: STAGES.includes(c.stage as CompanyStage) ? (c.stage as CompanyStage) : '',
        sizeBand: SIZES.includes(c.size_band as SizeBand) ? (c.size_band as SizeBand) : '',
        hqCity: loc.city,
        hqCountry: loc.country,
      },
    ];
  });
}

// ---------------------------------------------------------------------------
// Run
// ---------------------------------------------------------------------------

const SET_LOCATION = `
  update companies set
    hq_city = $2, hq_country = $3, location_source = $4,
    location = case when location = '' then $5 else location end
  where id = $1 and ${locationRankSql('location_source')} < ${locationRankSql('$4::text')}`;

function locationLabel(city: string, country: string): string {
  return [city, countryName(country) ?? country].filter(Boolean).join(', ');
}

/**
 * Enrich up to 25 companies missing location, industry or description. `priorityIds` (e.g. created this run)
 * go first; then other companies with a signal in the last 30 days. Returns how many companies changed.
 */
export async function enrichCompanies(priorityIds: string[], db?: PGlite, deps: EnrichDeps = {}): Promise<{ enriched: number }> {
  const fetchPage = deps.fetchHomepage ?? fetchHomepageHtml;
  const classify = deps.classify ?? classifyWithLlm;

  const targets = await withAdmin(async (sql) => {
    const companies = await sql.many<Omit<EnrichTarget, 'headlines'>>(
      `select id, name, nullif(domain, '') as domain, description, industry, hq_country, hq_city, location_source, stage, size_band
         from companies
        where (hq_country = '' or industry = '' or description = '')
          and (id = any($1::uuid[]) or last_signal_at > now() - interval '30 days')
        order by (id = any($1::uuid[])) desc, updated_at asc, last_signal_at desc nulls last
        limit $2`,
      [priorityIds, deps.limit ?? ENRICH_LIMIT],
    );
    if (companies.length === 0) return [];
    const rows = await sql.many<{ company_id: string; title: string; summary: string }>(
      `select company_id, title, summary from (
         select company_id, title, summary, row_number() over (partition by company_id order by published_at desc) as n
           from signals where company_id = any($1::uuid[])
       ) s where n <= 4`,
      [companies.map((c) => c.id)],
    );
    return companies.map((c) => ({
      ...c,
      headlines: rows.filter((r) => r.company_id === c.id).map((r) => [r.title, r.summary].filter(Boolean).join(' — ')),
    }));
  }, db);
  if (targets.length === 0) return { enriched: 0 };

  const changed = new Set<string>();

  // 1. Homepages.
  const pages = await mapLimit(targets, 5, async (t): Promise<HomepageFacts | null> => {
    if (!t.domain || (t.hq_country && t.description)) return null;
    const html = await fetchPage(t.domain);
    return html ? parseHomepage(html) : null;
  });
  await withAdmin(async (sql) => {
    for (const [i, t] of targets.entries()) {
      const page = pages[i];
      if (!page) continue;
      if (page.country && (await sql.run(SET_LOCATION, [t.id, page.city, page.country, 'website', locationLabel(page.city, page.country)])) > 0) {
        changed.add(t.id);
        t.hq_country = page.country;
      }
      const description = page.description || '';
      if (!t.description && description.length >= 20) {
        await sql.run(`update companies set description = $2 where id = $1 and description = ''`, [t.id, description.slice(0, 300)]);
        t.description = description;
        changed.add(t.id);
      }
    }
  }, db);

  // 2. One batched classification for what is still missing.
  let classifiedOk = false;
  const needLlm = targets.filter((t) => !t.industry || !t.description || !t.hq_country || !t.stage || !t.size_band);
  if (needLlm.length > 0) {
    let results: ClassifyResult[] = [];
    let classified = false;
    try {
      results = await classify(
        needLlm.map((t) => ({
          id: t.id,
          name: t.name,
          text: [...t.headlines, pages[targets.indexOf(t)]?.title ?? '', t.description].filter(Boolean).join('\n'),
        })),
      );
      classified = true;
    } catch (err) {
      console.error('[enrich] classification skipped:', err instanceof Error ? err.message : err);
    }
    classifiedOk = classified;
    const byId = new Map(needLlm.map((t) => [t.id, t]));
    await withAdmin(async (sql) => {
      for (const r of results) {
        const t = byId.get(r.id);
        if (!t) continue;
        const classified = normalizeIndustry(r.industry);
        // "Other" says nothing; leave the industry unknown instead.
        const industry = !t.industry && classified && classified !== 'Other' ? classified : null;
        const description = !t.description && r.description ? r.description : null;
        const stage = !t.stage && r.stage ? r.stage : null;
        const size = !t.size_band && r.sizeBand ? r.sizeBand : null;
        if (industry || description || stage || size) {
          await sql.run(
            `update companies set industry = coalesce($2, industry), description = coalesce($3, description),
                    stage = coalesce($4, stage), size_band = coalesce($5, size_band) where id = $1`,
            [t.id, industry, description, stage, size],
          );
          changed.add(t.id);
        }
        if (!t.hq_country && r.hqCountry) {
          const n = await sql.run(SET_LOCATION, [t.id, r.hqCity, r.hqCountry, 'llm', locationLabel(r.hqCity, r.hqCountry)]);
          if (n > 0) changed.add(t.id);
        }
      }
    }, db);
  }
  // Companies that were looked at go to the back of the queue, so the next run reaches others
  // (unless the classifier failed: then they are retried first).
  if (needLlm.length === 0 || classifiedOk) {
    await withAdmin((sql) => sql.run('update companies set updated_at = now() where id = any($1::uuid[])', [targets.map((t) => t.id)]), db);
  }
  return { enriched: changed.size };
}
