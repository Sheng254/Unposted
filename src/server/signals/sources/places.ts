/**
 * Deterministic place resolver for headlines and job locations, shared by the signal sources and the
 * job-board sync. The vocabulary (countries, aliases, cities) comes from src/lib/taxonomy.ts; this module adds
 * headline-aware matching (case-sensitive, "City, ST" forms, "Berlin-based …" framing).
 * Pure: no I/O. Unknown places resolve to nothing rather than to a guess.
 */
import { COUNTRIES, countryName as taxonomyCountryName, normalizeCountry } from '@/lib/taxonomy';

/** US state abbreviations → names, for "Austin, TX" mentions and SEC `stateOrCountry` codes. */
export const US_STATES: Record<string, string> = {
  AL: 'Alabama', AK: 'Alaska', AZ: 'Arizona', AR: 'Arkansas', CA: 'California', CO: 'Colorado', CT: 'Connecticut',
  DE: 'Delaware', DC: 'District of Columbia', FL: 'Florida', GA: 'Georgia', HI: 'Hawaii', ID: 'Idaho', IL: 'Illinois',
  IN: 'Indiana', IA: 'Iowa', KS: 'Kansas', KY: 'Kentucky', LA: 'Louisiana', ME: 'Maine', MD: 'Maryland',
  MA: 'Massachusetts', MI: 'Michigan', MN: 'Minnesota', MS: 'Mississippi', MO: 'Missouri', MT: 'Montana',
  NE: 'Nebraska', NV: 'Nevada', NH: 'New Hampshire', NJ: 'New Jersey', NM: 'New Mexico', NY: 'New York',
  NC: 'North Carolina', ND: 'North Dakota', OH: 'Ohio', OK: 'Oklahoma', OR: 'Oregon', PA: 'Pennsylvania',
  RI: 'Rhode Island', SC: 'South Carolina', SD: 'South Dakota', TN: 'Tennessee', TX: 'Texas', UT: 'Utah',
  VT: 'Vermont', VA: 'Virginia', WA: 'Washington', WV: 'West Virginia', WI: 'Wisconsin', WY: 'Wyoming', PR: 'Puerto Rico',
};

const STATE_NAMES = new Set(Object.values(US_STATES).map((n) => n.toLowerCase()));

/**
 * Taxonomy terms too ambiguous to match in headlines: "Georgia" (the country), "Washington" (the person),
 * "Latin America", "English-language", "Victoria" (a name), "Cambridge" (UK or Massachusetts), "Kiwi" (a brand),
 * "Portland" (Oregon or Maine; still US but the city would be a guess).
 */
const AMBIGUOUS = new Set(['georgia', 'washington', 'indiana', 'maine', 'america', 'english', 'victoria', 'cambridge', 'kiwi', 'portland']);
const SMALL_WORDS = new Set(['of', 'de', 'la', 'and', 'del', 'do', 'da']);

/** Taxonomy terms are lower-case; headlines are matched case-sensitively, so restore the usual capitalisation. */
export function displayCase(term: string): string {
  const letters = term.replace(/[^\p{L}]/gu, '');
  if (letters.length <= 3 && !term.includes(' ')) return term.toUpperCase(); // usa, uk, u.s., uae, ksa, prc
  return term
    .split(' ')
    .map((w, i) => {
      if (i > 0 && SMALL_WORDS.has(w)) return w;
      if (/^(?:\p{L}\.)+,?$/u.test(w)) return w.toUpperCase(); // d.c.
      if (i > 0 && /^[a-z]{2}$/.test(w) && term.includes(',')) return w.toUpperCase(); // "cambridge, ma"
      return w.charAt(0).toUpperCase() + w.slice(1);
    })
    .join(' ');
}

interface Entry {
  text: string;
  country: string;
  city?: string;
}

function buildEntries(): Entry[] {
  const entries: Entry[] = [];
  const seen = new Set<string>();
  const add = (e: Entry) => {
    if (seen.has(e.text)) return;
    seen.add(e.text);
    entries.push(e);
  };
  for (const c of COUNTRIES) {
    // Cities first, so a city-state ("Singapore", "Hong Kong") keeps its city.
    for (const raw of c.cities) {
      if (AMBIGUOUS.has(raw)) continue;
      const text = displayCase(raw);
      const isRegion = (c.code === 'US' && STATE_NAMES.has(raw)) || /^(?:bay area|silicon valley|ontario|british columbia|quebec|alberta|new south wales|queensland)$/.test(raw);
      // "Cambridge, MA" → city "Cambridge"; "New York City" / "NYC" → "New York".
      const city = isRegion ? undefined : text.replace(/,\s*[A-Z]{2}$/, '').replace(/^New York City$|^NYC$/, 'New York');
      add({ text, country: c.code, ...(city ? { city } : {}) });
    }
    add({ text: c.name, country: c.code });
    for (const a of c.aliases) if (!AMBIGUOUS.has(a)) add({ text: displayCase(a), country: c.code });
  }
  // Longest first so "New Mexico" wins over "Mexico", "South Korea" over "Korea".
  return entries.sort((a, b) => b.text.length - a.text.length);
}

const ENTRIES = buildEntries();
const NON_US_CITY = new Set(ENTRIES.filter((e) => e.city && e.country !== 'US').map((e) => e.text.toLowerCase()));

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const ENTRY_RES = ENTRIES.map((e) => ({
  entry: e,
  exact: new RegExp(`(?<![\\p{L}\\p{N}])${escapeRe(e.text)}(?![\\p{L}\\p{N}])`, 'gu'),
  loose: e.text.length >= 4 ? new RegExp(`(?<![\\p{L}\\p{N}])${escapeRe(e.text)}(?![\\p{L}\\p{N}])`, 'giu') : null,
}));

/** "Austin, TX" / "Boise, ID 83702" → US city. */
const CITY_STATE = /(?<![\p{L}])(\p{Lu}[\p{L}.'-]*(?:[ -]\p{Lu}[\p{L}.'-]*){0,2}),\s*([A-Z]{2})(?![A-Za-z])/gu;

export interface PlaceMention {
  country: string;
  city?: string;
}

/**
 * Every place mentioned in `text`. Case-sensitive by default (headlines); `ignoreCase` also matches
 * names of 4+ characters in any case (HN headers often write "SAN FRANCISCO" or "remote (us)").
 */
export function findPlaces(text: string, opts: { ignoreCase?: boolean } = {}): PlaceMention[] {
  let rest = text;
  const found: PlaceMention[] = [];
  rest = rest.replace(CITY_STATE, (whole, city: string, state: string) => {
    // "Mumbai, IN" or "Berlin, DE" are country codes, not Indiana / Delaware.
    if (!US_STATES[state] || NON_US_CITY.has(city.trim().toLowerCase())) return whole;
    found.push({ country: 'US', city: city.trim() });
    return ' '.repeat(whole.length);
  });
  for (const { entry, exact, loose } of ENTRY_RES) {
    const re = opts.ignoreCase && loose ? loose : exact;
    re.lastIndex = 0;
    if (!re.test(rest)) continue;
    re.lastIndex = 0;
    rest = rest.replace(re, (m) => ' '.repeat(m.length));
    found.push({ country: entry.country, ...(entry.city ? { city: entry.city } : {}) });
  }
  return found;
}

/**
 * The single place `text` points to, or null when it names none or several countries.
 * The city is set only when exactly one city is named.
 */
export function resolvePlace(text: string, opts: { ignoreCase?: boolean } = {}): PlaceMention | null {
  const places = findPlaces(text, opts);
  if (places.length === 0) return null;
  const countries = new Set(places.map((p) => p.country));
  if (countries.size !== 1) return null;
  const country = [...countries][0];
  const cities = new Set(places.filter((p) => p.city).map((p) => p.city as string));
  return cities.size === 1 ? { country, city: [...cities][0] } : { country };
}

/** "Singapore" / "singapore" / "SG" / "Remote (UK)" → ISO code, for profile target locations. */
export function countryCodeFor(location: string): string | null {
  const t = location.trim();
  if (/^[A-Za-z]{2}$/.test(t)) return normalizeCountry(t.toUpperCase());
  return resolvePlace(t, { ignoreCase: true })?.country ?? normalizeCountry(t);
}

export function countryName(code: string): string | null {
  return taxonomyCountryName(code);
}

/**
 * Country stated in a headline's framing: "India: …", "Berlin-based X raises …",
 * or a place named before the company ("Singaporean fintech Nium raises …").
 */
export function headlinePlace(headline: string, companyName?: string): PlaceMention | null {
  const prefix = headline.match(/^([\p{Lu}][\p{L} ]{2,30}):\s/u);
  if (prefix) {
    const p = resolvePlace(prefix[1]);
    if (p) return p;
  }
  const based = headline.match(/(\p{Lu}[\p{L}.]*(?:[ -]\p{Lu}[\p{L}.]*){0,2})-based\b/u);
  if (based) {
    const p = resolvePlace(based[1]);
    if (p) return p;
  }
  if (companyName) {
    const at = headline.indexOf(companyName);
    if (at > 0) {
      const p = resolvePlace(headline.slice(0, at));
      if (p) return p;
    }
  }
  return null;
}
