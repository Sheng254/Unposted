import {
  clusterBootstrap,
  collapseOccurrences,
  controlAnchors,
  fromDay,
  makeAnchor,
  MIN_ANCHORS,
  PLACEBO_SHIFT_DAYS,
  treatedAnchors,
  verdict,
  type Anchor,
  type AnchorOptions,
  type Interval,
  type StudyCompany,
  type StudyOccurrence,
  type Verdict,
} from './lift';

/** Kinds that count as a classified signal (they exclude control anchors). `mention` does not. */
export const CLASSIFIED_KINDS = ['funding', 'expansion', 'leadership', 'growth', 'launch', 'hiring', 'engineering', 'layoff'] as const;
/** Pooled group of every classified kind that the app treats as a hiring signal (layoffs excluded). */
export const POOLED = 'all_signals';
export const PRIMARY_WINDOW = 60;
export const SECONDARY_WINDOW = 90;

export interface KindResult {
  kind: string;
  treated_anchors: number;
  treated_companies: number;
  control_anchors: number;
  /** Primary: MH rate ratio of new postings, 60 days. */
  rate_60: Interval;
  rate_90: Interval;
  /** MH risk ratio of at least one new posting, 60 days. */
  any_60: Interval;
  placebo_rate_60: Interval;
  incremental_lift: number | null;
  /** Primary estimate with every anchor from companies that never had this kind of signal removed. */
  same_companies_rate_60: Interval;
  /** Mean new postings per anchor in each group (crude, before stratification). */
  crude: { treated_mean_60: number | null; control_mean_60: number | null };
  /** Primary estimate without companies whose names are too generic to search reliably. */
  clear_names_rate_60: Interval;
  verdict: Verdict;
}

export interface CountryResult {
  treated_anchors: number;
  treated_companies: number;
  countries: string[];
  /** MH rate ratio of new postings in the named country, 60 days, against comparable companies in that country. */
  rate_60: Interval;
  placebo_rate_60: Interval;
}

export interface StudyReport {
  fetched_on: string;
  study_start: string;
  companies: number;
  companies_with_postings: number;
  postings_with_dates: number;
  occurrences: Record<string, number>;
  kinds: KindResult[];
  expansion_country: CountryResult;
  validity: { layoff_ok: boolean | null; placebo_ok: boolean | null; reliable: boolean };
}

export interface StudyInput {
  companies: StudyCompany[];
  occurrences: StudyOccurrence[];
  fetchedDay: number;
  startDay: number;
  resamples?: number;
  /** Company ids whose name search returned so many headlines that the name is probably ambiguous. */
  ambiguous?: string[];
}

const mean = (xs: number[]) => (xs.length ? xs.reduce((s, x) => s + x, 0) / xs.length : null);

export function runStudy(input: StudyInput): StudyReport {
  const { companies, fetchedDay, startDay } = input;
  const resamples = input.resamples;
  const ambiguous = new Set(input.ambiguous ?? []);
  const byId = new Map(companies.map((c) => [c.id, c]));
  const occurrences = collapseOccurrences(input.occurrences.filter((o) => byId.has(o.companyId)));

  const classified = occurrences.filter((o) => (CLASSIFIED_KINDS as readonly string[]).includes(o.kind));
  const signalDays = new Map<string, number[]>();
  for (const o of classified) signalDays.set(o.companyId, [...(signalDays.get(o.companyId) ?? []), o.day]);

  const opts = (window: number, start = startDay): AnchorOptions => ({ window, start, fetchedDay });
  const controls = (window: number, start = startDay) =>
    companies.flatMap((c) => controlAnchors(c, signalDays.get(c.id) ?? [], opts(window, start)));
  const control60 = controls(PRIMARY_WINDOW);
  const control90 = controls(SECONDARY_WINDOW);
  const controlPlacebo = controls(PRIMARY_WINDOW, startDay - PLACEBO_SHIFT_DAYS);

  const treated = (occ: StudyOccurrence[], window: number, shift = 0): Anchor[] => {
    // Placebo anchors come only from occurrences that are valid real anchors for the primary window.
    const valid = shift ? occ.filter((o) => o.day >= startDay && o.day + PRIMARY_WINDOW <= fetchedDay) : occ;
    const o = opts(window, shift ? startDay - shift : startDay);
    return companies.flatMap((c) => treatedAnchors(c, valid.filter((x) => x.companyId === c.id), o, shift));
  };

  const groups: Array<[string, StudyOccurrence[]]> = [
    [POOLED, classified.filter((o) => o.kind !== 'layoff')],
    ...[...CLASSIFIED_KINDS, 'mention'].map((k): [string, StudyOccurrence[]] => [k, occurrences.filter((o) => o.kind === k)]),
  ];

  const kinds: KindResult[] = [];
  for (const [kind, occ] of groups) {
    const t60 = treated(occ, PRIMARY_WINDOW);
    if (t60.length === 0 && occ.length === 0) continue;
    const t90 = treated(occ, SECONDARY_WINDOW);
    const tPlacebo = treated(occ, PRIMARY_WINDOW, PLACEBO_SHIFT_DAYS);
    // A mention-only anchor may coincide with a control date of the same company; that is allowed by design.
    const primary = [...t60, ...control60];
    const treatedCompanies = new Set(t60.map((a) => a.companyId));
    const rate_60 = clusterBootstrap(primary, { type: 'rate' }, resamples);
    const placebo_rate_60 = clusterBootstrap([...tPlacebo, ...controlPlacebo], { type: 'rate' }, resamples);
    kinds.push({
      kind,
      treated_anchors: t60.length,
      treated_companies: treatedCompanies.size,
      control_anchors: control60.length,
      rate_60,
      rate_90: clusterBootstrap([...t90, ...control90], { type: 'rate' }, resamples),
      any_60: clusterBootstrap(primary, { type: 'risk' }, resamples),
      placebo_rate_60,
      incremental_lift:
        rate_60.estimate !== null && placebo_rate_60.estimate ? round(rate_60.estimate / placebo_rate_60.estimate) : null,
      same_companies_rate_60: clusterBootstrap(
        primary.filter((a) => treatedCompanies.has(a.companyId)),
        { type: 'rate' },
        resamples,
      ),
      clear_names_rate_60: clusterBootstrap(
        primary.filter((a) => !ambiguous.has(a.companyId)),
        { type: 'rate' },
        resamples,
      ),
      crude: { treated_mean_60: mean(t60.map((a) => a.y)), control_mean_60: mean(control60.map((a) => a.y)) },
      verdict: verdict(t60.length, rate_60, placebo_rate_60),
    });
  }

  // Expansion into a named country: postings in that country after the news, against comparable companies' postings
  // in the same country (same half-month and activity band). The placebo catches companies already hiring there.
  const expansionOcc = occurrences.filter((o) => o.kind === 'expansion' && o.country);
  const countryAnchors = (shift: number): Anchor[] => {
    const t = treated(expansionOcc, PRIMARY_WINDOW, shift).filter((a) => a.country);
    const countries = [...new Set(t.map((a) => a.country!))];
    const pool = shift ? controlPlacebo : control60;
    const out: Anchor[] = t.map((a) => ({ ...a, y: a.yCountry ?? 0, stratum: `${a.country}|${a.stratum}` }));
    for (const country of countries) {
      for (const c of pool) {
        const company = byId.get(c.companyId)!;
        const withCountry = makeAnchor(company, c.day, false, PRIMARY_WINDOW, country);
        out.push({ ...withCountry, y: withCountry.yCountry ?? 0, stratum: `${country}|${withCountry.stratum}` });
      }
    }
    return out;
  };
  const countryReal = countryAnchors(0);
  const countryTreated = countryReal.filter((a) => a.treated);
  const countryRate = clusterBootstrap(countryReal, { type: 'rate' }, resamples);
  const countryPlacebo = clusterBootstrap(countryAnchors(PLACEBO_SHIFT_DAYS), { type: 'rate' }, resamples);
  const expansion_country: CountryResult = {
    treated_anchors: countryTreated.length,
    treated_companies: new Set(countryTreated.map((a) => a.companyId)).size,
    countries: [...new Set(countryTreated.map((a) => a.country!))].sort(),
    rate_60: countryRate,
    placebo_rate_60: countryPlacebo,
  };

  const layoff = kinds.find((k) => k.kind === 'layoff');
  const pooled = kinds.find((k) => k.kind === POOLED);
  const layoff_ok =
    layoff && layoff.treated_anchors >= MIN_ANCHORS && layoff.rate_60.low !== null ? layoff.rate_60.low <= 1 : null;
  const placebo_ok =
    pooled && pooled.treated_anchors >= MIN_ANCHORS && pooled.placebo_rate_60.low !== null && pooled.placebo_rate_60.high !== null
      ? (pooled.placebo_rate_60.low <= 1 && pooled.placebo_rate_60.high >= 1) ||
        (pooled.placebo_rate_60.estimate ?? Infinity) < (pooled.rate_60.estimate ?? -Infinity)
      : null;

  const occurrenceCounts: Record<string, number> = {};
  for (const o of occurrences) occurrenceCounts[o.kind] = (occurrenceCounts[o.kind] ?? 0) + 1;

  return {
    fetched_on: fromDay(fetchedDay),
    study_start: fromDay(startDay),
    companies: companies.length,
    companies_with_postings: companies.filter((c) => c.postings.length > 0).length,
    postings_with_dates: companies.reduce((s, c) => s + c.postings.length, 0),
    occurrences: occurrenceCounts,
    kinds,
    expansion_country,
    validity: { layoff_ok, placebo_ok, reliable: layoff_ok !== false && placebo_ok !== false },
  };
}

const round = (x: number) => Math.round(x * 1000) / 1000;
