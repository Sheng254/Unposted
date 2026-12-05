import type { SignalKind } from '@/lib/database.types';
import { COUNTRIES, cityFromLocation, cityToCountry, normalizeCountry, normalizeIndustry, type Industry } from '@/lib/taxonomy';

/**
 * Deterministic headline → company signal extraction.
 * Pure and isomorphic: no I/O, no randomness. Returns null whenever a headline is not
 * clearly about one named company doing something that predicts hiring.
 */

export interface ExtractedSignal {
  companyName: string;
  kind: SignalKind;
  amountUsd: number | null;
  roundLabel?: string;
  /** ISO currency of the original amount when it was not USD (amountUsd is then a rough conversion). */
  currency?: Currency;
  /** Y Combinator batch, e.g. "YC W25". */
  batch?: string;
  /** Role named in a leadership headline, e.g. "CTO". */
  role?: string;
  /** Person named in a leadership headline ("Lattice names Jane Smith as CTO" → "Jane Smith"). */
  person?: string;
  /** Number of roles in a hiring-plan headline ("to hire 1,000 engineers" → 1000). */
  jobs?: number;
  /** Acquired company for growth headlines. */
  target?: string;
  /** Place named in an expansion headline ("opens office in Singapore" → "Singapore"). */
  location?: string;
  /**
   * 0–1: how sure the rules are that `companyName` is a real operating company and the kind is right.
   * Below ~0.7 the headline should be re-checked (e.g. by the LLM extractor).
   */
  confidence: number;
}

// ---------------------------------------------------------------------------
// Name hygiene
// ---------------------------------------------------------------------------

const GENERIC_NAMES = new Set([
  'ai', 'ai startup', 'startup', 'startups', 'the startup', 'a startup', 'report', 'why', 'how', 'what', 'who',
  'when', 'where', 'this', 'that', 'it', 'he', 'she', 'they', 'we', 'i', 'you', 'company', 'the company',
  'firm', 'study', 'survey', 'investors', 'founders', 'founder', 'ceo', 'government', 'everyone', 'nobody',
  'google news', 'breaking', 'exclusive', 'update', 'analysis', 'opinion', 'podcast', 'video', 'watch',
  'news', 'tech', 'fintech', 'biotech', 'unicorn', 'series', 'series a', 'series b', 'seed', 'ipo',
  'here', 'there', 'one', 'another', 'someone', 'anyone', 'companies', 'slop', 'swarms', 'nvidia board',
]);

/** Words that are never a company name on their own ("Security" from "Rival Security"). */
const GENERIC_SINGLE = new Set([
  'security', 'health', 'healthcare', 'labs', 'lab', 'data', 'cloud', 'energy', 'capital', 'bio', 'robotics', 'systems',
  'software', 'technologies', 'technology', 'finance', 'financial', 'payments', 'ventures', 'solutions', 'networks',
  'analytics', 'therapeutics', 'medical', 'insurance', 'bank', 'group', 'holdings', 'partners', 'studio', 'studios',
  'games', 'media', 'platform', 'foods', 'food', 'motors', 'space', 'power', 'digital', 'global', 'international',
  'industries', 'pharma', 'biosciences', 'logistics', 'mobility', 'automation', 'intelligence', 'compute', 'quantum',
  'defense', 'defence', 'agents', 'agent', 'web', 'apps', 'app', 'network', 'research', 'markets', 'commerce', 'retail',
  'consulting', 'services', 'care', 'clinic', 'hospital', 'school', 'academy', 'foundation', 'institute', 'people',
  'performance', 'marketing', 'sales', 'growth', 'investment', 'investments', 'funding', 'deal', 'deals', 'roundup',
]);

/**
 * Head nouns that end a descriptive prefix: "Physical AI Underwriting Platform Cenotian" → "Cenotian",
 * "Agentic Web Lab Ora" → "Ora". Only applied when the noun is preceded by at least one other word.
 */
const HEAD_NOUNS = new Set([
  'platform', 'lab', 'startup', 'start-up', 'company', 'firm', 'maker', 'provider', 'developer', 'specialist',
  'manufacturer', 'unicorn', 'scaleup', 'scale-up', 'spinout', 'spin-off', 'spinoff', 'outfit', 'insurer', 'lender',
  'neobank', 'retailer', 'operator', 'pioneer', 'chipmaker', 'automaker', 'carmaker', 'drugmaker', 'brand', 'bank',
]);

/** Leading descriptors in headlines like "AI chipmaker Axelera" or "Bulgarian firm Tiger Technology". */
const DESCRIPTORS = new Set([
  'ai', 'ai-powered', 'startup', 'start-up', 'company', 'firm', 'maker', 'chipmaker', 'unicorn', 'decacorn',
  'fintech', 'insurtech', 'healthtech', 'medtech', 'biotech', 'proptech', 'edtech', 'legaltech', 'regtech',
  'climate', 'climatetech', 'cleantech', 'cybersecurity', 'security', 'robotics', 'saas', 'b2b', 'b2c',
  'platform', 'provider', 'developer', 'operator', 'lender', 'neobank', 'brokerage', 'marketplace', 'agritech',
  'wealthtech', 'femtech', 'spacetech', 'traveltech', 'hrtech', 'martech', 'adtech', 'pharma', 'retail',
  'software', 'hardware', 'semiconductor', 'quantum', 'defense', 'defence', 'space', 'battery', 'ev', 'crypto',
  'web3', 'blockchain', 'stealth', 'data', 'infrastructure', 'infra', 'cloud', 'healthcare', 'health',
  'drone', 'payments', 'payment', 'logistics', 'gaming', 'e-commerce', 'ecommerce', 'agtech', 'foodtech',
  'tech', 'deeptech', 'deep-tech', 'yc-backed', 'vc-backed', 'backed', 'open-source', 'opensource', 'sodium',
  'nuclear', 'fusion', 'energy', 'solar', 'agent', 'agentic', 'llm', 'genai', 'generative', 'voice', 'legal',
  'new', 'young', 'upstart', 'challenger', 'rival', 'leading', 'french', 'german', 'british', 'uk', 'us',
  'u.s.', 'american', 'canadian', 'swiss', 'dutch', 'swedish', 'finnish', 'danish', 'norwegian', 'spanish',
  'italian', 'irish', 'israeli', 'indian', 'japanese', 'chinese', 'korean', 'singaporean', 'singapore',
  'australian', 'brazilian', 'mexican', 'nigerian', 'kenyan', 'estonian', 'polish', 'european', 'african',
  'bulgarian', 'romanian', 'portuguese', 'belgian', 'austrian', 'greek', 'turkish', 'emirati', 'saudi',
  'indonesian', 'vietnamese', 'filipino', 'malaysian', 'thai', 'egyptian', 'latam', 'nordic', 'berlin',
  'crm', 'erp', 'search', 'engine', 'munitions', 'london', 'paris', 'nyc', 'sf', 'bay', 'area', 'silicon', 'valley', 'toronto', 'stockholm', 'munich',
]);

const LOWERCASE_CONNECTORS = new Set(['of', 'and', '&', 'de', 'la', 'le', 'du', 'van', 'von', 'der', 'for', 'the', 'y']);
const LEADING_STOPWORDS = new Set([
  'i', "i've", "i'm", 'my', 'we', "we've", "we're", 'our', 'a', 'an', 'how', 'what', 'why', 'do', 'does', 'can',
  'is', 'are', 'building', 'built', 'made', 'make', 'making', 'when', 'where', 'who', 'should', 'would', 'will',
  'stop', 'using', 'teaching', 'free', 'tiny', 'yet', 'just', 'former', 'ex', 'investing', 'announcing',
  'introducing', 'solving', 'build', 'inside', 'meet', 'exclusive', 'breaking', 'report', 'reports',
]);
const INSTITUTION_PREFIX = /^(?:ministry|department|government|city|state|council|federal|national|royal|university|office|bureau|board|republic|province|county|municipality) of\b/i;
const INSTITUTION_SUFFIX = /\b(agency|department|ministry|commission|court|council|university|college|school|government|administration|appointees|investors|founders|ceo|cto)$/i;
const ROUND_WORDS = new Set(['ipo', 'round', 'series', 'seed', 'funding', 'deal', 'listing', 'raise', 'fundraise', 'a', 'b', 'c', 'd', 'e']);
const TRAILING_NOISE = new Set(['ipo', 'reportedly', 'officially', 'now', 'just', 'quietly', 'finally', 'also']);

function normalizeQuotes(s: string): string {
  return s.replace(/[‘’ʼ]/g, "'").replace(/[“”]/g, '"').replace(/ /g, ' ');
}

/** Trim descriptors, possessive prefixes and corporate suffixes from a raw name span. */
export function cleanCompanyName(raw: string): string {
  let name = normalizeQuotes(raw).replace(/\s+/g, ' ').trim();
  // Drop parentheticals such as "(YC S22)" or "(Finland)" before trimming punctuation.
  name = name.replace(/\s*\([^)]*\)?/g, ' ').replace(/\s+/g, ' ').trim();
  // Bare accelerator batch tags: "Mastra YC'25", "Acme YC W25", "Acme (YC S24)" (parenthesised form handled above).
  name = name.replace(/\s+YC\s*(?:'|’)?\s*(?:[WSFX]\s*)?\d{2}$/i, '').trim();
  name = name.replace(/^["'([]+|["')\],.:;]+$/g, '').trim();
  // "Kilo Code, fastest growing open source coding agent" → "Kilo Code".
  name = name.split(', ')[0];

  // "Canada's Kepler" / "Jeff Dean's Discovery Loop" → text after the last possessive.
  const possessive = name.match(/^(.*)'s\s+(.+)$/i);
  if (possessive) {
    // "Klarna's US IPO" names the company before the possessive; "Canada's Kepler" after it.
    const rest = possessive[2].toLowerCase().split(/\s+/);
    const isDealOnly =
      rest.some((t) => ROUND_WORDS.has(t)) &&
      rest.every((t) => ROUND_WORDS.has(t) || TRAILING_NOISE.has(t) || /^(?:us|u\.s\.|uk|european|global|record|new|first|\$?\d.*)$/.test(t));
    name = isDealOnly ? possessive[1].replace(/^.*'s\s+/i, '') : possessive[2];
  }
  // "Efficient Computer's" → "Efficient Computer".
  name = name.replace(/'s$/i, '');

  let tokens = name.split(' ').filter(Boolean);

  // "Sodium battery maker Yin Gong" → tokens after the last lowercase descriptor word.
  const lastLower = tokens.reduce(
    (idx, t, i) => (/^[a-z]/.test(t) && !LOWERCASE_CONNECTORS.has(t) && i < tokens.length - 1 ? i : idx),
    -1,
  );
  if (lastLower >= 0) tokens = tokens.slice(lastLower + 1);

  // "Hailey Bieber-Backed Cymbiotika", "Irish Co-Founded Fenergo" → text after the last "-backed"-style token.
  const lastQualifier = tokens.reduce(
    (idx, t, i) => (/-(based|native|first|backed|founded|led|owned|focused|powered|funded)$/i.test(t) && i < tokens.length - 1 ? i : idx),
    -1,
  );
  if (lastQualifier >= 0) tokens = tokens.slice(lastQualifier + 1);

  // "Physical AI Underwriting Platform Cenotian" → text after the last head noun (never leaving a generic word).
  const lastHead = tokens.reduce(
    (idx, t, i) => (i >= 1 && i < tokens.length - 1 && HEAD_NOUNS.has(t.toLowerCase()) && /^[\p{Lu}\p{N}]/u.test(tokens[i + 1]) ? i : idx),
    -1,
  );
  if (lastHead >= 0 && !isGenericRemainder(tokens.slice(lastHead + 1)) && !isPlaceName(tokens.slice(lastHead + 1).join(' '))) {
    tokens = tokens.slice(lastHead + 1);
  }

  // Title-cased descriptors: "AI Chipmaker Axelera", "Bulgarian Firm Tiger Technology" — but keep "Rival Security".
  while (
    tokens.length > 1 &&
    (DESCRIPTORS.has(tokens[0].toLowerCase()) || /-(based|native|first|backed)$/i.test(tokens[0])) &&
    !isGenericRemainder(tokens.slice(1))
  ) {
    tokens = tokens.slice(1);
  }
  while (tokens.length > 1 && TRAILING_NOISE.has(tokens[tokens.length - 1].toLowerCase())) {
    tokens = tokens.slice(0, -1);
  }
  // "Kepler Series D raises …" → "Kepler".
  const roundAt = tokens.findIndex((t, i) => i >= 1 && /^(?:series|seed|pre-seed)$/i.test(t));
  if (roundAt >= 1 && tokens.slice(roundAt + 1).every((t) => /^[a-h]\d?\+?$|^round$|^funding$/i.test(t))) tokens = tokens.slice(0, roundAt);

  return tokens
    .join(' ')
    .replace(/,?\s+(inc|inc\.|llc|ltd|ltd\.|limited|corp|corp\.|corporation|gmbh|plc|pbc|s\.a\.|ag)$/i, '')
    .replace(/[,.:;]+$/, '')
    .trim();
}

/** "Kenya", "Singapore", "Bengaluru": a place on its own (exact match) is never a company name ("KCB Bank Kenya"). */
const PLACE_NAMES = new Set(
  COUNTRIES.flatMap((c) => [c.name, ...c.aliases, ...c.cities]).map((p) => p.toLowerCase()).filter((p) => p.length > 3),
);
function isPlaceName(text: string): boolean {
  return PLACE_NAMES.has(text.trim().toLowerCase());
}

function isGenericRemainder(tokens: string[]): boolean {
  return tokens.length === 1 && (GENERIC_SINGLE.has(tokens[0].toLowerCase()) || GENERIC_NAMES.has(tokens[0].toLowerCase()));
}

/** Reject spans that are clearly not a company name. */
export function isPlausibleCompanyName(name: string, opts: { allowLowercase?: boolean } = {}): boolean {
  const n = name.trim();
  if (opts.allowLowercase && /^[a-z][a-z0-9.-]{1,30}$/.test(n)) return true;
  if (n.length < 2 || n.length > 60) return false;
  const words = n.split(/\s+/);
  if (words.length > 5) return false;
  if (GENERIC_NAMES.has(n.toLowerCase())) return false;
  if (words.length === 1 && GENERIC_SINGLE.has(n.toLowerCase())) return false;
  if (LEADING_STOPWORDS.has(words[0].toLowerCase())) return false;
  if (!/^[\p{Lu}\p{N}]/u.test(n) && !/^[a-z][a-z0-9]*[A-Z.]/.test(n)) return false; // allow "dbt", "x.ai"-style only with inner caps/dots
  // "8090" is a company; "2026" or "42" are not.
  if (/^\d+$/.test(n) && (n.length < 3 || /^(19|20)\d\d$/.test(n))) return false;
  if (/[?!"|:]|\s[–—-]\s/.test(n)) return false;
  if (INSTITUTION_SUFFIX.test(n) || INSTITUTION_PREFIX.test(n)) return false;
  if (/\b(fund|funds)\b/i.test(n)) return false;
  if (isPlaceName(n)) return false;
  // A description, not a name: "Muscat Trade Finance Startup", "Bangalore Fintech Firm".
  if (words.length > 1 && /^(?:startup|start-up|company|firm|unicorn|scaleup|scale-up)$/i.test(words[words.length - 1])) return false;
  // Lowercase non-connector words inside a name mean we captured a phrase, not a name.
  if (words.slice(1).some((w) => /^[a-z]/.test(w) && !LOWERCASE_CONNECTORS.has(w) && !/^[a-z]+\.[a-z]+$/.test(w))) {
    return false;
  }
  return true;
}

// ---------------------------------------------------------------------------
// Amounts & rounds
// ---------------------------------------------------------------------------

/** Rough FX to USD; amounts are for ranking, not accounting. */
const FX_TO_USD: Record<Currency, number> = { EUR: 1.08, GBP: 1.27, INR: 0.012, SGD: 0.74, AUD: 0.65, CAD: 0.73 };
export type Currency = 'EUR' | 'GBP' | 'INR' | 'SGD' | 'AUD' | 'CAD';

/** Number with optional thousands separators ("3,000") or a decimal comma ("1,5"). */
const NUM = String.raw`\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:[.,]\d+)?`;
const SYMBOL = String.raw`US\$|\b[CAS]\$|\$|€|£|₹|\bRs\.?\s?|\bINR\s?`;
const AMOUNT_RE = new RegExp(
  String.raw`(?:(${SYMBOL})\s?(${NUM})\s?(billion|million|thousand|crores?|cr|lakhs?|bn|mn|mln|b|m|k)?\b|(${NUM})\s?(billion|million|crores?|lakhs?|bn|mn|mln|m|b)\s+(dollars?|euros?|pounds?|rupees?|usd|eur|gbp|inr)\b)`,
  'i',
);
/** True when text starts with a money amount ("$5M", "€20M", "Rs 300 crore", "1.2 Billion Dollar"). */
const STARTS_WITH_MONEY = new RegExp(String.raw`^(?:${SYMBOL})\s?\d|^\d`, 'i');

/** "1 Point 2 Billion" → "1.2 Billion" (spelled-out decimals in some headlines). */
function normalizeNumbers(text: string): string {
  return text.replace(/(\d+)\s+point\s+(\d+)/gi, '$1.$2');
}

export interface ParsedAmount {
  amountUsd: number;
  currency?: Currency;
}

function currencyOf(symbol: string, word: string): Currency | undefined {
  const s = symbol.trim().toUpperCase().replace(/\.$/, '');
  if (s === '€' || word.startsWith('eur')) return 'EUR';
  if (s === '£' || word.startsWith('pound') || word === 'gbp') return 'GBP';
  if (s === '₹' || s === 'RS' || s === 'INR' || word.startsWith('rupee') || word === 'inr') return 'INR';
  if (s === 'S$') return 'SGD';
  if (s === 'A$') return 'AUD';
  if (s === 'C$') return 'CAD';
  return undefined;
}

/** Parse "$57.5M", "$1B", "$430 million", "€20M", "2 mln pounds", "Rs 3,000 crore", "S$50 million" → USD (rough FX). */
export function parseAmount(text: string): ParsedAmount | null {
  const m = normalizeNumbers(normalizeQuotes(text)).match(AMOUNT_RE);
  if (!m) return null;
  const symbol = m[1] ?? '';
  const rawNumber = m[2] ?? m[4] ?? '';
  const numberText = /,\d{3}(?:\D|$)/.test(rawNumber) ? rawNumber.replace(/,/g, '') : rawNumber.replace(',', '.');
  const unitText = (m[3] ?? m[5] ?? '').toLowerCase();
  const currencyWord = (m[6] ?? '').toLowerCase();
  const value = Number(numberText);
  if (!Number.isFinite(value) || value <= 0) return null;

  const multiplier = unitText.startsWith('cr')
    ? 1e7
    : unitText.startsWith('lakh')
      ? 1e5
      : unitText.startsWith('b')
        ? 1e9
        : unitText.startsWith('m')
          ? 1e6
          : unitText.startsWith('k') || unitText === 'thousand'
            ? 1e3
            : 1;
  // A bare "$5" with no unit is never a funding round.
  if (multiplier === 1) return null;

  const currency = currencyOf(symbol, currencyWord);
  const fx = currency ? FX_TO_USD[currency] : 1;
  return { amountUsd: Math.round(value * multiplier * fx), ...(currency ? { currency } : {}) };
}

const ROUND_RE = /\b(pre-seed|seed|series [a-h]\d?\+?|ipo|growth round|bridge round|angel round)\b/i;

export function parseRoundLabel(text: string): string | undefined {
  const m = text.match(ROUND_RE);
  if (!m) return undefined;
  const raw = m[1].toLowerCase();
  if (raw === 'ipo') return 'IPO';
  if (raw === 'pre-seed') return 'Pre-seed';
  if (raw === 'seed') return 'Seed';
  if (raw.startsWith('series')) return `Series ${raw.slice(7).toUpperCase()}`;
  return raw.charAt(0).toUpperCase() + raw.slice(1);
}

// ---------------------------------------------------------------------------
// Patterns
// ---------------------------------------------------------------------------

const FUNDING_VERB =
  /^(.+?)\s+(?:raises|raised|has raised|have raised|is raising|secures|secured|lands|landed|closes|closed|bags|nabs|snags|announces|completes|completed|gets|picks up|pulls in|scores)\s+(?:(?:a|an|its|record|record-breaking|new|fresh|another|additional|over|nearly|about|around|roughly|almost|up to|more than|massive|huge|whopping|mega|big|hefty|staggering|eye-popping|initial|oversubscribed)\s+){0,2}(.*)$/i;
const BARE_ROUND = /^(.+?)\s+(?:[$€£]\s?\d+(?:\.\d+)?\s?(?:B|M|bn|mn|billion|million)|\d+(?:\.\d+)?\s?(?:B|M))\s+(?:pre-seed|seed|series [a-h])\b/i;
const POSSESSIVE_ROUND = /^(.+?)'s\s+(?:[$€£]\s?\d+(?:\.\d+)?\s?(?:B|M|bn|mn|billion|million)\s+)?(?:pre-seed|seed|series [a-h])\b/i;
const AMOUNT_FOR = /^[$€£]\s?\d+(?:\.\d+)?\s?(?:B|M|bn|mn|billion|million)\s+(?:pre-seed|seed|series [a-h])(?:\s+round|\s+funding)?\s+for\s+(.+)$/i;
const HIRING = /^(.+?)(?:\s*\((YC\s+[A-Z]+\d{2})\))?\s+(?:is|are)\s+hiring\b/i;
/** "Mixhalo acquired by DeepL": the buyer is the second name. */
const ACQUIRED_BY = /^(.+?)\s+(?:is\s+|was\s+|has been\s+|to be\s+|gets\s+|agrees to be\s+)?(?:acquired|bought|snapped up)\s+by\s+(.+?)(?:\s+(?:for|in|to|from|amid|as)\b.*|,.*|\s[–—-]\s.*)?$/i;
const ACQUISITION = /^(.+?)\s+(?:(?:plans|agrees|moves|is set|set|looks|seeks|will|reportedly|has agreed)\s+)?(?:acquires|acquired|to acquire|acquire|buys|bought|to buy|will buy|has acquired|snaps up)\s+(?!by\b)(.+?)(?:\s+(?:for|in|to|from|amid|as)\b.*|,.*|\s[–—-]\s.*)?$/i;
const LEADERSHIP_VERB = /^(.+?)\s+(?:appoints|appointed|names|named|hires|hired|taps|tapped|welcomes|promotes|promoted|adds)\s+(.+)$/i;
const LEADERSHIP_ROLE =
  /\b(CEO|CTO|CFO|COO|CMO|CIO|CPO|CRO|CSO|CDO|CHRO|CISO|CAIO|CCO|CLO|chief [a-z]+(?: [a-z]+){0,2} officer|chief executive|(?:S?VP|EVP|vice president|head|global head|managing director|general manager|country manager|director),? (?:of )?(?:engineering|product|sales|marketing|finance|operations|technology|AI|data|people|HR|growth|design|research|clinical operations|nursing|manufacturing|supply chain|legal|strategy|[A-Z][a-z]+)|managing director|general manager|country manager|president|chairman|chairwoman)\b/i;
const ROLE_WORD = /^(?:chief|head|vp|svp|evp|vice|president|director|managing|general|new|former|ex|its|a|an|the|interim|acting|co-founder|founder|veteran|exec|executive|ceo|cto|cfo|coo|cmo|cio|cpo|cro)$/i;

const NOT_NAME_WORD =
  /^(?:former|ex|executive|exec|officer|chief|head|vice|president|director|manager|veteran|pioneer|founder|co-founder|ceo|cto|cfo|coo|cmo|cio|cpo|new|the|of|and|team|board|group|inc|ltd|llc|company|technology|technologies|global|ai)$/i;

/** True for a plausible person's name: 2–4 capitalised words, no role or company words ("Former Schwab Executive" → false). */
export function isPersonName(name: string): boolean {
  const words = name.trim().split(/\s+/);
  if (words.length < 2 || words.length > 4) return false;
  return words.every((w) => /^\p{Lu}[\p{L}'.-]*$/u.test(w) && !NOT_NAME_WORD.test(w.replace(/[.,]/g, '')) && !/\d/.test(w));
}

/**
 * Industry stated by the words that introduce the company: "Cybersecurity unicorn Aikido" → Security,
 * "Hospital chain Manipal" → Healthcare providers. Null when the prefix names no industry.
 */
export function headlineIndustry(title: string, companyName: string): Industry | null {
  const t = normalizeQuotes(title);
  const at = t.toLowerCase().indexOf(companyName.toLowerCase());
  if (at <= 0) return null;
  const prefix = t.slice(0, at);
  const words = prefix.slice(prefix.lastIndexOf(': ') + 1).toLowerCase().replace(/[^\p{L}\p{N}&\s-]/gu, ' ').split(/\s+/).filter(Boolean);
  if (words.length === 0 || words.length > 8) return null;
  for (let i = 0; i < words.length; i++) {
    const pair = i + 1 < words.length ? normalizeIndustry(`${words[i]} ${words[i + 1]}`) : null;
    const found = pair ?? normalizeIndustry(words[i]) ?? normalizeIndustry(words[i].replace(/s$/, ''));
    if (found && found !== 'Other') return found;
  }
  return null;
}

/** "Jane Smith as CTO", "Tan Su Shan to lead …" → "Jane Smith"; null when no named person leads the clause. */
function personIn(clause: string): string | null {
  const m = clause.match(/^((?:\p{Lu}[\p{L}'.-]+)(?:\s+\p{Lu}[\p{L}'.-]+){1,3})\s+(?:as|to|its|new)\b/u);
  if (!m) return null;
  const words = m[1].split(/\s+/);
  if (words.some((w) => ROLE_WORD.test(w) || LEADERSHIP_ROLE.test(w)) || !isPersonName(m[1])) return null;
  return m[1];
}

/** "Infosys to hire 20,000 freshers", "Amazon to create 1,500 jobs in Ireland", "Acme hires 300 engineers in Bengaluru". */
const HIRE_PLAN =
  /^(.+?)\s+(?:to hire|will hire|plans to hire|aims to hire|set to hire|is hiring|hiring|hires|to recruit|will recruit|recruits|to add|will add|adds|to create|will create|creates|plans to create|set to create)\s+(?:up to |about |over |more than |nearly |around |another |an additional |some )?(\d[\d,]*(?:\.\d+)?k?)\s+(?:new\s+)?(?:[\p{L}-]+\s+){0,2}?(jobs|roles|positions|people|staff|employees|workers|engineers|developers|freshers|graduates|nurses|doctors|teachers|professionals|specialists|hires|technicians|drivers|associates|agents|scientists|researchers|analysts|bankers|employees)\b(.*)$/iu;

function parseJobs(text: string): number {
  const t = text.replace(/,/g, '').toLowerCase();
  return t.endsWith('k') ? Math.round(Number(t.slice(0, -1)) * 1000) : Math.round(Number(t));
}

function placeAfter(rest: string): string | undefined {
  const m = rest.match(/\b(?:in|at|across)\s+(?:the\s+)?(\p{Lu}[\p{L}.'-]*(?:\s+\p{Lu}[\p{L}.'-]*){0,3})/u);
  return m ? m[1] : undefined;
}
const HN_LAUNCH = /^(Launch|Show) HN:\s*(.+)$/i;
const DISCUSSION_PREFIX = /^(Ask|Tell|Poll|Ask HR) HN\b|^Ask HN:/i;

function splitLaunchTitle(rest: string, kind: 'Launch' | 'Show'): { name: string; batch?: string } | null {
  const batchMatch = rest.match(/\((YC\s+[A-Z]+\d{2})\)/i);
  const batch = batchMatch ? batchMatch[1].replace(/\s+/, ' ').toUpperCase() : undefined;
  if (batchMatch && batchMatch.index !== undefined) {
    return { name: rest.slice(0, batchMatch.index).trim(), batch };
  }
  const withoutBatch = rest;
  // Launch HN always uses a dash separator; Show HN also uses ", a ..." or ": ...".
  const separators = kind === 'Launch' ? /\s[–—-]\s/ : /\s[–—-]\s|,\s|:\s/;
  const parts = withoutBatch.split(separators);
  if (parts.length < 2 && !batch) return null;
  const name = parts[0].trim();
  if (kind === 'Show' && name.split(/\s+/).length > 3) return null;
  return { name, batch };
}

type Partial0 = Omit<ExtractedSignal, 'companyName' | 'confidence'>;

/** Investment vehicles: "LoftyInc Capital raises $60M to help African startups", "Acme Ventures closes Fund III". */
const FUND_NAME = /\b(ventures|venture partners|vc|capital partners|investments?|asset management|private equity|angels|accelerator|incubator)$/i;
const MAYBE_FUND_NAME = /\b(capital|partners|management|equity|holdings)$/i;
/** Text that says the money is a fund being raised, whatever the raiser is called. */
const FUND_RAISE =
  /\bfunds?\s+(?:[IVX]+|\d+)\b|\b(?:new|debut|first|second|third|fourth|fifth|maiden|venture|growth|seed|early-stage|late-stage|infrastructure|opportunity|opportunities|flagship|continuation|climate|impact|buyout|credit|secondaries)\s+funds?\b|\bfor (?:its |a |new |the )?(?:[\w-]+\s){0,3}funds?\b|\bacross (?:\w+\s){0,2}funds\b/i;
const FUND_CONTEXT = /\bfund\b|\bfunds\b|\bfund [ivx]+\b|to (?:help|back|invest in|support) .*\b(startups|founders|companies|entrepreneurs)\b|\bfor startups\b|\bportfolio\b|\blps?\b|\bvehicle\b/i;

function finalize(rawName: string, partial: Partial0, baseConfidence: number): ExtractedSignal | null {
  const companyName = cleanCompanyName(rawName);
  if (!isPlausibleCompanyName(companyName, { allowLowercase: Boolean(partial.batch) })) return null;
  let confidence = baseConfidence;
  const words = companyName.split(/\s+/).length;
  if (words >= 4) confidence *= 0.8;
  // A long descriptive prefix was stripped: the name is probably right but deserves a second look.
  const rawWords = normalizeQuotes(rawName).replace(/\([^)]*\)/g, ' ').trim().split(/\s+/).length;
  if (rawWords - words >= 3) confidence *= 0.9;
  if (MAYBE_FUND_NAME.test(companyName)) confidence *= 0.6;
  return { companyName, ...partial, confidence: round2(confidence) };
}

function round2(n: number): number {
  return Math.round(Math.max(0, Math.min(1, n)) * 100) / 100;
}

function fundingFields(text: string): Partial0 {
  const amount = parseAmount(text);
  const round = parseRoundLabel(text);
  return {
    kind: 'funding',
    amountUsd: amount?.amountUsd ?? null,
    ...(round ? { roundLabel: round } : {}),
    ...(amount?.currency ? { currency: amount.currency } : {}),
  };
}

function extractFunding(title: string): ExtractedSignal | null {
  const m = normalizeNumbers(title).match(FUNDING_VERB);
  if (m) {
    const after = m[2];
    const amount = parseAmount(after);
    const round = parseRoundLabel(after);
    // "Raises prices", "raises concerns", "raises guidance" carry neither an amount nor a round.
    const startsWithMoneyOrRound = STARTS_WITH_MONEY.test(after.trim()) || /^(?:pre-seed|seed|series [a-h]|ipo)\b/i.test(after.trim());
    if ((amount || round) && startsWithMoneyOrRound) {
      // "secures $462M order / contract" is new business, not funding.
      if (!round && /^\S+(?:\s+\S+){0,4}?\s+(?:orders?|contracts?|deals? (?:with|from|to)|tender|purchase order)\b/i.test(after)) {
        return finalize(m[1], { kind: 'growth', amountUsd: amount?.amountUsd ?? null }, 0.75);
      }
      return finalize(m[1], fundingFields(after), amount && round ? 0.95 : amount ? 0.9 : 0.85);
    }
  }
  for (const re of [POSSESSIVE_ROUND, AMOUNT_FOR]) {
    const m2 = title.match(re);
    // Only when the possessive/for-clause is the whole subject ("Modal's Series C"), not mid-sentence.
    if (!m2 || m2[1].trim().split(/\s+/).length > 3) continue;
    const found = finalize(m2[1], fundingFields(title), 0.8);
    if (found) return found;
  }
  const bare = title.match(BARE_ROUND);
  if (bare) {
    const fields = fundingFields(title);
    if (fields.amountUsd === null) {
      const retry = parseAmount(`$${title.slice(bare[1].length).trim()}`);
      if (retry) fields.amountUsd = retry.amountUsd;
    }
    return finalize(bare[1], fields, 0.8);
  }
  return null;
}

const FACILITY = String.raw`(?:offices?|hubs?|headquarters|hq|r&d (?:centre|center|hub)s?|engineering (?:centre|center|hub)s?|tech (?:centre|center|hub)s?|innovation (?:centre|center|hub)s?|centres?|centers?|campus(?:es)?|plants?|factory|factories|facility|facilities|clinics?|hospitals?|stores?|flagship store|outlets?|branch(?:es)?|warehouses?|distribution cent(?:re|er)s?|fulfil?lment cent(?:re|er)s?|data cent(?:re|er)s?|labs?|laborator(?:y|ies)|schools?|restaurants?|hotels?|mills?|refinery|gigafactory)`;
/** "opens / to build …" allow any short modifier ("2,000-bed hospital", "$1 billion manufacturing plant"). */
const EXPANSION_OPEN = new RegExp(
  String.raw`^(.+?)\s+(?:opens|opened|to open|will open|plans to open|set to open|builds|to build|will build|sets up|to set up|will set up|inaugurates|unveils new)\s+(?:[\w$€£₹.,&'-]+\s+){0,4}?${FACILITY}\s+in\s+(.+)$`,
  'i',
);
/** "launches / announces …" only with plain modifiers, so "launches AI tools for clinics in India" is not an office. */
const EXPANSION_ANNOUNCE = new RegExp(
  String.raw`^(.+?)\s+(?:launches|unveils|plans|announces)\s+(?:(?:a|an|its|first|new|second|third|largest|regional|global|european|asian|us|u\.s\.)\s+){0,3}${FACILITY}\s+in\s+(.+)$`,
  'i',
);
const EXPANSION_MOVE =
  /^(.+?)\s+(?:expands|to expand|will expand|moves|relocates)\s+(?:its\s+(?:headquarters|hq|operations)\s+)?(?:to|into|in)\s+(.+)$/i;

function extractExpansion(title: string): ExtractedSignal | null {
  const m = title.match(EXPANSION_OPEN) ?? title.match(EXPANSION_ANNOUNCE) ?? title.match(EXPANSION_MOVE);
  if (!m) return null;
  const place = m[2]
    .replace(/\s+(?:to|as|with|amid|after|for|in a|in an|in bid|following)\b.*$/i, '')
    .replace(/[,.;:].*$/, '')
    .replace(/^the\s+/i, '')
    .trim();
  // The place must look like a proper noun ("Singapore", "New York", "UK"), not "new markets".
  if (!place || !/^\p{Lu}/u.test(place) || place.split(/\s+/).length > 4) return null;
  // Only a recognised place: "expands into PC gaming" or "to Five Sites" is not a location.
  if (!normalizeCountry(place) && !cityToCountry(place)) return null;
  const jobs = m[2].match(/\b(?:hire|create|add)\s+(?:up to |about |over |more than |nearly |around )?(\d[\d,]*k?)\s/i);
  const count = jobs ? parseJobs(jobs[1]) : 0;
  return finalize(m[1], { kind: 'expansion', amountUsd: null, location: place, ...(count >= 5 ? { jobs: count } : {}) }, 0.8);
}

/**
 * Roundups and listicles name several companies or file the story under a topic:
 * "Performance marketing people: Dentsu names …", "Funding roundup: …", "Acme raises $5M, Beta hires a CTO".
 */
const ROUNDUP_PREFIX =
  /\b(people|moves|roundup|round-up|round up|deals|digest|briefing|newsletter|weekly|daily|this week|week in|top \d+|\d+ startups|startups to watch|funding news|recap|wrap|movers|appointments)\b/i;
const MULTI_COMPANY =
  /(?:,|;|\band\b|&)\s+\p{Lu}[\p{L}\p{N}&.'-]*(?:\s+\p{Lu}[\p{L}\p{N}&.'-]*){0,2}\s+(?:raises|raised|names|appoints|hires|taps|acquires|secures|lands|closes|bags|launches|opens)\b/u;

function isRoundup(title: string): boolean {
  if (MULTI_COMPANY.test(title)) return true;
  const colon = title.indexOf(': ');
  if (colon < 0) return false;
  const prefix = title.slice(0, colon);
  if (/^(Launch|Show|Ask|Tell) HN$/i.test(prefix)) return false;
  // A long topic phrase in lower case ("Performance marketing people") rather than a name ("Modal's Series C").
  const words = prefix.trim().split(/\s+/);
  return ROUNDUP_PREFIX.test(prefix) || (words.length >= 3 && words.slice(1).some((w) => /^[a-z]/.test(w) && !LOWERCASE_CONNECTORS.has(w)));
}

function extractOne(title: string): ExtractedSignal | null {
  const launch = title.match(HN_LAUNCH);
  if (launch) {
    const kind = launch[1].toLowerCase() === 'launch' ? 'Launch' : 'Show';
    const parts = splitLaunchTitle(launch[2], kind);
    if (!parts) return null;
    // Show HN is often a side project; Launch HN is a YC company.
    const base = parts.batch ? 0.95 : kind === 'Launch' ? 0.85 : 0.55;
    return finalize(parts.name, { kind: 'launch', amountUsd: null, ...(parts.batch ? { batch: parts.batch } : {}) }, base);
  }

  const hiring = title.match(HIRING);
  if (hiring) {
    const batch = hiring[2]?.replace(/\s+/, ' ').toUpperCase();
    return finalize(hiring[1], { kind: 'hiring', amountUsd: null, ...(batch ? { batch } : {}) }, batch ? 0.95 : 0.85);
  }

  const funding = extractFunding(title);
  if (funding) return funding;

  const expansion = extractExpansion(title);
  if (expansion) return expansion;

  const plan = title.match(HIRE_PLAN);
  if (plan) {
    const jobs = parseJobs(plan[2]);
    const location = placeAfter(plan[4]);
    if (jobs >= 5) return finalize(plan[1], { kind: 'hiring', amountUsd: null, jobs, ...(location ? { location } : {}) }, 0.85);
  }

  const leadership = title.match(LEADERSHIP_VERB);
  if (leadership) {
    const role = leadership[2].match(LEADERSHIP_ROLE);
    if (role) {
      const person = personIn(leadership[2]);
      return finalize(leadership[1], { kind: 'leadership', amountUsd: null, role: role[1], ...(person ? { person } : {}) }, 0.85);
    }
  }

  const acquiredBy = title.match(ACQUIRED_BY);
  if (acquiredBy) {
    const target = cleanCompanyName(acquiredBy[1]);
    return finalize(acquiredBy[2], { kind: 'growth', amountUsd: null, ...(isPlausibleCompanyName(target) ? { target } : {}) }, 0.8);
  }
  const acquisition = title.match(ACQUISITION);
  if (acquisition) {
    const target = cleanCompanyName(acquisition[2]);
    // "Grab acquires Indonesian taxi operator": the buyer is still growing; the target is just unnamed.
    if (!isPlausibleCompanyName(target)) return finalize(acquisition[1], { kind: 'growth', amountUsd: null }, 0.7);
    return finalize(acquisition[1], { kind: 'growth', amountUsd: null, target }, 0.8);
  }
  return null;
}

/**
 * Parse a headline into a company signal, or null when it is not one.
 * Handles "X raises $57.5M Series B", "Launch HN: X (YC W25) – …", "X (YC S24) is hiring",
 * "X acquires Y", "X names Jane Doe as CTO", "X opens office in Singapore", publisher suffixes
 * and "A | B" digests. Rejects roundups, listicles and investment funds raising money.
 */
export function extractSignal(rawTitle: string): ExtractedSignal | null {
  const title = normalizeQuotes(rawTitle).replace(/\s+/g, ' ').trim();
  if (!title || DISCUSSION_PREFIX.test(title)) return null;

  // Digest headlines "A raises $X | B raises $Y": use the first story only.
  const segments = title.split(' | ');
  const firstSegment = segments[0];
  if (isRoundup(firstSegment)) return null;

  let found = extractOne(firstSegment);
  if (!found) {
    // "Exclusive: Acme raises $5M" → retry after a short colon prefix (long topic prefixes were rejected above).
    const colon = firstSegment.lastIndexOf(': ');
    if (colon > 0 && !HN_LAUNCH.test(firstSegment)) {
      const retry = extractOne(firstSegment.slice(colon + 2));
      if (retry) found = { ...retry, confidence: round2(retry.confidence * 0.8) };
    }
  }
  if (!found) return null;
  if (isFundVehicle(found, firstSegment)) return null;
  if (segments.length > 1) found = { ...found, confidence: round2(found.confidence * 0.9) };
  return withBatch(found, firstSegment);
}

function isFundVehicle(s: ExtractedSignal, title: string): boolean {
  if (s.kind !== 'funding') return false;
  if (FUND_NAME.test(s.companyName) || FUND_RAISE.test(title)) return true;
  return MAYBE_FUND_NAME.test(s.companyName) && FUND_CONTEXT.test(title);
}

function withBatch(signal: ExtractedSignal, title: string): ExtractedSignal {
  if (signal.batch) return signal;
  const m = title.match(/\((?:YC\s+)?([WSFPX]\d{2})\)/);
  return m ? { ...signal, batch: `YC ${m[1]}`, confidence: Math.max(signal.confidence, 0.9) } : signal;
}

const MAYBE_MONEY = /[$€£]\s?\d|\b\d+(?:\.\d+)?\s?(?:million|billion|bn|mn)\b/i;
const MAYBE_WORDS =
  /\b(?:valuation|valued|series [a-h]|seed round|pre-seed|funding|fundrais\w*|raises?|raising|investment|invests?|backs|acqui(?:res?|red|ring|sition)|buys|bought|merger|joins|joining|welcom(?:es|ing)|opens|expands?|expanding|expansion|subsidiary|headquarters|hq|campus|facility|factory|plant|shipyard|data cent(?:er|re)|office|appoints?|appointed|names|named|hires?|hired|hiring|taps|promotes|chief|ceo|cto|cfo|coo|head of|vice president|vp|jobs)\b/i;

/**
 * Loose check for headlines the rules could not read but that might still report a signal ("Cognition AI
 * valued at $48bn after $2bn Series E", "Ketan Khatri Joins Baseten as Head of Compute"). These go to the
 * AI model instead of being dropped. It errs towards yes; the model and its checks decide.
 */
export function mightBeSignal(rawTitle: string): boolean {
  const title = normalizeQuotes(rawTitle);
  if (DISCUSSION_PREFIX.test(title)) return false;
  return MAYBE_MONEY.test(title) || MAYBE_WORDS.test(title);
}

/** Strip a trailing " - Publisher" that Google News appends to every headline. */
export function stripPublisherSuffix(title: string): string {
  return title.replace(/\s+[-–—]\s+[^-–—]{2,60}$/, '').trim();
}

// ---------------------------------------------------------------------------
// Helpers shared by sources and matching
// ---------------------------------------------------------------------------

export function slugify(name: string): string {
  return name
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/,?\s+(inc|llc|ltd|limited|corp|corporation|co|gmbh|plc|pbc|s\.a|ag|bv|oy|ab)\.?$/i, '')
    .replace(/\.(com|dev|io|ai|co|app|so|sh|xyz|tech)$/, '')
    .replace(/[^a-z0-9]+/g, '')
    .slice(0, 80);
}

const NON_COMPANY_HOSTS = [
  'github.com', 'gitlab.com', 'news.ycombinator.com', 'twitter.com', 'x.com', 'youtube.com', 'youtu.be',
  'medium.com', 'substack.com', 'linkedin.com', 'techcrunch.com', 'bloomberg.com', 'reuters.com',
  'news.google.com', 'producthunt.com', 'apps.apple.com', 'play.google.com', 'sec.gov', 'docs.google.com',
  'ycombinator.com', 'workatastartup.com', 'lever.co', 'greenhouse.io', 'ashbyhq.com', 'workable.com',
  'wellfound.com', 'angel.co', 'notion.site', 'vercel.app', 'netlify.app', 'github.io', 'herokuapp.com', 'pages.dev', 'wikipedia.org',
];

/** Registrable-ish host of a URL ("https://www.lancedb.com/blog" → "lancedb.com"), or null for hosting/news sites. */
export function companyDomainFromUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  let host: string;
  try {
    host = new URL(url.startsWith('http') ? url : `https://${url}`).hostname.toLowerCase();
  } catch {
    return null;
  }
  host = host.replace(/^www\./, '');
  if (!host.includes('.')) return null;
  if (NON_COMPANY_HOSTS.some((h) => host === h || host.endsWith(`.${h}`))) return null;
  return host;
}

/**
 * True when a domain plausibly belongs to the named company: its main label and the
 * company slug contain one another (pumpup.com ↔ "Pump Up"). Rejects job boards,
 * personal blogs and publishers linked from a headline (jobs.dover.com ↔ "Autostep").
 */
export function domainMatchesCompany(domain: string, companyName: string): boolean {
  const parts = domain.toLowerCase().split('.').filter(Boolean);
  if (parts.length < 2) return false;
  const secondLevelIsSuffix = parts.length > 2 && parts[parts.length - 2].length <= 3;
  const label = parts[parts.length - (secondLevelIsSuffix ? 3 : 2)].replace(/[^a-z0-9]/g, '');
  const slug = slugify(companyName).replace(/[^a-z0-9]/g, '');
  if (label.length < 3 || slug.length < 3) return false;
  return label.includes(slug) || slug.includes(label);
}

const KIND_BASE: Record<SignalKind, number> = {
  funding: 62,
  hiring: 60,
  launch: 48,
  growth: 50,
  leadership: 50,
  engineering: 42,
  expansion: 56,
};

export interface StrengthInput {
  kind: SignalKind;
  amountUsd: number | null;
  ageHours: number;
  /** Source-specific engagement normalised to 0–1 (HN points, GitHub stars). */
  sourceScore?: number;
}

/** 0–100. Kind baseline + funding size (log scale) + engagement, decayed by age (half-life 14 days, floor 40%). */
export function signalStrength({ kind, amountUsd, ageHours, sourceScore = 0 }: StrengthInput): number {
  let raw = KIND_BASE[kind];
  if (amountUsd && amountUsd >= 1e5) {
    raw += Math.max(0, Math.min(30, 8 + 7 * Math.log10(amountUsd / 1e6)));
  }
  raw += 10 * Math.max(0, Math.min(1, sourceScore));
  const age = Math.max(0, ageHours);
  const decay = Math.pow(0.5, age / (24 * 14));
  const value = raw * (0.4 + 0.6 * decay);
  return Math.max(0, Math.min(100, Math.round(value)));
}

/** "$57.5M", "$1.2B", "$950K". */
export function formatUsd(amount: number): string {
  if (amount >= 1e9) return `$${trimNumber(amount / 1e9)}B`;
  if (amount >= 1e6) return `$${trimNumber(amount / 1e6)}M`;
  if (amount >= 1e3) return `$${trimNumber(amount / 1e3)}K`;
  return `$${amount}`;
}

function trimNumber(n: number): string {
  return n >= 100 ? Math.round(n).toString() : (Math.round(n * 10) / 10).toString();
}

/**
 * Where the headline says the company is from, read only from the words before its name:
 * "Danish Legora raises…" → DK, "Bengaluru-based Zepto…" → IN / Bengaluru, "Canada's Kepler…" → CA.
 * Never guesses: returns null when the prefix names no place.
 */
export function headlineLocation(title: string, companyName: string): { country: string; city: string } | null {
  const t = normalizeQuotes(title);
  const at = t.toLowerCase().indexOf(companyName.toLowerCase());
  if (at <= 0) return null;
  const beforeName = t.slice(0, at);
  // Only the clause that introduces the company ("Exclusive: Danish Legora" → "Danish").
  const prefix = beforeName.slice(beforeName.lastIndexOf(': ') + 1).trim();
  if (!prefix || prefix.split(/\s+/).length > 7) return null;
  const based = prefix.match(/([\p{L} .'-]+?)-(?:based|headquartered|born)\b/u);
  const placeText = based ? based[1].split(/\s+/).slice(-3).join(' ') : prefix.replace(/'s$/i, '');
  const country = normalizeCountry(placeText);
  if (!country) return null;
  const city = based ? cityFromLocation(placeText) : '';
  return { country, city };
}
