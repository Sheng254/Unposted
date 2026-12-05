/**
 * Trust order for a company's location: job boards > SEC filings > article text > company website > LLM guess.
 * A lower-trust source never replaces a higher-trust location.
 */

export type LocationSource = '' | 'llm' | 'website' | 'article' | 'sec' | 'ats';

/** Lowest trust first; the position is the rank. */
export const LOCATION_TRUST: readonly LocationSource[] = ['', 'llm', 'website', 'article', 'sec', 'ats'];

export function locationRank(source: string | null | undefined): number {
  const i = LOCATION_TRUST.indexOf((source ?? '') as LocationSource);
  return i < 0 ? 0 : i;
}

export function shouldReplaceLocation(current: string | null | undefined, incoming: string | null | undefined): boolean {
  return locationRank(incoming) > locationRank(current);
}

/** SQL expression ranking a location_source column the same way (for `where` guards in upserts). */
export function locationRankSql(column: string): string {
  return `coalesce(array_position(array['', 'llm', 'website', 'article', 'sec', 'ats']::text[], ${column}), 1)`;
}
