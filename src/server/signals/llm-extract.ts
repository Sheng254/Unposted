import 'server-only';
import { z } from 'zod';
import type { SignalKind, SignalSource } from '@/lib/database.types';
import { isPersonName, parseAmount, parseRoundLabel } from '@/lib/signals/extract';
import { INDUSTRIES, mentionsCountry, normalizeCountry, normalizeIndustry, type Industry } from '@/lib/taxonomy';
import { generateJson, isLlmConfigured } from '@/server/llm/client';
import { findPlaces } from './sources/places';
import { mapLimit } from './types';

/**
 * LLM fallback for headlines the rules could not read confidently.
 * One batched call (fast tier) per ≤25 headlines, strict schema, and post-validation that refuses
 * anything not supported by the text: the company and every person must appear in the headline/summary,
 * the country must be a known ISO code and the industry must be in the taxonomy.
 */

export const LLM_BATCH = 25;
const DEFAULT_MAX_CALLS = 4;
const DEADLINE_MS = 20_000;
/** Bump when the prompt changes, so cached evaluation answers are not reused. */
export const LLM_EXTRACT_VERSION = 2;

const KINDS: readonly SignalKind[] = ['funding', 'launch', 'hiring', 'growth', 'leadership', 'engineering', 'expansion'];

export interface LlmHeadline {
  /** Caller's key, echoed back. */
  id: string;
  title: string;
  summary?: string;
  source: SignalSource;
  outlet?: string;
}

export interface LlmPerson {
  name: string;
  title: string;
}

export interface LlmExtraction {
  id: string;
  /** '' when the headline names no single company. */
  company: string;
  /** False for VC funds, side projects, open-source hobby projects, roundups and public bodies. */
  isOperatingCompany: boolean;
  kind: SignalKind | null;
  amountUsd: number | null;
  round: string;
  hqCity: string;
  /** ISO alpha-2 or ''. */
  hqCountry: string;
  industry: Industry | '';
  people: LlmPerson[];
  confidence: number;
}

/** Injected into ingest so tests never hit the network. */
export type LlmExtractor = (items: LlmHeadline[]) => Promise<LlmExtraction[]>;

const nullableText = z.union([z.string(), z.null()]).optional().transform((v) => (v ?? '').trim());

const itemSchema = z.object({
  id: z.union([z.string(), z.number()]).transform(String),
  company: nullableText,
  is_operating_company: z.union([z.boolean(), z.null()]).optional().transform((v) => v ?? false),
  kind: nullableText,
  amount_usd: z.union([z.number(), z.string(), z.null()]).optional(),
  round: nullableText,
  hq_city: nullableText,
  hq_country: nullableText,
  industry: nullableText,
  people: z
    .array(z.object({ name: nullableText, title: nullableText }))
    .nullable()
    .optional()
    .transform((v) => v ?? []),
  confidence: z.union([z.number(), z.string(), z.null()]).optional(),
});

const responseSchema = z.object({ results: z.array(itemSchema) });

type RawItem = z.infer<typeof itemSchema>;

const SYSTEM =
  'You extract structured facts from news and community headlines about companies. ' +
  'Use only what the text states. Never invent or guess a company, amount, location, industry or person. ' +
  'When something is not stated, return an empty string, null or an empty list. Respond with JSON only.';

function prompt(items: LlmHeadline[]): string {
  const lines = items.map((h) =>
    JSON.stringify({ id: h.id, headline: h.title, ...(h.summary ? { summary: h.summary.slice(0, 400) } : {}), source: h.source, ...(h.outlet ? { outlet: h.outlet } : {}) }),
  );
  return [
    'For each item return one object in {"results":[...]} with these fields:',
    '- id: the item id, unchanged.',
    '- company: the exact name of the one company the headline is about, as written (without descriptors like "AI startup" or "Danish"). Empty if none or several.',
    '- is_operating_company: true only for a real business that employs people. false for venture capital / investment funds and their fundraises, ' +
      "an individual's side project, an open-source hobby project, a roundup or list of several companies, or a government / public-sector body announcing a budget.",
    `- kind: one of ${KINDS.join(', ')}, or null. funding = the company raised, is raising or is in talks to raise money (including "valued at $X in a round"); ` +
      'expansion = a new office, country, market, plant or other site; leadership = it hired or appointed a named senior person; hiring = it says it is hiring or creating jobs; ' +
      'growth = it acquired or is buying another company or team; launch = a product launch; engineering = an open-source or technical release. ' +
      'Use null when the headline reports none of these about the company: earnings, revenue or user milestones, stock moves, share sales, ' +
      'interviews and profiles, reviews, partnerships, lawsuits, outages, layoffs, the company being acquired, or a different organisation with the same name.',
    '- amount_usd: the amount raised in US dollars as a number when stated (convert EUR×1.08, GBP×1.27), else null.',
    '- round: e.g. "Seed", "Series A", or "".',
    '- hq_city and hq_country (ISO 3166-1 alpha-2, e.g. "SG"): the company\'s home base ONLY if the text states it (e.g. "Berlin-based", "Danish", "Singapore\'s"). An office being opened is NOT the home base. Otherwise "".',
    `- industry: one of ${INDUSTRIES.join(', ')} when the text makes it clear, else "".`,
    '- people: [{"name","title"}] only for people explicitly named in the text with their role (e.g. a new CTO, a quoted founder). Otherwise [].',
    '- confidence: 0 to 1, how sure you are about company and kind.',
    '',
    'Items:',
    ...lines,
  ].join('\n');
}

function toNumber(v: number | string | null | undefined): number | null {
  if (v === null || v === undefined || v === '') return null;
  const n = typeof v === 'number' ? v : Number(String(v).replace(/[^0-9.]/g, ''));
  return Number.isFinite(n) && n > 0 ? Math.round(n) : null;
}

function toConfidence(v: number | string | null | undefined): number {
  const n = typeof v === 'number' ? v : typeof v === 'string' ? Number(v) : NaN;
  if (!Number.isFinite(n)) return 0.7;
  return Math.max(0, Math.min(1, n > 1 ? n / 100 : n));
}

const HIRE_VERB = /\b(?:joins|joined|joining|appoints?|appointed|names|named|hires?|hired|taps|tapped|promotes|promoted|welcomes|elevates|adds)\b/i;

/**
 * The model calls a product update or a partnership "expanding", and an interview with an executive
 * "leadership". An expansion has to name a place, and a leadership change needs a hiring verb.
 */
export function supportedKind(kind: SignalKind | null, text: string): SignalKind | null {
  if (kind === 'expansion' && findPlaces(text).length === 0) return null;
  if (kind === 'leadership' && !HIRE_VERB.test(text)) return null;
  return kind;
}

function containsText(haystack: string, needle: string): boolean {
  const norm = (s: string) => s.normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[‘’]/g, "'").replace(/\s+/g, ' ');
  return needle.trim().length >= 2 && norm(haystack).includes(norm(needle.trim()));
}

/** Turns one raw model item into a validated extraction, dropping anything the text does not support. */
export function validateLlmItem(raw: RawItem, source: LlmHeadline): LlmExtraction {
  const text = `${source.title}\n${source.summary ?? ''}`;
  const company = raw.company && containsText(text, raw.company) ? raw.company.replace(/\s+/g, ' ').slice(0, 80) : '';
  const kind = supportedKind(KINDS.includes(raw.kind as SignalKind) ? (raw.kind as SignalKind) : null, text);
  // Amounts must be backed by a number in the text; prefer our own parser when it finds one.
  const parsed = parseAmount(text);
  const amountUsd = kind === 'funding' ? (parsed?.amountUsd ?? (/\d/.test(text) ? toNumber(raw.amount_usd) : null)) : null;
  const round = kind === 'funding' ? (parseRoundLabel(text) ?? parseRoundLabel(raw.round) ?? '') : '';
  const claimedCountry = raw.hq_country ? (normalizeCountry(raw.hq_country.length === 2 ? raw.hq_country.toUpperCase() : raw.hq_country) ?? '') : '';
  // Only a home base the text itself states ("Berlin-based", "Danish", "Singapore's").
  const hqCountry = claimedCountry && mentionsCountry(text, claimedCountry) ? claimedCountry : '';
  const hqCity = hqCountry && raw.hq_city && containsText(text, raw.hq_city) ? raw.hq_city.slice(0, 80) : '';
  const industry = normalizeIndustry(raw.industry) ?? '';
  const people = raw.people
    .filter((p) => p.name && isPersonName(p.name) && containsText(text, p.name))
    .slice(0, 5)
    .map((p) => ({ name: p.name.slice(0, 80), title: p.title.slice(0, 80) }));
  const confidence = toConfidence(raw.confidence);
  return {
    id: source.id,
    company,
    isOperatingCompany: raw.is_operating_company && company !== '',
    kind,
    amountUsd,
    round,
    hqCity,
    hqCountry,
    industry: industry === 'Other' ? '' : industry,
    people,
    confidence: Math.round(confidence * 100) / 100,
  };
}

/**
 * Extract with the configured LLM (fast tier). Batches of ≤25, at most `maxCalls` calls per run, two at a time,
 * all within one `deadlineMs`. A failed batch is skipped (its headlines are simply not returned), never retried with guesses.
 */
export async function extractWithLlm(
  items: LlmHeadline[],
  { maxCalls = DEFAULT_MAX_CALLS, deadlineMs = DEADLINE_MS }: { maxCalls?: number; deadlineMs?: number } = {},
): Promise<LlmExtraction[]> {
  if (!isLlmConfigured() || items.length === 0 || deadlineMs < 3_000) return [];
  const byId = new Map(items.map((h) => [h.id, h]));
  const batches: LlmHeadline[][] = [];
  for (let i = 0; i < items.length && batches.length < maxCalls; i += LLM_BATCH) batches.push(items.slice(i, i + LLM_BATCH));
  const results = await mapLimit(batches, 2, async (batch) => {
    try {
      const res = await generateJson({
        purpose: 'signal-extract',
        userId: null,
        tier: 'fast',
        temperature: 0,
        maxTokens: 4000,
        deadlineMs,
        schema: responseSchema,
        system: SYSTEM,
        prompt: prompt(batch),
      });
      return res.results.flatMap((r) => {
        const source = byId.get(r.id);
        return source ? [validateLlmItem(r, source)] : [];
      });
    } catch (err) {
      console.error('[signals] LLM extraction batch failed:', err instanceof Error ? err.message : err);
      return [];
    }
  });
  return results.flatMap((r) => r ?? []);
}
