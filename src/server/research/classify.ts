import 'server-only';
import { companyKey } from '@/lib/signals/dedupe';
import { extractSignal, stripPublisherSuffix } from '@/lib/signals/extract';
import { normalizeCountry } from '@/lib/taxonomy';
import { extractExpansion } from '@/server/signals/sources/news';
import { resolvePlace } from '@/server/signals/sources/places';

/**
 * Signal lift study: label one news headline for one known company, using the same rules the app uses.
 * A headline counts as a signal only when the rules name this company as the subject. Anything else that still
 * names the company is a `mention`; headlines that do not name it at all are dropped.
 */

export type HeadlineLabel = { kind: string; country?: string } | null;

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const LAYOFF =
  /\b(?:lay(?:s|ing)?[- ]off|laid off|layoffs?|job cuts|redundanc(?:y|ies)|(?:cut|cuts|cutting|slash(?:es|ing)?|shed(?:s|ding)?|axe[sd]?)\b.{0,40}\b(?:jobs|staff|workforce|employees|roles|headcount|workers))\b/i;

export function mentionsCompany(title: string, name: string): boolean {
  if (name.trim().length < 3) return false;
  return new RegExp(`(?:^|[^\\p{L}\\p{N}])${escape(name.trim())}(?:$|[^\\p{L}\\p{N}])`, 'u').test(title);
}

function placeCountry(place: string | undefined): string | undefined {
  if (!place) return undefined;
  return resolvePlace(place)?.country ?? normalizeCountry(place) ?? undefined;
}

export function labelHeadline(rawTitle: string, companyName: string): HeadlineLabel {
  const title = stripPublisherSuffix(rawTitle).replace(/\s+/g, ' ').trim();
  if (!mentionsCompany(title, companyName)) return null;
  const key = companyKey(companyName);

  // Layoffs: the headline must open with the company ("Acme to cut 10% of staff", "Acme's layoffs …").
  const opens = new RegExp(`^${escape(companyName.trim())}(?:'s|’s)?\\b`, 'iu').test(title);
  if (opens && LAYOFF.test(title)) return { kind: 'layoff' };

  const expansion = extractExpansion(title);
  if (expansion && companyKey(expansion.companyName) === key) {
    const country = placeCountry(expansion.place);
    return { kind: expansion.kind, ...(country ? { country } : {}) };
  }
  const signal = extractSignal(title);
  if (signal && companyKey(signal.companyName) === key) {
    const country = signal.kind === 'expansion' ? placeCountry(signal.location) : undefined;
    return { kind: signal.kind, ...(country ? { country } : {}) };
  }
  return { kind: 'mention' };
}
