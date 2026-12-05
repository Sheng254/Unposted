import type { CompanyRow, EventRow, Json, MatchReason, ProfileRow, SignalKind, SignalRow } from '@/lib/database.types';
import { formatUsd, signalStrength, slugify } from '@/lib/signals/extract';
import {
  ROLE_FAMILIES,
  ROLE_FAMILY_IDS,
  countryName,
  industrySynonyms,
  normalizeCountry,
  normalizeIndustry,
  roleFamiliesIn,
  type Industry,
  type RoleFamilyId,
} from '@/lib/taxonomy';
import { priorFor, type EventPriors } from './priors';

export { INDUSTRIES } from '@/lib/taxonomy';

/**
 * Transparent, deterministic company ↔ profile matching.
 *
 * 1. Hard filters (return null): excluded companies and industries, company stage / size outside the
 *    user's chosen sets (only when the company's value is known), and incompatible location
 *    (only when the company's location is known — unknown locations are kept, flagged and ranked lower).
 * 2. Soft score, each component with a fixed maximum and a short human-readable reason:
 *
 *    industry 20 · role 15 · skills 15 · location 10 · freshness 10 · hiring likelihood 20
 *    · corroboration 5 · signal strength 3 · stage/size 2  = 100
 *
 * Hiring likelihood = event prior × recency × (1 + job velocity) × event confidence.
 */

export const WEIGHTS = {
  industry: 20,
  role: 15,
  skills: 15,
  location: 10,
  timing: 10,
  hiring: 20,
  corroboration: 5,
  signal: 3,
  stage: 2,
} as const;

/** Open roles on the company's job board (Greenhouse / Lever / Ashby). */
export interface JobsSummary {
  open: number;
  /** Roles first seen in the last 14 days. */
  new14d: number;
  departments: string[];
  locations: string[];
  remote: boolean;
  /** A bounded sample of open roles, newest first. */
  roles: Array<{ title: string; department: string; isNew: boolean }>;
}

export type ScoreProfile = Pick<
  ProfileRow,
  | 'skills'
  | 'target_roles'
  | 'target_industries'
  | 'target_locations'
  | 'remote_ok'
  | 'excluded_companies'
  | 'headline'
  | 'years_experience'
  | 'role_families'
  | 'excluded_industries'
  | 'willing_to_relocate'
  | 'work_authorization'
  | 'company_stages'
  | 'company_sizes'
  | 'home_country'
>;

export interface ScoreInput {
  profile: ScoreProfile;
  company: CompanyRow;
  signals: SignalRow[];
  /** Clustered events for the company; signals without an event stand in for their own event. */
  events?: EventRow[];
  jobs?: JobsSummary | null;
  /** Learned event priors from the latest outcome backtest (missing kinds use defaults). */
  priors?: EventPriors;
  now: Date;
}

export interface ScoreResult {
  score: number;
  reasons: MatchReason[];
  /** True when we could not tell where the company is (shown as "Location unknown"). */
  locationUnknown: boolean;
  /** 0–1: how likely the company is to hire soon. */
  hiringLikelihood: number;
  /** Kind of the event driving the hiring likelihood (for diversity). */
  primaryKind: SignalKind | null;
}

// ---------------------------------------------------------------------------
// Text helpers
// ---------------------------------------------------------------------------

function norm(s: string): string {
  return s.toLowerCase().replace(/\s+/g, ' ').trim();
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function containsTerm(haystack: string, term: string): boolean {
  if (!term) return false;
  return new RegExp(`(?<![a-z0-9+#])${escapeRegExp(term)}(?![a-z0-9+#])`, 'i').test(haystack);
}

function listPhrase(items: string[]): string {
  if (items.length <= 1) return items[0] ?? '';
  return `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
}

function plural(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}

function meta(signal: SignalRow, key: string): Json | undefined {
  return signal.metadata?.[key];
}

function metaString(signal: SignalRow, key: string): string | null {
  const v = meta(signal, key);
  return typeof v === 'string' && v.trim() ? v : null;
}

function metaNumber(signal: SignalRow, key: string): number | null {
  const v = meta(signal, key);
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

// ---------------------------------------------------------------------------
// Signal / event descriptions (shared with the UI)
// ---------------------------------------------------------------------------

/** "Raised $57.5M Series B", "Launched on Hacker News (YC W25)", "Opening an office in Singapore", … */
export function describeSignal(signal: SignalRow): string {
  switch (signal.kind) {
    case 'funding': {
      const round = metaString(signal, 'round');
      if (signal.amount_usd) return `Raised ${formatUsd(signal.amount_usd)}${round ? ` ${round}` : ''}`;
      if (signal.source === 'sec') return 'Filed a Form D for a private funding round';
      return round ? `Raised a ${round} round` : 'Announced new funding';
    }
    case 'launch': {
      const batch = metaString(signal, 'batch');
      if (signal.source === 'hackernews') return `Launched on Hacker News${batch ? ` (${batch})` : ''}`;
      return 'Launched a new product';
    }
    case 'hiring':
      return 'Posted that it is hiring';
    case 'growth': {
      const target = metaString(signal, 'target');
      return target ? `Acquired ${target}` : 'Announced an acquisition';
    }
    case 'leadership': {
      const role = metaString(signal, 'role');
      return role ? `Appointed a new ${role}` : 'Appointed new leadership';
    }
    case 'engineering': {
      const stars = metaNumber(signal, 'stars');
      return stars ? `Released a new GitHub repo with ${stars.toLocaleString('en-US')} stars` : 'Released a new GitHub repo';
    }
    case 'expansion': {
      const where = metaString(signal, 'location') ?? metaString(signal, 'city');
      return where ? `Opening an office in ${where}` : 'Announced an expansion';
    }
  }
}

/** Same vocabulary for a clustered event. */
export function describeEvent(event: Pick<EventRow, 'kind' | 'amount_usd' | 'round' | 'location'>): string {
  switch (event.kind) {
    case 'funding':
      if (event.amount_usd) return `Raised ${formatUsd(event.amount_usd)}${event.round ? ` ${event.round}` : ''}`;
      return event.round ? `Raised a ${event.round} round` : 'Announced new funding';
    case 'launch':
      return 'Launched a new product';
    case 'hiring':
      return 'Posted that it is hiring';
    case 'growth':
      return 'Announced an acquisition';
    case 'leadership':
      return 'Appointed new leadership';
    case 'engineering':
      return 'Released new open-source code';
    case 'expansion':
      return event.location ? `Opening an office in ${event.location}` : 'Announced an expansion';
  }
}

/** "today", "yesterday", "3 days ago", "2 weeks ago". */
export function formatAgo(iso: string, now: Date): string {
  const hours = Math.max(0, (now.getTime() - new Date(iso).getTime()) / 3600_000);
  if (hours < 24) return 'today';
  const days = Math.floor(hours / 24);
  if (days === 1) return 'yesterday';
  if (days < 14) return `${days} days ago`;
  if (days < 60) return `${Math.floor(days / 7)} weeks ago`;
  return `${Math.floor(days / 30)} months ago`;
}

function ageDaysOf(iso: string, now: Date): number {
  return Math.max(0, (now.getTime() - new Date(iso).getTime()) / 86_400_000);
}

// ---------------------------------------------------------------------------
// Events: clustered events plus unclustered signals, in one shape
// ---------------------------------------------------------------------------

interface Evt {
  kind: SignalKind;
  at: string;
  description: string;
  location: string;
  /** Free text that may name a role ("new CFO"). */
  roleText: string;
  sourcesCount: number;
  confidence: number;
}

/** Roles / departments a hiring signal lists (HN "is hiring" roles, job-board departments). */
function listedRoles(s: SignalRow): string {
  const out: string[] = [];
  for (const key of ['roles', 'departments']) {
    const v = s.metadata?.[key];
    if (Array.isArray(v)) for (const x of v) if (typeof x === 'string') out.push(x);
  }
  return out.join(', ');
}

function roleTextFor(s: SignalRow): string {
  return [metaString(s, 'role') ?? s.title, listedRoles(s)].filter(Boolean).join(' · ');
}

const TECH_FAMILIES = new Set<string>(['engineering', 'data', 'product', 'design']);

/** The part of a reason before its first comma: "Opening an office in Singapore". */
const leadClause = (label: string) => label.split(',')[0].trim();

/**
 * Several scoring parts can describe the same event ("Opening an office in Singapore" as the role,
 * location and timing reason). Keep the strongest wording once; rewrite the rest to add only what is
 * new ("Announced today", "In Singapore, one of your target locations"), or drop them.
 */
export function tidyReasons(reasons: MatchReason[]): MatchReason[] {
  // Which wording of a repeated event to keep: the one that explains the most.
  const PREFERENCE: MatchReason['kind'][] = ['role', 'industry', 'skills', 'hiring', 'signal', 'location', 'confidence', 'stage', 'timing'];
  const rank = (r: MatchReason) => {
    const i = PREFERENCE.indexOf(r.kind);
    return i === -1 ? PREFERENCE.length : i;
  };
  const sameEvent = (a: string, b: string) => a === b || a.startsWith(`${b} `) || b.startsWith(`${a} `) || a.startsWith(b) || b.startsWith(a);

  const keep = new Set<MatchReason>();
  const rewrite = new Map<MatchReason, string>();
  const primaries: MatchReason[] = [];
  for (const r of [...reasons].sort((a, b) => rank(a) - rank(b) || b.weight - a.weight)) {
    const clause = leadClause(r.label);
    const primary = primaries.find((p) => sameEvent(leadClause(p.label), clause));
    if (!primary) {
      primaries.push(r);
      keep.add(r);
      continue;
    }
    const said = leadClause(primary.label);
    if (r.kind === 'timing') {
      const when = r.label.startsWith(said) ? r.label.slice(said.length).trim() : '';
      if (when) rewrite.set(r, `Announced ${when}`);
    } else if (r.kind === 'location' && r.label.includes(',')) {
      const place = /\bin (.+)$/.exec(said)?.[1];
      if (place) rewrite.set(r, `In ${place}, ${r.label.slice(r.label.indexOf(',') + 1).trim()}`);
    }
    // Any other repeat (e.g. the hiring reason restating the event) adds nothing and is dropped.
  }
  return reasons.flatMap((r) => (keep.has(r) ? [r] : rewrite.has(r) ? [{ ...r, label: rewrite.get(r) as string }] : []));
}

function toEvts(events: EventRow[], signals: SignalRow[]): Evt[] {
  const known = new Set(events.map((e) => e.id));
  const signalsByEvent = new Map<string, SignalRow[]>();
  for (const s of signals) {
    if (!s.event_id) continue;
    signalsByEvent.set(s.event_id, [...(signalsByEvent.get(s.event_id) ?? []), s]);
  }
  const out: Evt[] = events.map((e) => {
    const sigs = signalsByEvent.get(e.id) ?? [];
    const role = sigs.map((s) => metaString(s, 'role')).find((r): r is string => r !== null);
    const listed = sigs.map(listedRoles).filter(Boolean).join(', ');
    return {
      kind: e.kind,
      at: e.first_seen_at,
      description: e.kind === 'funding' || e.kind === 'expansion' || sigs.length === 0 ? describeEvent(e) : describeSignal(sigs[0]),
      location: e.location,
      roleText: [role ?? e.title, listed].filter(Boolean).join(' · '),
      sourcesCount: Math.max(1, e.sources_count),
      confidence: e.confidence,
    };
  });
  for (const s of signals) {
    if (s.event_id && known.has(s.event_id)) continue;
    out.push({
      kind: s.kind,
      at: s.published_at,
      description: describeSignal(s),
      location: metaString(s, 'location') ?? metaString(s, 'city') ?? '',
      roleText: roleTextFor(s),
      sourcesCount: 1,
      confidence: s.confidence ?? 0.5,
    });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Industries
// ---------------------------------------------------------------------------

/** Industries close enough that interest in one is partial interest in the others. */
const INDUSTRY_FAMILIES: Industry[][] = [
  ['AI / Machine Learning', 'Developer tools', 'Infrastructure', 'Data & Analytics', 'Enterprise software', 'Security'],
  ['Fintech', 'Financial services', 'Insurance', 'Crypto'],
  ['Healthcare', 'Healthcare providers', 'Biotech', 'Pharma', 'Medical devices'],
  ['Climate & Energy', 'Mobility & Automotive', 'Manufacturing', 'Hardware & Semiconductors', 'Robotics', 'Space & Aerospace', 'Defense'],
  ['Retail & E-commerce', 'Consumer', 'Food & Beverage', 'Hospitality & Travel'],
  ['Media & Entertainment', 'Gaming', 'Marketing & Advertising'],
  ['Logistics & Supply chain', 'Manufacturing', 'Retail & E-commerce'],
  ['Government & Public sector', 'Nonprofit', 'Education'],
  ['HR & Recruiting', 'Enterprise software'],
  ['Legal', 'Financial services'],
  ['Agriculture', 'Food & Beverage', 'Climate & Energy'],
];

function related(a: Industry, b: Industry): boolean {
  return a === b || INDUSTRY_FAMILIES.some((f) => f.includes(a) && f.includes(b));
}

/** Canonical industry for free text, falling back to the longest synonym that appears as a whole word. */
function industryOf(term: string): Industry | null {
  const direct = normalizeIndustry(term);
  if (direct) return direct;
  const t = norm(term);
  let best: { len: number; industry: Industry } | null = null;
  for (const [syn, industry] of Object.entries(industrySynonyms)) {
    if (syn.length > (best?.len ?? 2) && containsTerm(t, syn)) best = { len: syn.length, industry };
  }
  return best?.industry ?? null;
}

function companyIndustries(company: CompanyRow): Industry[] {
  const out = new Set<Industry>();
  for (const t of [company.industry, ...company.tags]) {
    const i = t ? normalizeIndustry(t) : null;
    if (i) out.add(i);
  }
  return [...out];
}

/** Synonyms specific enough to search for in free text (skips "ai", "ml", "hr" …). */
const TEXT_SAFE_SHORT = new Set(['llm', 'llms', 'crm', 'erp', 'ngo']);
function textTermsFor(industry: Industry): string[] {
  const terms = Object.entries(industrySynonyms)
    .filter(([, v]) => v === industry)
    .map(([k]) => k);
  return [industry.toLowerCase(), ...terms].filter((t) => t.length > 3 || TEXT_SAFE_SHORT.has(t));
}

type Component = { points: number; reason?: MatchReason };

function scoreIndustry(profile: ScoreProfile, company: CompanyRow, text: string): Component {
  const targets = profile.target_industries.map((t) => t.trim()).filter(Boolean);
  if (targets.length === 0) return { points: WEIGHTS.industry * 0.4 };

  const structured = companyIndustries(company);
  const rawStructured = [company.industry, ...company.tags].map(norm).filter(Boolean);
  type IndustryMatch = { points: number; target: string; via: 'exact' | 'related' | 'text' };
  let best: IndustryMatch | null = null;
  for (const target of targets) {
    const canonical = industryOf(target);
    let candidate: IndustryMatch | null = null;
    if (rawStructured.includes(norm(target)) || (canonical && structured.includes(canonical))) {
      candidate = { points: WEIGHTS.industry, target, via: 'exact' };
    } else if (canonical && structured.some((s) => related(s, canonical))) {
      candidate = { points: WEIGHTS.industry * 0.75, target, via: 'related' };
    } else if (containsTerm(text, norm(target)) || (canonical && textTermsFor(canonical).some((t) => containsTerm(text, t)))) {
      candidate = { points: WEIGHTS.industry * 0.6, target, via: 'text' };
    }
    if (candidate && candidate.points > (best?.points ?? 0)) best = candidate;
  }
  if (!best) return { points: 0 };

  const industry = company.industry.trim();
  let label: string;
  if (best.via === 'text') label = `Its work touches ${best.target}, one of your target industries`;
  else if (best.via === 'related' && industry) label = `Works in ${industry}, close to your interest in ${best.target}`;
  else label = `Works in ${industry && best.via === 'exact' ? industry : best.target}, one of your target industries`;
  return { points: best.points, reason: { kind: 'industry', label, weight: Math.round(best.points) } };
}

// ---------------------------------------------------------------------------
// Skills
// ---------------------------------------------------------------------------

const SKILL_ALIASES: Record<string, string[]> = {
  postgres: ['postgresql', 'postgres'],
  postgresql: ['postgresql', 'postgres'],
  javascript: ['javascript', 'js'],
  js: ['javascript', 'js'],
  typescript: ['typescript', 'ts'],
  ts: ['typescript', 'ts'],
  kubernetes: ['kubernetes', 'k8s'],
  k8s: ['kubernetes', 'k8s'],
  go: ['go', 'golang'],
  golang: ['go', 'golang'],
  'node.js': ['node.js', 'nodejs', 'node'],
  node: ['node.js', 'nodejs', 'node'],
  nodejs: ['node.js', 'nodejs', 'node'],
  react: ['react', 'react.js', 'reactjs'],
  'machine learning': ['machine learning', 'ml'],
  ml: ['machine learning', 'ml'],
  gcp: ['gcp', 'google cloud'],
  'c++': ['c++', 'cpp'],
  'c#': ['c#', 'csharp', '.net'],
  llms: ['llm', 'llms', 'large language models'],
  llm: ['llm', 'llms', 'large language models'],
  'financial modelling': ['financial modelling', 'financial modeling'],
  'financial modeling': ['financial modelling', 'financial modeling'],
};

function scoreSkills(profile: ScoreProfile, company: CompanyRow, text: string): Component {
  const tags = new Set(company.tags.map(norm));
  const matched: string[] = [];
  for (const skill of profile.skills) {
    const s = norm(skill);
    if (!s) continue;
    const terms = SKILL_ALIASES[s] ?? [s];
    // Very short skills ("Go", "R", "C") only count when they appear as structured tags.
    const hit = terms.some((t) => tags.has(t) || (t.length > 2 && containsTerm(text, t)));
    if (hit && !matched.some((m) => norm(m) === s)) matched.push(skill.trim());
  }
  if (matched.length === 0) return { points: 0 };
  const points = Math.min(WEIGHTS.skills, 6 + 4.5 * (matched.length - 1));
  return {
    points,
    reason: { kind: 'skills', label: `Uses ${listPhrase(matched.slice(0, 3))} from your skills`, weight: Math.round(points) },
  };
}

// ---------------------------------------------------------------------------
// Role families
// ---------------------------------------------------------------------------

type Fit = Record<SignalKind, number>;

/** Relevance (0–1) of each event kind for each role family. */
const ROLE_FIT: Record<RoleFamilyId, Fit> = {
  engineering: { funding: 0.8, launch: 0.6, hiring: 0.9, growth: 0.5, leadership: 0.8, engineering: 1, expansion: 0.5 },
  data: { funding: 0.75, launch: 0.5, hiring: 0.9, growth: 0.55, leadership: 0.6, engineering: 0.8, expansion: 0.45 },
  product: { funding: 0.75, launch: 0.9, hiring: 0.9, growth: 0.5, leadership: 0.8, engineering: 0.5, expansion: 0.45 },
  design: { funding: 0.7, launch: 0.9, hiring: 0.9, growth: 0.45, leadership: 0.5, engineering: 0.45, expansion: 0.4 },
  sales: { funding: 0.95, launch: 0.85, hiring: 0.9, growth: 0.7, leadership: 0.5, engineering: 0.3, expansion: 0.95 },
  marketing: { funding: 0.85, launch: 0.9, hiring: 0.9, growth: 0.6, leadership: 0.5, engineering: 0.3, expansion: 0.8 },
  customer_success: { funding: 0.8, launch: 0.8, hiring: 0.9, growth: 0.75, leadership: 0.4, engineering: 0.3, expansion: 0.85 },
  operations: { funding: 0.8, launch: 0.4, hiring: 0.9, growth: 0.85, leadership: 0.5, engineering: 0.25, expansion: 0.95 },
  finance: { funding: 0.85, launch: 0.3, hiring: 0.9, growth: 0.85, leadership: 0.55, engineering: 0.2, expansion: 0.7 },
  people: { funding: 0.85, launch: 0.35, hiring: 0.9, growth: 0.75, leadership: 0.5, engineering: 0.25, expansion: 0.85 },
  legal: { funding: 0.6, launch: 0.35, hiring: 0.85, growth: 0.9, leadership: 0.5, engineering: 0.2, expansion: 0.7 },
  healthcare: { funding: 0.6, launch: 0.45, hiring: 0.9, growth: 0.6, leadership: 0.45, engineering: 0.15, expansion: 0.9 },
  education: { funding: 0.55, launch: 0.5, hiring: 0.9, growth: 0.6, leadership: 0.45, engineering: 0.15, expansion: 0.8 },
  research: { funding: 0.8, launch: 0.55, hiring: 0.9, growth: 0.5, leadership: 0.6, engineering: 0.7, expansion: 0.5 },
  manufacturing: { funding: 0.75, launch: 0.55, hiring: 0.9, growth: 0.7, leadership: 0.45, engineering: 0.3, expansion: 0.95 },
};

/** Domain families only make sense at companies in matching industries (a nurse at a devtools startup). */
const DOMAIN_INDUSTRIES: Partial<Record<RoleFamilyId, Industry[]>> = {
  healthcare: ['Healthcare', 'Healthcare providers', 'Biotech', 'Pharma', 'Medical devices'],
  education: ['Education', 'Government & Public sector', 'Nonprofit'],
  research: ['Biotech', 'Pharma', 'Medical devices', 'AI / Machine Learning', 'Climate & Energy', 'Space & Aerospace', 'Hardware & Semiconductors', 'Agriculture'],
  manufacturing: [
    'Manufacturing', 'Hardware & Semiconductors', 'Robotics', 'Mobility & Automotive', 'Climate & Energy', 'Logistics & Supply chain',
    'Food & Beverage', 'Pharma', 'Medical devices', 'Space & Aerospace', 'Defense', 'Agriculture',
  ],
};

const FAMILY_LABEL = new Map(ROLE_FAMILIES.map((f) => [f.id, f.label]));
const familyNoun = (f: RoleFamilyId) => (FAMILY_LABEL.get(f) ?? f).toLowerCase();

function isFamilyId(v: string): v is RoleFamilyId {
  return (ROLE_FAMILY_IDS as readonly string[]).includes(v);
}

export function profileFamilies(profile: Pick<ScoreProfile, 'role_families' | 'target_roles' | 'headline'>): RoleFamilyId[] {
  const out = new Set<RoleFamilyId>(profile.role_families.filter(isFamilyId));
  const texts = profile.target_roles.length > 0 ? profile.target_roles : [profile.headline];
  for (const t of texts) for (const f of roleFamiliesIn(t)) out.add(f);
  return [...out];
}

function domainFactor(family: RoleFamilyId, industries: Industry[]): number {
  const allowed = DOMAIN_INDUSTRIES[family];
  if (!allowed) return 1;
  if (industries.length === 0) return 0.7;
  return industries.some((i) => allowed.includes(i)) ? 1 : 0.35;
}

/** Open roles at the company that belong to a family. */
function familyRoles(jobs: JobsSummary | null | undefined, family: RoleFamilyId): { open: number; isNew: number } {
  if (!jobs) return { open: 0, isNew: 0 };
  const pattern = ROLE_FAMILIES.find((f) => f.id === family)?.pattern;
  if (!pattern) return { open: 0, isNew: 0 };
  const hits = jobs.roles.filter((r) => pattern.test(r.title) || (r.department && pattern.test(r.department)));
  return { open: hits.length, isNew: hits.filter((r) => r.isNew).length };
}

function roleLabel(family: RoleFamilyId, evt: Evt, profileRole: string | null): string {
  const noun = familyNoun(family);
  switch (evt.kind) {
    case 'hiring':
      return `Hiring now, which fits ${profileRole ? `your ${profileRole} search` : `${noun} roles`}`;
    case 'engineering':
      return 'Shipping new open-source code, a sign the engineering team is growing';
    case 'funding':
      return `New funding usually leads to ${noun} hires`;
    case 'launch':
      return `A fresh launch tends to create ${noun} work`;
    case 'leadership': {
      const m = /\b(c[a-z]{1,2}o)\b/i.exec(evt.roleText);
      const who = m ? m[1].toUpperCase() : null;
      if (who && roleFamiliesIn(evt.roleText).includes(family)) return `A new ${who} usually builds out the ${noun} team`;
      return `New ${who ?? 'senior'} leadership often builds out a team`;
    }
    case 'growth':
      return `An acquisition brings integration work and new ${noun} roles`;
    case 'expansion':
      return evt.location ? `Opening an office in ${evt.location}, which usually means local ${noun} hires` : `Expanding, which usually means new ${noun} hires`;
  }
}

function scoreRole(profile: ScoreProfile, company: CompanyRow, evts: Evt[], jobs: JobsSummary | null | undefined): Component {
  const families = profileFamilies(profile);
  if (families.length === 0) return { points: evts.length > 0 || (jobs?.open ?? 0) > 0 ? WEIGHTS.role * 0.45 : 0 };
  const industries = companyIndustries(company);
  const profileRole = profile.target_roles[0]?.trim() || null;

  // Strongest evidence: open roles in the user's own family.
  let jobBest: { family: RoleFamilyId; open: number; isNew: number } | null = null;
  for (const f of families) {
    const r = familyRoles(jobs, f);
    if (r.open > 0 && (!jobBest || r.isNew > jobBest.isNew || (r.isNew === jobBest.isNew && r.open > jobBest.open))) jobBest = { family: f, ...r };
  }
  if (jobBest) {
    const noun = FAMILY_LABEL.get(jobBest.family) ?? jobBest.family;
    const label =
      jobBest.isNew > 0
        ? `Posted ${plural(jobBest.isNew, `new ${noun} role`)} in 14 days`
        : `Has ${plural(jobBest.open, `open ${noun} role`)}`;
    return { points: WEIGHTS.role, reason: { kind: 'role', label, weight: WEIGHTS.role } };
  }

  let best: { fit: number; family: RoleFamilyId; evt: Evt } | null = null;
  for (const evt of evts) {
    for (const family of families) {
      let fit = ROLE_FIT[family][evt.kind];
      if (evt.kind === 'leadership' && roleFamiliesIn(evt.roleText).includes(family)) fit = 1;
      if (evt.kind === 'hiring') {
        // A hiring post that names its roles only counts for those kinds of work:
        // "is hiring: Software Engineer" is strong for engineers and weak for a finance analyst.
        const named = roleFamiliesIn(evt.roleText);
        if (named.length > 0) fit = named.includes(family) ? 1 : 0.1;
        // No roles named ("X is hiring", "Multiple roles"): public hiring posts are mostly technical,
        // so this is weak evidence for non-technical work.
        else if (!TECH_FAMILIES.has(family)) fit = Math.min(fit, 0.4);
      }
      fit *= domainFactor(family, industries);
      if (!best || fit > best.fit) best = { fit, family, evt };
    }
  }
  if (!best) return { points: 0 };
  const points = WEIGHTS.role * best.fit;
  return {
    points,
    reason: best.fit >= 0.6 ? { kind: 'role', label: roleLabel(best.family, best.evt, profileRole), weight: Math.round(points) } : undefined,
  };
}

// ---------------------------------------------------------------------------
// Location (hard filter + soft score)
// ---------------------------------------------------------------------------

const REMOTE_RE = /\bremote\b|distributed team|fully distributed|work from anywhere/i;

export interface LocationVerdict {
  compatible: boolean;
  unknown: boolean;
  points: number;
  reason?: MatchReason;
}

interface Place {
  text: string;
  via: 'hq' | 'jobs' | 'expansion';
}

function companyPlaces(company: CompanyRow, jobs: JobsSummary | null | undefined, evts: Evt[]): Place[] {
  const out: Place[] = [];
  const push = (text: string, via: Place['via']) => {
    const t = text.trim();
    if (t && !/^remote\b/i.test(t) && !out.some((p) => norm(p.text) === norm(t))) out.push({ text: t, via });
  };
  const hqCountry = company.hq_country ? (countryName(company.hq_country) ?? company.hq_country) : '';
  const hqParts = [company.hq_city.trim(), hqCountry].filter(Boolean);
  push(hqParts.filter((x, i, all) => all.findIndex((y) => norm(y) === norm(x)) === i).join(', '), 'hq');
  push(company.location, 'hq');
  for (const l of jobs?.locations ?? []) push(l, 'jobs');
  for (const e of evts) if (e.kind === 'expansion' && e.location) push(e.location, 'expansion');
  return out;
}

function placeCountry(place: Place, company: CompanyRow): string | null {
  if (place.via === 'hq' && company.hq_country) return company.hq_country.toUpperCase();
  return normalizeCountry(place.text);
}

/** True when nothing tells us where the company is or hires. */
export function isLocationUnknown(company: Pick<CompanyRow, 'hq_city' | 'hq_country' | 'location'>, jobLocations: string[] = []): boolean {
  const texts = [company.hq_city, company.location, ...jobLocations].map((t) => t.trim()).filter(Boolean);
  if (company.hq_country) return false;
  if (texts.some((t) => REMOTE_RE.test(t))) return false;
  return !texts.some((t) => normalizeCountry(t) !== null);
}

function placeMatches(target: string, place: string): boolean {
  const p = norm(place);
  return target
    .split(',')
    .map((x) => x.trim())
    .filter((x) => x.length > 1)
    .some((x) => containsTerm(p, x) || containsTerm(x, p));
}

const placeLabel = (place: Place, suffix: string) =>
  place.via === 'jobs' ? `Has roles in ${place.text}, ${suffix}` : place.via === 'expansion' ? `Opening an office in ${place.text}, ${suffix}` : `Based in ${place.text}, ${suffix}`;

export function assessLocation(profile: ScoreProfile, company: CompanyRow, jobs: JobsSummary | null | undefined, evts: Evt[], text: string): LocationVerdict {
  const targets = profile.target_locations.map((t) => t.trim()).filter((t) => t && !/^(remote|anywhere)$/i.test(t));
  const wantsRemote = profile.remote_ok || profile.target_locations.some((t) => /remote|anywhere/i.test(t));
  const home = normalizeCountry(profile.home_country);
  const targetCountries = new Set(targets.map((t) => normalizeCountry(t)).filter((c): c is string => c !== null));
  const workAuth = new Set(profile.work_authorization.map((c) => normalizeCountry(c)).filter((c): c is string => c !== null));
  const hasPreference = targets.length > 0 || home !== null || wantsRemote;

  const places = companyPlaces(company, jobs, evts);
  const countries = new Map<string, Place>();
  for (const p of places) {
    const c = placeCountry(p, company);
    if (c && !countries.has(c)) countries.set(c, p);
  }
  const isRemote = Boolean(jobs?.remote) || (jobs?.locations ?? []).some((l) => REMOTE_RE.test(l)) || REMOTE_RE.test(text);
  const unknown = countries.size === 0 && !isRemote;

  // (a) A target city / region, or a target or home country.
  for (const t of targets) {
    const hit = places.find((p) => placeMatches(t, p.text));
    if (hit) return { compatible: true, unknown: false, points: WEIGHTS.location, reason: { kind: 'location', label: placeLabel(hit, 'one of your target locations'), weight: WEIGHTS.location } };
  }
  for (const [code, place] of countries) {
    if (targetCountries.has(code) || code === home) {
      const name = countryName(code) ?? code;
      const label = targetCountries.has(code)
        ? place.via === 'jobs' ? `Has roles in ${name}, where you want to work` : `Based in ${name}, where you want to work`
        : place.via === 'jobs' ? `Has roles in ${name}, your home country` : `Based in ${name}, your home country`;
      return { compatible: true, unknown: false, points: WEIGHTS.location * 0.8, reason: { kind: 'location', label, weight: 8 } };
    }
  }
  // (b) Remote.
  if (wantsRemote && isRemote) {
    const label = jobs?.remote ? "Has remote roles, and you're open to remote" : "Mentions remote work, and you're open to remote";
    return { compatible: true, unknown: false, points: WEIGHTS.location * 0.8, reason: { kind: 'location', label, weight: 8 } };
  }
  // (c) Relocation within the user's work authorisation.
  if (profile.willing_to_relocate && countries.size > 0) {
    const ok = [...countries.keys()].find((c) => workAuth.size === 0 || workAuth.has(c));
    if (ok) {
      const name = countryName(ok) ?? ok;
      const label = workAuth.size > 0 ? `Based in ${name}, where you can work and would relocate` : `Based in ${name}, and you're open to relocating`;
      return { compatible: true, unknown: false, points: WEIGHTS.location * 0.6, reason: { kind: 'location', label, weight: 6 } };
    }
  }
  if (!hasPreference) return { compatible: true, unknown, points: WEIGHTS.location * 0.5 };
  if (unknown) return { compatible: true, unknown: true, points: WEIGHTS.location * 0.2 };
  return { compatible: false, unknown: false, points: 0 };
}

// ---------------------------------------------------------------------------
// Hiring likelihood
// ---------------------------------------------------------------------------

const RECENCY_HALF_LIFE_DAYS = 21;

/** Share of open roles added in the last 14 days, 0–1. */
export function jobVelocity(jobs: JobsSummary | null | undefined): number {
  if (!jobs || jobs.open <= 0) return 0;
  return Math.min(1, jobs.new14d / Math.max(3, jobs.open));
}

export interface HiringLikelihood {
  /** 0–1. */
  value: number;
  kind: SignalKind | null;
  /** Short evidence line, e.g. "Posted 6 new roles in the last 14 days". Null when there is nothing specific to say. */
  label: string | null;
}

function likelihoodFrom(evts: Evt[], jobs: JobsSummary | null | undefined, priors: EventPriors, now: Date): HiringLikelihood {
  const velocity = jobVelocity(jobs);
  let best: { value: number; evt: Evt | null } = { value: 0, evt: null };
  for (const e of evts) {
    const recency = Math.pow(0.5, ageDaysOf(e.at, now) / RECENCY_HALF_LIFE_DAYS);
    const value = priorFor(e.kind, priors) * recency * (1 + velocity) * Math.max(0, Math.min(1, e.confidence));
    if (value > best.value) best = { value, evt: e };
  }
  // A live job board with new roles is direct hiring evidence even without a news event.
  if (jobs && jobs.new14d > 0) {
    const direct = priorFor('hiring', priors) * Math.min(1, 0.4 + velocity);
    if (direct > best.value) best = { value: direct, evt: null };
  }
  const value = Math.min(1, best.value);

  let label: string | null = null;
  // "Posted 1 new role" undersells a busy board; only lead with new roles when there are a few.
  if (jobs && jobs.new14d >= 3) label = `Posted ${plural(jobs.new14d, 'new role')} in the last 14 days`;
  else if (jobs && jobs.open > 0) label = `${plural(jobs.open, 'open role')} on its job board`;
  else if (best.evt?.kind === 'expansion' || best.evt?.kind === 'hiring') label = best.evt.description;
  return { value, kind: best.evt?.kind ?? (jobs && jobs.open > 0 ? 'hiring' : null), label };
}

/** Hiring likelihood for a company from its events, signals and job board. */
export function hiringLikelihood(input: { events?: EventRow[]; signals: SignalRow[]; jobs?: JobsSummary | null; priors?: EventPriors; now: Date }): HiringLikelihood {
  return likelihoodFrom(toEvts(input.events ?? [], input.signals), input.jobs, input.priors ?? {}, input.now);
}

function scoreHiring(h: HiringLikelihood): Component {
  // Saturates at 0.5: a fresh, confirmed hiring event or a busy job board earns full points.
  const points = WEIGHTS.hiring * Math.min(1, h.value / 0.5);
  return { points, reason: h.label && points >= 4 ? { kind: 'hiring', label: h.label, weight: Math.round(points) } : undefined };
}

// ---------------------------------------------------------------------------
// Freshness, corroboration, signal strength, stage
// ---------------------------------------------------------------------------

function scoreTiming(evts: Evt[], now: Date): Component {
  if (evts.length === 0) return { points: 0 };
  const freshest = evts.reduce((a, b) => (new Date(b.at) > new Date(a.at) ? b : a));
  const points = WEIGHTS.timing * Math.max(0, 1 - ageDaysOf(freshest.at, now) / 30);
  return { points, reason: { kind: 'timing', label: `${freshest.description} ${formatAgo(freshest.at, now)}`, weight: Math.round(points) } };
}

function scoreCorroboration(evts: Evt[], now: Date): Component {
  const recent = evts.filter((e) => ageDaysOf(e.at, now) <= 45);
  if (recent.length === 0) return { points: 0 };
  const best = recent.reduce((a, b) => (b.sourcesCount > a.sourcesCount ? b : a));
  const confidence = Math.max(...recent.map((e) => e.confidence));
  const points = WEIGHTS.corroboration * Math.min(1, 0.3 * confidence + 0.35 * (best.sourcesCount - 1));
  if (best.sourcesCount >= 2) return { points, reason: { kind: 'confidence', label: `Reported by ${best.sourcesCount} outlets`, weight: Math.round(points) } };
  return { points };
}

function liveStrength(signal: SignalRow, now: Date): number {
  const s = signalStrength({
    kind: signal.kind,
    amountUsd: signal.amount_usd,
    ageHours: ageDaysOf(signal.published_at, now) * 24,
    sourceScore: Math.min(1, (metaNumber(signal, 'points') ?? metaNumber(signal, 'stars') ?? 0) / 300),
  });
  return Number.isFinite(s) ? s : signal.strength;
}

function scoreSignalStrength(signals: SignalRow[], now: Date, timingReason?: MatchReason): Component {
  if (signals.length === 0) return { points: 0 };
  const strongest = signals.map((s) => ({ s, strength: liveStrength(s, now) })).sort((a, b) => b.strength - a.strength)[0];
  const points = (WEIGHTS.signal * strongest.strength) / 100;
  const label = `${describeSignal(strongest.s)} ${formatAgo(strongest.s.published_at, now)}`;
  const show = label !== timingReason?.label && (strongest.s.amount_usd ?? 0) > 0;
  return { points, reason: show ? { kind: 'signal', label, weight: Math.max(1, Math.round(points)) } : undefined };
}

const STAGE_LABEL: Record<string, string> = {
  'pre-seed': 'Pre-seed', seed: 'Seed', 'series-a': 'Series A', 'series-b': 'Series B', 'series-c+': 'Series C or later',
  public: 'Public', private: 'Private', nonprofit: 'Nonprofit',
};

function scoreStage(profile: ScoreProfile, company: CompanyRow): Component {
  const stageHit = company.stage && profile.company_stages.includes(company.stage);
  const sizeHit = company.size_band && profile.company_sizes.includes(company.size_band);
  if (stageHit) return { points: WEIGHTS.stage, reason: { kind: 'stage', label: `${STAGE_LABEL[company.stage] ?? company.stage} company, a stage you picked`, weight: WEIGHTS.stage } };
  if (sizeHit) return { points: WEIGHTS.stage, reason: { kind: 'stage', label: `${company.size_band} people, a company size you picked`, weight: WEIGHTS.stage } };
  return { points: WEIGHTS.stage / 2 };
}

// ---------------------------------------------------------------------------
// Hard filters
// ---------------------------------------------------------------------------

export function isExcluded(profile: Pick<ScoreProfile, 'excluded_companies'>, company: CompanyRow): boolean {
  const keys = new Set([company.slug, slugify(company.name), company.domain ? slugify(company.domain) : ''].filter(Boolean));
  return profile.excluded_companies.some((ex) => {
    const k = slugify(ex);
    return k.length > 0 && keys.has(k);
  });
}

export function isExcludedIndustry(profile: Pick<ScoreProfile, 'excluded_industries'>, company: CompanyRow): boolean {
  const raw = norm(company.industry);
  if (!raw) return false;
  const canonical = normalizeIndustry(company.industry);
  return profile.excluded_industries.some((ex) => {
    const e = norm(ex);
    return e.length > 0 && (e === raw || (canonical !== null && normalizeIndustry(ex) === canonical));
  });
}

/** Stage / size outside the user's chosen sets. Unknown values never exclude. */
export function isOutsideStageOrSize(profile: Pick<ScoreProfile, 'company_stages' | 'company_sizes'>, company: CompanyRow): boolean {
  if (company.stage && profile.company_stages.length > 0 && !profile.company_stages.includes(company.stage)) return true;
  if (company.size_band && profile.company_sizes.length > 0 && !profile.company_sizes.includes(company.size_band)) return true;
  return false;
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

function companyText(company: CompanyRow, signals: SignalRow[], jobs: JobsSummary | null | undefined): string {
  return [
    company.name,
    company.industry,
    company.description,
    company.tags.join(' '),
    ...signals.map((s) => `${s.title} ${s.summary}`),
    ...(jobs?.roles ?? []).map((r) => r.title),
  ]
    .join(' \n ')
    .toLowerCase();
}

/** Score a company for a profile. Returns null when a hard filter excludes it. */
export function scoreCompany({ profile, company, signals, events = [], jobs = null, priors = {}, now }: ScoreInput): ScoreResult | null {
  if (isExcluded(profile, company) || isExcludedIndustry(profile, company) || isOutsideStageOrSize(profile, company)) return null;

  const evts = toEvts(events, signals);
  const text = companyText(company, signals, jobs);
  const location = assessLocation(profile, company, jobs, evts, text);
  if (!location.compatible) return null;

  const likelihood = likelihoodFrom(evts, jobs, priors, now);
  const timing = scoreTiming(evts, now);
  const components: Component[] = [
    scoreIndustry(profile, company, text),
    scoreRole(profile, company, evts, jobs),
    scoreSkills(profile, company, text),
    { points: location.points, reason: location.reason },
    timing,
    scoreHiring(likelihood),
    scoreCorroboration(evts, now),
    scoreSignalStrength(signals, now, timing.reason),
    scoreStage(profile, company),
  ];

  const raw = components.reduce((sum, c) => sum + c.points, 0);
  // Someone who can only work in their own location (no remote, no relocation) should see confirmed
  // local companies first: an unknown location is a real risk for them, not a small one.
  const hasLocationPreference = profile.target_locations.length > 0 || !!profile.home_country;
  const strictLocation = hasLocationPreference && !profile.remote_ok && !profile.willing_to_relocate;
  const total = location.unknown && strictLocation ? raw * 0.75 : raw;
  const reasons = tidyReasons(
    components
      .map((c) => c.reason)
      .filter((r): r is MatchReason => r !== undefined && r.weight > 0)
      .sort((a, b) => b.weight - a.weight),
  );

  return {
    score: Math.max(0, Math.min(100, Math.round(total))),
    reasons,
    locationUnknown: isLocationUnknown(company, jobs?.locations ?? []) && !jobs?.remote,
    hiringLikelihood: Math.round(likelihood.value * 1000) / 1000,
    primaryKind: likelihood.kind,
  };
}

// ---------------------------------------------------------------------------
// Diversity
// ---------------------------------------------------------------------------

export interface DiversityFacets {
  score: number;
  industry: string;
  kind: string | null;
}

/**
 * Greedy diversified top-k: repeatedly takes the item with the best score after a penalty for each
 * already-picked item sharing its industry (−12%) or event kind (−8%). Keeps the input's relative
 * order when everything differs, so the best item is always first.
 */
export function diversify<T>(list: T[], k: number, facets: (item: T) => DiversityFacets): T[] {
  const pool = list.map((item, i) => ({ item, i, f: facets(item) }));
  const picked: typeof pool = [];
  const industries = new Map<string, number>();
  const kinds = new Map<string, number>();
  while (picked.length < Math.min(k, list.length)) {
    let bestIdx = -1;
    let bestValue = -Infinity;
    for (let j = 0; j < pool.length; j++) {
      const { f } = pool[j];
      const ind = norm(f.industry);
      const sameIndustry = ind ? (industries.get(ind) ?? 0) : 0;
      const sameKind = f.kind ? (kinds.get(f.kind) ?? 0) : 0;
      const value = f.score * (1 - 0.12 * sameIndustry - 0.08 * sameKind);
      if (value > bestValue) {
        bestValue = value;
        bestIdx = j;
      }
    }
    if (bestIdx < 0) break;
    const [chosen] = pool.splice(bestIdx, 1);
    picked.push(chosen);
    const ind = norm(chosen.f.industry);
    if (ind) industries.set(ind, (industries.get(ind) ?? 0) + 1);
    if (chosen.f.kind) kinds.set(chosen.f.kind, (kinds.get(chosen.f.kind) ?? 0) + 1);
  }
  return picked.map((p) => p.item);
}
