import type { CompanyRow, EventRow, SignalRow } from '@/lib/database.types';
import { countryName } from '@/lib/taxonomy';
import { UNCONFIRMED_BELOW } from '@/lib/signals/confidence';

/** "Berlin, Germany", "Singapore", or the older free-text location. Empty when unknown. */
export function companyLocation(company: Pick<CompanyRow, 'hq_city' | 'hq_country' | 'location'>): string {
  const country = company.hq_country ? (countryName(company.hq_country) ?? company.hq_country) : '';
  const city = company.hq_city.trim();
  if (city && country) return city.toLowerCase() === country.toLowerCase() ? country : `${city}, ${country}`;
  return city || country || company.location.trim();
}

export type ConfidenceLevel = 'high' | 'medium' | 'unconfirmed';

export function confidenceLevel(confidence: number): ConfidenceLevel {
  if (confidence >= 0.75) return 'high';
  if (confidence >= UNCONFIRMED_BELOW) return 'medium';
  return 'unconfirmed';
}

export const CONFIDENCE_LABEL: Record<ConfidenceLevel, string> = {
  high: 'High confidence',
  medium: 'Medium confidence',
  unconfirmed: 'Unconfirmed',
};

export const CONFIDENCE_TONE: Record<ConfidenceLevel, 'success' | 'accent' | 'warning'> = {
  high: 'success',
  medium: 'accent',
  unconfirmed: 'warning',
};

export interface SignalGroup {
  /** The clustered event, or null for a signal not yet linked to one. */
  event: Pick<EventRow, 'id' | 'kind' | 'title' | 'amount_usd' | 'sources_count' | 'confidence' | 'first_seen_at'> | null;
  signals: SignalRow[];
  /** Outlets reporting it: the event's count, or the signals shown when that is larger. */
  sourcesCount: number;
  confidence: number;
  /** Newest date in the group, for ordering. */
  at: string;
}

/**
 * Groups signals into the real-world events they report ("two articles, one raise"), newest first.
 * Signals without an event, or whose event wasn't loaded, stand alone.
 */
export function groupSignalsByEvent(signals: readonly SignalRow[], events: readonly SignalGroup['event'][]): SignalGroup[] {
  const eventById = new Map(events.filter((e): e is NonNullable<typeof e> => e !== null).map((e) => [e.id, e]));
  const groups = new Map<string, SignalGroup>();
  const out: SignalGroup[] = [];
  for (const s of signals) {
    const event = s.event_id ? (eventById.get(s.event_id) ?? null) : null;
    if (event) {
      const g = groups.get(event.id);
      if (g) {
        g.signals.push(s);
        g.sourcesCount = Math.max(g.sourcesCount, g.signals.length);
        if (s.published_at > g.at) g.at = s.published_at;
        continue;
      }
      const created: SignalGroup = {
        event,
        signals: [s],
        sourcesCount: Math.max(event.sources_count, 1),
        confidence: event.confidence,
        at: s.published_at,
      };
      groups.set(event.id, created);
      out.push(created);
    } else {
      out.push({ event: null, signals: [s], sourcesCount: 1, confidence: s.confidence, at: s.published_at });
    }
  }
  return out.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));
}

/** LinkedIn people search for a named person at a company. */
export function linkedInPersonSearch(name: string, company: string): string {
  return `https://www.linkedin.com/search/results/people/?keywords=${encodeURIComponent(`${name} ${company}`)}`;
}

/** "Singapore (new site)" when the company's latest known activity is opening somewhere. */
export function expansionLocation(events: Array<Pick<EventRow, 'kind' | 'location'>> | null | undefined): string {
  const e = (events ?? []).find((x) => x.kind === 'expansion' && x.location.trim());
  return e ? `${e.location.trim()} (new site)` : '';
}

/**
 * What to show as a company's location. When it was inferred from job-board postings it describes
 * where most roles are, not the headquarters, so say that.
 */
export function companyLocationLabel(company: Pick<CompanyRow, 'hq_city' | 'hq_country' | 'location' | 'location_source'>): string {
  const loc = companyLocation(company);
  if (!loc) return '';
  return company.location_source === 'ats' ? `Most roles in ${loc}` : loc;
}

/** Open roles in the user's own locations first, then the rest in their original order. */
export function sortJobsForUser<T extends { location: string; remote: boolean }>(jobs: T[], places: string[], remoteOk: boolean): T[] {
  const terms = places.map((p) => p.trim().toLowerCase()).filter((p) => p.length > 1);
  const rank = (j: T) => {
    const loc = j.location.toLowerCase();
    if (terms.some((t) => loc.includes(t))) return 0;
    if (remoteOk && (j.remote || /remote/.test(loc))) return 1;
    return 2;
  };
  return jobs.map((j, i) => ({ j, i, r: rank(j) })).sort((a, b) => a.r - b.r || a.i - b.i).map((x) => x.j);
}

const mentions = (text: string, places: string[]) => {
  const t = text.toLowerCase();
  return places.some((p) => p.length > 1 && t.includes(p.toLowerCase()));
};

/**
 * The place that matters to this user, for the company header: a new office or open roles in one of
 * their places beats where the company's other roles happen to be.
 */
export function placeForUser(
  events: Array<Pick<EventRow, 'kind' | 'location'>>,
  jobs: Array<{ location: string }>,
  places: string[],
): string {
  const office = events.find((e) => e.kind === 'expansion' && e.location && mentions(e.location, places));
  if (office) return `New office in ${office.location.trim()}`;
  const job = jobs.find((j) => j.location && mentions(j.location, places));
  if (job) return `Roles in ${places.find((p) => mentions(job.location, [p]))}`;
  return '';
}

/** Roles in the user's places. `strict` (no remote, no relocation) hides the rest; otherwise they follow. */
export function rolesForUser<T extends { location: string; remote: boolean }>(
  jobs: T[],
  places: string[],
  opts: { remoteOk: boolean; strict: boolean },
): { shown: T[]; hidden: number } {
  const sorted = sortJobsForUser(jobs, places, opts.remoteOk);
  if (!opts.strict || places.length === 0) return { shown: sorted, hidden: 0 };
  const shown = sorted.filter((j) => mentions(j.location, places));
  return { shown, hidden: jobs.length - shown.length };
}
