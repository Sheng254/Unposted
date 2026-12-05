import 'server-only';
import type { PGlite } from '@electric-sql/pglite';
import type { Json, SignalKind, SignalSource } from '@/lib/database.types';
import {
  cleanCompanyName,
  extractSignal,
  headlineIndustry,
  headlineLocation,
  isPersonName,
  isPlausibleCompanyName,
  signalStrength,
  slugify,
  stripPublisherSuffix,
} from '@/lib/signals/extract';
import { companyKey } from '@/lib/signals/dedupe';
import { extractionConfidence, sourceReliability } from '@/lib/signals/confidence';
import { locationRankSql, shouldReplaceLocation, type LocationSource } from '@/lib/signals/location';
import { cityToCountry, countryName, mentionsCountry, normalizeCountry, normalizeIndustry } from '@/lib/taxonomy';
import { withAdmin, type Sql } from '@/server/db/client';
import { computeCoverageReport, saveCoverageReport, type CoverageReport } from '@/server/quality/coverage';
import { enrichCompanies, type EnrichDeps } from './enrich';
import { attachEvents } from './events';
import { extractWithLlm, LLM_BATCH, type LlmExtraction, type LlmExtractor, type LlmHeadline } from './llm-extract';
import { mergeDuplicateCompanies } from './merge';
import { enabledSources, type SourceDefinition } from './registry';
import { SourceError, type RawSignal } from './types';

/**
 * Ingest pipeline (proposal §3.2–3.5):
 *
 *   collect → rules extract → LLM fallback → resolve companies → upsert companies (location by trust)
 *   → insert signals (confidence) → events (clustering + corroboration) → people → merge duplicates
 *   → enrich (homepage + LLM, ≤25) → coverage report
 *
 * Every LLM step is optional and failure-tolerant: without a model (or when it fails) the rules result stands.
 */

const SOURCE_TIMEOUT_MS = 15_000;
const REFRESH_COOLDOWN_MS = 15 * 60_000;
const CHUNK = 100;
const MAX_TAGS = 20;
/** Rules results below this are re-read by the LLM. */
export const REVIEW_BELOW = 0.7;
/** At most this many headlines go to the LLM per run (4 batches of 25). */
const LLM_MAX_HEADLINES = 4 * LLM_BATCH;
/** Default wall-clock budget for the whole run (the cron route allows 60 s including job boards). */
const DEFAULT_TIME_BUDGET_MS = 45_000;
/** Enrichment is skipped when less than this is left of the budget. */
const ENRICH_MIN_MS = 12_000;

export interface IngestRunSummary {
  source: SignalSource;
  found: number;
  inserted: number;
  status: 'ok' | 'error';
  error?: string;
}

/** Injectable steps, so tests run without network or a model. `null` turns a step off. */
export interface IngestDeps {
  /** Source definitions to fetch instead of the registry's enabled sources. */
  sources?: SourceDefinition[];
  /** LLM extraction fallback; defaults to the configured fast model. */
  extract?: LlmExtractor | null;
  /** Company enrichment dependencies (homepage fetch, classifier); `null` skips enrichment. */
  enrich?: EnrichDeps | null;
  /** Compute and store the coverage report at the end (default true). */
  coverage?: boolean;
  /** Overall wall-clock budget in ms (default 45 s). */
  timeBudgetMs?: number;
}

export interface IngestResult {
  runs: IngestRunSummary[];
  /** Headlines sent to the LLM, how many it corrected, and how many it rejected as not an operating company. */
  llm: { reviewed: number; corrected: number; rejected: number };
  events: { created: number; attached: number };
  enriched: number;
  coverage: CoverageReport | null;
}

// ---------------------------------------------------------------------------
// Throttle
// ---------------------------------------------------------------------------

/** Minutes until another manual refresh is allowed (0 = allowed now). */
export async function minutesUntilRefresh(db?: PGlite): Promise<number> {
  const since = new Date(Date.now() - REFRESH_COOLDOWN_MS).toISOString();
  const row = await withAdmin(
    (sql) =>
      sql.one<{ started_at: string }>(
        'select started_at from ingest_runs where started_at >= $1 order by started_at desc limit 1',
        [since],
      ),
    db,
  );
  if (!row) return 0;
  return Math.max(1, Math.ceil((new Date(row.started_at).getTime() + REFRESH_COOLDOWN_MS - Date.now()) / 60_000));
}

/** False if any ingest run started in the last 15 minutes. */
export async function canRefresh(db?: PGlite): Promise<boolean> {
  return (await minutesUntilRefresh(db)) === 0;
}

// ---------------------------------------------------------------------------
// Extraction: rules pass + LLM fallback
// ---------------------------------------------------------------------------

/**
 * Rules pass over what the sources returned: fills extraction confidence, the place a headline names
 * before the company ("Danish Legora"), the person named in a leadership headline, and the event place.
 * Never invents anything: fields stay empty when the headline does not state them.
 */
export function applyRules(raw: RawSignal): RawSignal {
  if (raw.extraction === 'structured') return raw;
  const headline = stripPublisherSuffix(raw.title);
  const parsed = extractSignal(headline);
  let out: RawSignal = { ...raw, metadata: { ...raw.metadata } };
  if (!raw.companyName && parsed) {
    // The source forwarded a headline it could not read; our rules can.
    out = {
      ...out,
      companyName: parsed.companyName,
      kind: parsed.kind,
      amountUsd: raw.amountUsd ?? parsed.amountUsd,
      ...(parsed.roundLabel && !raw.round ? { round: parsed.roundLabel } : {}),
      extractionConfidence: parsed.confidence,
    };
  }
  const sameCompany = parsed !== null && out.companyName !== '' && slugify(parsed.companyName) === slugify(out.companyName);

  if (out.extractionConfidence === undefined) {
    // Our rules read a different company or none (the source used its own parser): worth a second look.
    out.extractionConfidence = sameCompany ? parsed.confidence : out.companyName ? 0.65 : 0;
  }
  if (sameCompany && parsed.person && !out.people?.length) {
    out.people = [{ name: parsed.person, title: parsed.role ?? '' }];
  }
  const place = sameCompany ? parsed.location : undefined;
  if (place && (out.kind === 'expansion' || out.kind === 'hiring') && out.metadata.place === undefined) out.metadata.place = place;
  if (sameCompany && parsed.jobs && out.metadata.jobs === undefined) out.metadata.jobs = parsed.jobs;

  // A country that only says which regional news feed found the story is not where the company is.
  const feedCountry = typeof raw.metadata.feed_country === 'string' ? raw.metadata.feed_country : '';
  if (out.companyCountry && feedCountry === out.companyCountry && !out.companyCity && !mentionsCountry(headline, feedCountry)) {
    delete out.companyCountry;
    delete out.locationSource;
  }
  if (!out.companyIndustry && out.companyName) {
    const industry = headlineIndustry(headline, out.companyName);
    if (industry) out.companyIndustry = industry;
  }

  if (!out.companyCountry && out.companyName) {
    if (out.kind === 'expansion' || out.kind === 'hiring') {
      // Where the hiring happens, not the head office.
      const country = place ? (normalizeCountry(place) ?? cityToCountry(place)) : null;
      if (country) {
        out.companyCountry = country;
        if (!out.companyCity && country !== normalizeCountry(place)) out.companyCity = place;
      }
    } else {
      const framed = headlineLocation(headline, out.companyName);
      if (framed) {
        out.companyCountry = framed.country;
        if (framed.city) out.companyCity = framed.city;
        out.locationSource = 'article';
      }
    }
  }
  return out;
}

function needsReview(raw: RawSignal): boolean {
  if (raw.extraction === 'structured' || raw.extraction === 'llm') return false;
  if (!raw.companyName) return true;
  if ((raw.extractionConfidence ?? 0) < REVIEW_BELOW) return true;
  // Leadership headlines without a named person: the LLM can name them when the text does.
  return raw.kind === 'leadership' && !raw.people?.length;
}

const DESCRIPTION_TAIL = /\b(?:start-?ups?|company|companies|platform|firm|business|maker|provider|developer|researcher|unicorn)$/i;

/** Merge one validated LLM reading into a raw signal, or null when the LLM says it is not an operating company. */
export function applyLlm(raw: RawSignal, llm: LlmExtraction): RawSignal | null {
  if (!llm.isOperatingCompany || !llm.company) return null;
  // A headline the rules couldn't read, and the model says it reports nothing: drop it.
  if (!raw.companyName && !llm.kind) return null;
  // The model often answers with a description when a headline names no company ("A San Francisco startup",
  // "AI Startup", "company") or with a person. Such a reading never creates a company: the rules reading
  // stands if there is one, otherwise the headline is dropped.
  const company = cleanCompanyName(llm.company);
  const named =
    isPlausibleCompanyName(company, { allowLowercase: true }) &&
    !DESCRIPTION_TAIL.test(company) &&
    !llm.people.some((p) => slugify(p.name) === slugify(company));
  if (!named || !slugify(company)) return raw.companyName ? raw : null;
  const changed = slugify(company) !== slugify(raw.companyName);
  const kind: SignalKind = raw.companyName && !changed ? raw.kind : (llm.kind ?? raw.kind);
  const out: RawSignal = {
    ...raw,
    companyName: changed ? company : raw.companyName,
    kind,
    amountUsd: raw.amountUsd ?? llm.amountUsd,
    metadata: { ...raw.metadata, ...(llm.round && raw.metadata.round === undefined ? { round: llm.round } : {}) },
    extraction: changed || !raw.companyName ? 'llm' : raw.extraction,
    // The model confirmed the rules' reading, or replaced it: its confidence (capped below structured data).
    extractionConfidence: Math.min(0.9, Math.max(changed ? 0 : (raw.extractionConfidence ?? 0), llm.confidence)),
  };
  if (changed) {
    // Facts the source attached to the old (wrong) name do not carry over.
    delete out.companyDomain;
    delete out.companyWebsite;
    if (out.locationSource === 'article' && kind !== 'expansion' && kind !== 'hiring') {
      // Re-read the headline's framing ("Singapore-based …") for the corrected name.
      const framed = headlineLocation(stripPublisherSuffix(raw.title), company);
      delete out.companyCountry;
      delete out.companyCity;
      delete out.locationSource;
      if (framed) {
        out.companyCountry = framed.country;
        if (framed.city) out.companyCity = framed.city;
        out.locationSource = 'article';
      }
    }
  }
  if (!out.round && llm.round) out.round = llm.round;
  if (!out.companyCountry && llm.hqCountry && kind !== 'expansion' && kind !== 'hiring') {
    out.companyCountry = llm.hqCountry;
    if (llm.hqCity) out.companyCity = llm.hqCity;
    out.locationSource = 'llm';
  }
  if (!out.companyIndustry && llm.industry) out.companyIndustry = llm.industry;
  if (!out.people?.length && llm.people.length > 0) out.people = llm.people;
  return out;
}

/**
 * Rules pass on every raw signal, then one batched LLM pass over the doubtful ones (no company, low
 * confidence, leadership without a person). Non-operating entities the LLM identifies are dropped.
 * Headlines without a company that the LLM cannot resolve are dropped; everything else keeps its rules reading.
 */
export async function refineSignals(
  raws: RawSignal[],
  extract: LlmExtractor | null,
): Promise<{ signals: RawSignal[]; reviewed: number; corrected: number; rejected: number }> {
  const ruled = raws.map(applyRules);
  const review = ruled
    .map((r, i) => ({ r, i }))
    .filter(({ r }) => needsReview(r))
    .sort((a, b) => Number(Boolean(a.r.companyName)) - Number(Boolean(b.r.companyName)) || (a.r.extractionConfidence ?? 0) - (b.r.extractionConfidence ?? 0))
    .slice(0, LLM_MAX_HEADLINES);

  let readings: LlmExtraction[] = [];
  if (extract && review.length > 0) {
    const items: LlmHeadline[] = review.map(({ r, i }) => ({
      id: String(i),
      title: stripPublisherSuffix(r.title),
      ...(r.summary ? { summary: r.summary } : {}),
      source: r.source,
      ...(r.outlet ? { outlet: r.outlet } : {}),
    }));
    try {
      readings = await extract(items);
    } catch (err) {
      console.error('[ingest] LLM extraction skipped:', err instanceof Error ? err.message : err);
    }
  }
  const byIndex = new Map(readings.map((r) => [Number(r.id), r]));

  let corrected = 0;
  let rejected = 0;
  const signals: RawSignal[] = [];
  ruled.forEach((r, i) => {
    const reading = byIndex.get(i);
    if (!reading) {
      if (r.companyName) signals.push(r);
      return;
    }
    const next = applyLlm(r, reading);
    if (!next) {
      rejected++;
      return;
    }
    if (next.companyName !== r.companyName || next.kind !== r.kind) corrected++;
    signals.push(next);
  });
  return { signals, reviewed: readings.length, corrected, rejected };
}

// ---------------------------------------------------------------------------
// Persistence
// ---------------------------------------------------------------------------

function chunks<T>(items: T[], size = CHUNK): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

function maxIso(a: string | null, b: string): string {
  return !a || new Date(b) > new Date(a) ? b : a;
}

/** Merge everything we learned about one company across its raw signals. */
interface CompanyFacts {
  slug: string;
  name: string;
  website: string | null;
  domain: string | null;
  location: string;
  description: string;
  industry: string;
  hq_city: string;
  hq_country: string;
  location_source: LocationSource;
  tags: string[];
  last_signal_at: string;
}

/** The company's own location from a raw signal: never the place of a new office or of a hiring plan. */
function headOffice(r: RawSignal): { city: string; country: string; source: LocationSource } | null {
  if (r.kind === 'expansion' || (r.kind === 'hiring' && r.metadata.place !== undefined)) return null;
  const country = r.companyCountry ? (normalizeCountry(r.companyCountry) ?? '') : '';
  if (!country) return null;
  return { city: (r.companyCity ?? '').slice(0, 80), country, source: r.locationSource ?? 'article' };
}

function locationLabel(city: string, country: string): string {
  return [city, countryName(country) ?? country].filter(Boolean).join(', ');
}

function collectFacts(raws: RawSignal[], slugFor: SlugFor): Map<string, CompanyFacts> {
  const bySlug = new Map<string, CompanyFacts>();
  for (const r of raws) {
    const slug = slugFor(r);
    if (!slug) continue;
    const f: CompanyFacts = bySlug.get(slug) ?? {
      slug, name: r.companyName, website: null, domain: null, location: '', description: '', industry: '',
      hq_city: '', hq_country: '', location_source: '', tags: [], last_signal_at: r.publishedAt,
    };
    f.website ||= r.companyWebsite ?? null;
    f.domain ||= r.companyDomain ?? null;
    f.description ||= r.companyDescription ?? '';
    const industry = normalizeIndustry(r.companyIndustry);
    if (!f.industry && industry && industry !== 'Other') f.industry = industry;
    const office = headOffice(r);
    if (office && shouldReplaceLocation(f.location_source, office.source)) {
      f.hq_city = office.city;
      f.hq_country = office.country;
      f.location_source = office.source;
    }
    f.location ||= r.companyLocation ?? '';
    f.tags = [...new Set([...f.tags, ...(r.tags ?? [])])].slice(0, MAX_TAGS);
    f.last_signal_at = maxIso(f.last_signal_at, r.publishedAt);
    bySlug.set(slug, f);
  }
  for (const f of bySlug.values()) if (!f.location && f.hq_country) f.location = locationLabel(f.hq_city, f.hq_country);
  return bySlug;
}

const BETTER_LOCATION = `${locationRankSql('excluded.location_source')} > ${locationRankSql('c.location_source')}`;

/**
 * Merge rules for an existing company: only fill gaps, never overwrite good data with an empty value,
 * replace the head-office location only with a more trusted source (ats > sec > article > website > llm),
 * append unseen tags while under the cap, and only ever move last_signal_at forward. The name is kept.
 */
const MERGED = {
  website: `coalesce(nullif(c.website, ''), nullif(excluded.website, ''), c.website)`,
  domain: `coalesce(nullif(c.domain, ''), nullif(excluded.domain, ''), c.domain)`,
  location: `coalesce(nullif(c.location, ''), nullif(excluded.location, ''), c.location)`,
  description: `coalesce(nullif(c.description, ''), nullif(excluded.description, ''), c.description)`,
  industry: `coalesce(nullif(c.industry, ''), nullif(excluded.industry, ''), c.industry)`,
  hq_city: `case when ${BETTER_LOCATION} then excluded.hq_city else c.hq_city end`,
  hq_country: `case when ${BETTER_LOCATION} then excluded.hq_country else c.hq_country end`,
  location_source: `case when ${BETTER_LOCATION} then excluded.location_source else c.location_source end`,
  tags: `case when cardinality(c.tags) < ${MAX_TAGS}
      then (c.tags || array(select t from unnest(excluded.tags) with ordinality as u(t, n) where not (t = any(c.tags)) order by n))[1:${MAX_TAGS}]
      else c.tags end`,
  last_signal_at: `greatest(c.last_signal_at, excluded.last_signal_at)`,
} as const;
const MERGED_COLUMNS = Object.keys(MERGED) as (keyof typeof MERGED)[];

const UPSERT_COMPANIES = `
  insert into companies as c (slug, name, website, domain, location, description, industry, hq_city, hq_country, location_source, tags, last_signal_at)
  select slug, name, website, domain, location, description, industry, hq_city, hq_country, location_source, tags, last_signal_at
  from jsonb_to_recordset($1::jsonb) as x(
    slug text, name text, website text, domain text, location text, description text, industry text,
    hq_city text, hq_country text, location_source text, tags text[], last_signal_at timestamptz
  )
  on conflict (slug) do update set
    ${MERGED_COLUMNS.map((col) => `${col} = ${MERGED[col]}`).join(',\n    ')}
  where (${MERGED_COLUMNS.map((col) => `c.${col}`).join(', ')})
    is distinct from (${MERGED_COLUMNS.map((col) => MERGED[col]).join(', ')})
  returning id, (xmax = 0) as created`;

async function upsertCompanies(sql: Sql, facts: Map<string, CompanyFacts>): Promise<{ idBySlug: Map<string, string>; createdIds: string[] }> {
  const createdIds: string[] = [];
  for (const batch of chunks([...facts.values()])) {
    const rows = await sql.many<{ id: string; created: boolean }>(UPSERT_COMPANIES, [JSON.stringify(batch)]);
    createdIds.push(...rows.filter((r) => r.created).map((r) => r.id));
  }
  const idBySlug = new Map<string, string>();
  for (const batch of chunks([...facts.keys()])) {
    const rows = await sql.many<{ id: string; slug: string }>('select id, slug from companies where slug = any($1::text[])', [batch]);
    for (const r of rows) idBySlug.set(r.slug, r.id);
  }
  return { idBySlug, createdIds };
}

interface SignalInsert {
  company_id: string;
  source: SignalSource;
  kind: SignalKind;
  title: string;
  url: string;
  summary: string;
  amount_usd: number | null;
  strength: number;
  published_at: string;
  metadata: Record<string, Json>;
  confidence: number;
  extraction: 'rules' | 'llm' | 'structured';
  country: string;
  outlet: string;
}

const INSERT_SIGNALS = `
  insert into signals (company_id, source, kind, title, url, summary, amount_usd, strength, published_at, metadata,
                       confidence, extraction, country, outlet)
  select company_id, source, kind, title, url, summary, amount_usd, strength, published_at, metadata,
         confidence, extraction, country, outlet
  from jsonb_to_recordset($1::jsonb) as x(
    company_id uuid, source text, kind text, title text, url text, summary text,
    amount_usd bigint, strength smallint, published_at timestamptz, metadata jsonb,
    confidence real, extraction text, country text, outlet text
  )
  on conflict (url) do nothing
  returning id, url, source`;

function round2(n: number): number {
  return Math.round(Math.max(0, Math.min(1, n)) * 100) / 100;
}

/** reliability × extraction for one raw signal (corroboration is applied per event). */
export function baseConfidence(r: RawSignal): number {
  const extraction = r.extraction ?? 'rules';
  return round2(sourceReliability(r.source, r.outlet, r.sourceReliability) * extractionConfidence(extraction, r.extractionConfidence));
}

function toInsert(r: RawSignal, companyId: string, now: number): SignalInsert {
  const base = baseConfidence(r);
  const country = r.companyCountry ? (normalizeCountry(r.companyCountry) ?? '') : '';
  const metadata: Record<string, Json> = { ...r.metadata, base_confidence: base };
  if (r.round && metadata.round === undefined) metadata.round = r.round;
  if (r.kind === 'expansion' && metadata.place === undefined && (r.companyCity || country)) {
    metadata.place = r.companyCity || countryName(country) || country;
  }
  return {
    company_id: companyId,
    source: r.source,
    kind: r.kind,
    title: r.title.slice(0, 500),
    url: r.url,
    summary: r.summary.slice(0, 1000),
    amount_usd: r.amountUsd,
    strength: signalStrength({
      kind: r.kind,
      amountUsd: r.amountUsd,
      ageHours: (now - new Date(r.publishedAt).getTime()) / 3600_000,
      sourceScore: r.sourceScore,
    }),
    published_at: r.publishedAt,
    metadata,
    // Until events are attached: one report, no corroboration.
    confidence: round2(base * 0.8),
    extraction: r.extraction ?? 'rules',
    country,
    outlet: (r.outlet ?? '').slice(0, 120),
  };
}

async function insertSignals(
  sql: Sql,
  raws: RawSignal[],
  idBySlug: Map<string, string>,
  slugFor: SlugFor,
): Promise<Array<{ id: string; url: string; source: SignalSource }>> {
  const now = Date.now();
  const byUrl = new Map<string, SignalInsert>();
  for (const r of raws) {
    const companyId = idBySlug.get(slugFor(r));
    if (!companyId || byUrl.has(r.url)) continue;
    byUrl.set(r.url, toInsert(r, companyId, now));
  }
  const inserted: Array<{ id: string; url: string; source: SignalSource }> = [];
  for (const batch of chunks([...byUrl.values()])) {
    inserted.push(...(await sql.many<{ id: string; url: string; source: SignalSource }>(INSERT_SIGNALS, [JSON.stringify(batch)])));
  }
  return inserted;
}

/** People named in newly stored signals (name + title only). An existing person keeps a known title. */
async function upsertPeople(
  sql: Sql,
  raws: RawSignal[],
  inserted: Array<{ id: string; url: string }>,
  idBySlug: Map<string, string>,
  slugFor: SlugFor,
): Promise<number> {
  const signalByUrl = new Map(inserted.map((s) => [s.url, s.id]));
  const rows = new Map<string, { company_id: string; name: string; title: string; signal_id: string }>();
  for (const r of raws) {
    const signalId = signalByUrl.get(r.url);
    const companyId = idBySlug.get(slugFor(r));
    if (!signalId || !companyId || !r.people?.length) continue;
    for (const p of r.people) {
      const name = p.name.replace(/\s+/g, ' ').trim().slice(0, 80);
      if (!isPersonName(name)) continue;
      const key = `${companyId}|${name.toLowerCase()}`;
      if (!rows.has(key)) rows.set(key, { company_id: companyId, name, title: p.title.trim().slice(0, 80), signal_id: signalId });
    }
  }
  if (rows.size === 0) return 0;
  return sql.run(
    `insert into company_people (company_id, name, title, signal_id)
     select company_id, name, title, signal_id
       from jsonb_to_recordset($1::jsonb) as x(company_id uuid, name text, title text, signal_id uuid)
     on conflict (company_id, name) do update
       set title = case when company_people.title = '' then excluded.title else company_people.title end,
           signal_id = coalesce(company_people.signal_id, excluded.signal_id)`,
    [JSON.stringify([...rows.values()])],
  );
}

export interface PersistResult {
  inserted: number;
  createdIds: string[];
  /** New signals per source (for ingest_runs). */
  insertedBySource: Partial<Record<SignalSource, number>>;
  events: { created: number; attached: number };
  people: number;
}

/**
 * Upsert the companies behind `raws`, insert their signals (duplicate URLs are ignored), attach them
 * to events and record named people, in one transaction. Raws are stored as given: run `refineSignals`
 * first for the rules/LLM pass.
 */
export async function persistSignals(raws: RawSignal[], db?: PGlite): Promise<PersistResult> {
  const empty: PersistResult = { inserted: 0, createdIds: [], insertedBySource: {}, events: { created: 0, attached: 0 }, people: 0 };
  const usable = raws.filter((r) => r.companyName && slugify(r.companyName));
  if (usable.length === 0) return empty;
  return withAdmin(async (sql) => {
    const slugFor = await slugResolver(sql, usable);
    const { idBySlug, createdIds } = await upsertCompanies(sql, collectFacts(usable, slugFor));
    const inserted = await insertSignals(sql, usable, idBySlug, slugFor);
    const insertedBySource: PersistResult['insertedBySource'] = {};
    for (const s of inserted) insertedBySource[s.source] = (insertedBySource[s.source] ?? 0) + 1;
    const events = inserted.length > 0 ? await attachEvents(sql, inserted.map((s) => s.id)) : { created: 0, attached: 0 };
    const people = await upsertPeople(sql, usable, inserted, idBySlug, slugFor);
    return { inserted: inserted.length, createdIds, insertedBySource, events, people };
  }, db);
}

/**
 * Maps a headline's company name to the slug it should be stored under. A descriptive
 * variant ("Askel Healthcare") joins an existing bare company ("Askel") instead of creating
 * a duplicate. Anything this misses (e.g. the descriptive name arrived first) is folded
 * together by mergeDuplicateCompanies after the run.
 */
type SlugFor = (raw: RawSignal) => string;

async function slugResolver(sql: Sql, raws: RawSignal[]): Promise<SlugFor> {
  const norm = (d: string | null | undefined) => d?.toLowerCase().trim() || null;
  const exact = new Set(raws.map((r) => slugify(r.companyName)).filter(Boolean));
  const keys = new Set(raws.map((r) => companyKey(r.companyName)).filter(Boolean));
  // Known domain for each candidate slug: from the database, then from this batch.
  const domainBySlug = new Map<string, string | null>();
  const rows = await sql.many<{ slug: string; domain: string | null }>(
    'select slug, domain from companies where slug = any($1::text[])',
    [[...new Set([...exact, ...keys])]],
  );
  for (const r of rows) domainBySlug.set(r.slug, norm(r.domain));
  for (const r of raws) {
    const slug = slugify(r.companyName);
    if (!domainBySlug.has(slug) || (!domainBySlug.get(slug) && r.companyDomain)) domainBySlug.set(slug, norm(r.companyDomain));
  }
  const existing = new Set(rows.map((r) => r.slug));

  return (raw: RawSignal) => {
    const slug = slugify(raw.companyName);
    if (existing.has(slug)) return slug;
    const key = companyKey(raw.companyName);
    if (key === slug || !(existing.has(key) || exact.has(key))) return slug;
    const target = domainBySlug.get(key) ?? null;
    const own = norm(raw.companyDomain);
    return !target || !own || target === own ? key : slug;
  };
}

// ---------------------------------------------------------------------------
// Run
// ---------------------------------------------------------------------------

async function startRun(source: SignalSource, triggeredBy: string | null, db?: PGlite): Promise<string | null> {
  try {
    const row = await withAdmin(
      (sql) =>
        sql.one<{ id: string }>(
          `insert into ingest_runs (source, triggered_by, status) values ($1, $2, 'running') returning id`,
          [source, triggeredBy],
        ),
      db,
    );
    return row?.id ?? null;
  } catch (err) {
    console.error(`[ingest] could not record start of ${source}`, err instanceof Error ? err.message : err);
    return null;
  }
}

async function finishRun(runId: string | null, summary: IngestRunSummary, db?: PGlite): Promise<void> {
  if (!runId) return;
  try {
    await withAdmin(
      (sql) =>
        sql.run(
          `update ingest_runs set status = $2, found = $3, inserted = $4, error = $5, finished_at = now() where id = $1`,
          [runId, summary.status, summary.found, summary.inserted, summary.error?.slice(0, 500) ?? null],
        ),
      db,
    );
  } catch (err) {
    console.error(`[ingest] could not record end of ${summary.source}`, err instanceof Error ? err.message : err);
  }
}

interface Collected {
  source: SignalSource;
  runId: string | null;
  raws: RawSignal[];
  error?: string;
}

async function collect(source: SourceDefinition, triggeredBy: string | null, db?: PGlite): Promise<Collected> {
  const runId = await startRun(source.id, triggeredBy, db);
  try {
    const raws = await source.fetch({ signal: AbortSignal.timeout(SOURCE_TIMEOUT_MS), sinceHours: source.sinceHours });
    return { source: source.id, runId, raws };
  } catch (err) {
    const message = err instanceof Error ? (err.name === 'TimeoutError' ? `${source.id}: timed out` : err.message) : String(err);
    console.error(`[ingest] ${source.id} failed:`, message);
    // Keep whatever real data the source did gather before failing.
    return { source: source.id, runId, raws: err instanceof SourceError ? err.partial : [], error: message };
  }
}

/**
 * Fetch every enabled source in parallel, run the extraction pipeline, store companies, signals, events
 * and people, merge duplicates, enrich new companies, log each source in ingest_runs and store a coverage
 * report. Callers must already be authorised (cron secret or a signed-in, writable user).
 */
export async function runIngest(
  {
    triggeredBy,
    sources,
  }: {
    triggeredBy: string | null;
    sources?: SignalSource[];
  },
  db?: PGlite,
  deps: IngestDeps = {},
): Promise<IngestResult> {
  const started = Date.now();
  const budget = deps.timeBudgetMs ?? DEFAULT_TIME_BUDGET_MS;
  const remaining = () => budget - (Date.now() - started);

  const selected = deps.sources ?? enabledSources(sources);
  const collected = await Promise.all(selected.map((s) => collect(s, triggeredBy, db)));
  const all = collected.flatMap((c) => c.raws);

  // Extraction: rules for everything, the LLM for the doubtful remainder.
  const extractor: LlmExtractor | null =
    deps.extract === undefined ? (items) => extractWithLlm(items, { deadlineMs: Math.min(20_000, remaining() - ENRICH_MIN_MS) }) : deps.extract;
  const refined = await refineSignals(all, extractor);

  // Store.
  let persisted: PersistResult | null = null;
  let persistError: string | undefined;
  try {
    persisted = await persistSignals(refined.signals, db);
  } catch (err) {
    persistError = err instanceof Error ? err.message : String(err);
    console.error('[ingest] saving signals failed:', persistError);
  }

  const runs: IngestRunSummary[] = [];
  for (const c of collected) {
    const error = c.error ?? (persistError ? `save failed: ${persistError}` : undefined);
    const summary: IngestRunSummary = {
      source: c.source,
      found: c.raws.length,
      inserted: persisted?.insertedBySource[c.source] ?? 0,
      status: error ? 'error' : 'ok',
      ...(error ? { error } : {}),
    };
    await finishRun(c.runId, summary, db);
    runs.push(summary);
  }

  // Resolve: fold duplicate companies (and their events) created by differently worded headlines.
  const createdIds = persisted?.createdIds ?? [];
  let survivors = createdIds;
  try {
    const merged = await mergeDuplicateCompanies(db);
    if (merged.removed > 0 && createdIds.length > 0) {
      const ids = await withAdmin((sql) => sql.many<{ id: string }>('select id from companies where id = any($1::uuid[])', [createdIds]), db);
      survivors = ids.map((r) => r.id);
    }
  } catch (err) {
    console.error('[ingest] duplicate merge failed:', err instanceof Error ? err.message : err);
  }

  // Enrich: homepage metadata + LLM classification, ≤25 companies, only while time remains.
  let enriched = 0;
  if (deps.enrich !== null && remaining() >= ENRICH_MIN_MS) {
    try {
      enriched = (await enrichCompanies(survivors, db, deps.enrich ?? {})).enriched;
    } catch (err) {
      console.error('[ingest] company enrichment skipped:', err instanceof Error ? err.message : err);
    }
  }

  // Coverage report.
  let coverage: CoverageReport | null = null;
  if (deps.coverage !== false) {
    try {
      coverage = await computeCoverageReport(db);
      await saveCoverageReport(coverage, db);
    } catch (err) {
      console.error('[ingest] coverage report failed:', err instanceof Error ? err.message : err);
    }
  }

  return {
    runs,
    llm: { reviewed: refined.reviewed, corrected: refined.corrected, rejected: refined.rejected },
    events: persisted?.events ?? { created: 0, attached: 0 },
    enriched,
    coverage,
  };
}
