/**
 * Work preferences: options, labels and the small pure helpers shared by onboarding, the profile
 * page and the profile server actions. Vocabularies come from the shared taxonomy.
 */
import type { CompanyStage, SizeBand } from './database.types';
import { COUNTRIES, INDUSTRIES, ROLE_FAMILIES, ROLE_FAMILY_IDS, isTechIndustry, normalizeCountry, normalizeIndustry, type RoleFamilyId } from './taxonomy';

export type StageOption = Exclude<CompanyStage, ''>;
export type SizeOption = Exclude<SizeBand, ''>;

export const STAGE_OPTIONS: readonly { value: StageOption; label: string }[] = [
  { value: 'pre-seed', label: 'Pre-seed' },
  { value: 'seed', label: 'Seed' },
  { value: 'series-a', label: 'Series A' },
  { value: 'series-b', label: 'Series B' },
  { value: 'series-c+', label: 'Series C and later' },
  { value: 'private', label: 'Established private' },
  { value: 'public', label: 'Public' },
  { value: 'nonprofit', label: 'Nonprofit' },
];

export const SIZE_OPTIONS: readonly { value: SizeOption; label: string }[] = [
  { value: '1-10', label: '1–10 people' },
  { value: '11-50', label: '11–50' },
  { value: '51-200', label: '51–200' },
  { value: '201-1000', label: '201–1,000' },
  { value: '1000+', label: '1,000+' },
];

export const STAGE_VALUES = STAGE_OPTIONS.map((o) => o.value) as [StageOption, ...StageOption[]];
export const SIZE_VALUES = SIZE_OPTIONS.map((o) => o.value) as [SizeOption, ...SizeOption[]];
export const COUNTRY_CODES = COUNTRIES.map((c) => c.code);

/** Countries for selects, alphabetical by name. */
export const COUNTRY_OPTIONS: readonly { code: string; name: string }[] = [...COUNTRIES]
  .map((c) => ({ code: c.code, name: c.name }))
  .sort((a, b) => a.name.localeCompare(b.name));

const ROLE_FAMILY_LABEL = new Map<string, string>(ROLE_FAMILIES.map((f) => [f.id, f.label]));

export function roleFamilyLabel(id: string): string {
  return ROLE_FAMILY_LABEL.get(id) ?? id;
}

export function stageLabel(value: string): string {
  return STAGE_OPTIONS.find((o) => o.value === value)?.label ?? value;
}

export function sizeLabel(value: string): string {
  return SIZE_OPTIONS.find((o) => o.value === value)?.label ?? value;
}

/** Keeps known ids in taxonomy order, without duplicates. */
export function cleanRoleFamilies(ids: readonly string[]): RoleFamilyId[] {
  const set = new Set(ids);
  return ROLE_FAMILY_IDS.filter((id) => set.has(id));
}

/**
 * Role families suggested from job titles (target roles, resume suggestions, past titles).
 * Families are ranked by how many titles mention them, the first titles counting most.
 */
export function suggestRoleFamilies(titles: readonly string[], max = 3): RoleFamilyId[] {
  const score = new Map<RoleFamilyId, number>();
  titles.forEach((title, i) => {
    const weight = 1 / (i + 1);
    for (const f of ROLE_FAMILIES) {
      if (f.pattern.test(title)) score.set(f.id, (score.get(f.id) ?? 0) + weight);
    }
  });
  return [...score.entries()]
    .sort((a, b) => b[1] - a[1] || ROLE_FAMILY_IDS.indexOf(a[0]) - ROLE_FAMILY_IDS.indexOf(b[0]))
    .slice(0, max)
    .map(([id]) => id);
}

/** ISO country code for a free-text location ("Singapore", "Austin, TX"), or '' when unclear. */
export function inferHomeCountry(location: string | null | undefined): string {
  return normalizeCountry(location) ?? '';
}

/** Work-authorisation list with the home country included first (you can work where you live). */
export function withHomeCountry(home: string, authorised: readonly string[]): string[] {
  const out = home ? [home, ...authorised.filter((c) => c !== home)] : [...authorised];
  return [...new Set(out)];
}

/**
 * Industry suggestions for the chip input: the resume's suggestions first (in canonical form),
 * then the taxonomy alternating tech and non-tech so non-tech options are always visible.
 */
export function industrySuggestions(fromResume: readonly string[], chosen: readonly string[] = []): string[] {
  const taken = new Set(chosen.map((c) => c.toLowerCase()));
  const out: string[] = [];
  const push = (v: string) => {
    if (!taken.has(v.toLowerCase()) && !out.some((o) => o.toLowerCase() === v.toLowerCase())) out.push(v);
  };
  for (const s of fromResume) push(normalizeIndustry(s) ?? s);
  const pool = INDUSTRIES.filter((i) => i !== 'Other');
  const nonTech = pool.filter((i) => !isTechIndustry(i));
  const tech = pool.filter((i) => isTechIndustry(i));
  for (let i = 0; i < Math.max(nonTech.length, tech.length); i++) {
    if (nonTech[i]) push(nonTech[i]);
    if (tech[i]) push(tech[i]);
  }
  return out;
}
