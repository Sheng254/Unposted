'use server';

import { revalidatePath } from 'next/cache';
import { z, ZodError } from 'zod';
import { requireUser } from '../auth';
import { runAction, type ActionResult } from '../action-result';
import type { Sql } from '../db/client';
import { extractResumeText, normaliseResumeText, parseResume, type ParsedResume } from '../resume/parse';
import { recomputeMatchesForUser } from '@/server/matching/recompute';
import { runIngest } from '@/server/signals/ingest';
import { INDUSTRIES, ROLE_FAMILY_IDS, type RoleFamilyId } from '@/lib/taxonomy';
import {
  COUNTRY_CODES,
  SIZE_VALUES,
  STAGE_VALUES,
  cleanRoleFamilies,
  inferHomeCountry,
  suggestRoleFamilies,
  withHomeCountry,
} from '@/lib/preferences';

const INGEST_FRESH_MS = 6 * 3600_000;
const ONBOARDING_INGEST_BUDGET_MS = 45_000;

function invalid(message: string): ZodError {
  return new ZodError([{ code: 'custom', path: [], message }]);
}

function refresh() {
  revalidatePath('/today');
  revalidatePath('/companies');
  revalidatePath('/profile');
}

// ---------------------------------------------------------------------------
// Resume import
// ---------------------------------------------------------------------------

export type ImportedResume = ParsedResume & {
  /** ISO code inferred from the resume's location, '' when unclear. */
  home_country: string;
  suggested_role_families: RoleFamilyId[];
};

export async function importResume(formData: FormData): Promise<ActionResult<ImportedResume>> {
  return runAction(async () => {
    const session = await requireUser();
    const file = formData.get('file');
    const pasted = formData.get('text');

    let text: string;
    if (file instanceof File && file.size > 0) {
      text = await extractResumeText(file);
    } else if (typeof pasted === 'string' && pasted.trim()) {
      if (pasted.length > 60_000) throw invalid('That text is too long. Paste just your resume (under 60,000 characters).');
      text = normaliseResumeText(pasted);
    } else {
      throw invalid('Upload your resume or paste its text.');
    }

    const parsed = await parseResume(session.userId, text);
    const current = session.profile;
    const homeCountry = inferHomeCountry(parsed.location || current.location);
    const roleFamilies = suggestRoleFamilies([
      ...current.target_roles,
      ...parsed.suggested_roles,
      parsed.headline,
      ...parsed.experience.map((e) => e.title),
    ].filter(Boolean));
    // Preferences are only prefilled when empty; the user confirms them in onboarding or on the profile page.
    await session.db.run(
      `update profiles
          set resume_text = $2, full_name = $3, headline = $4, location = $5, years_experience = $6, summary = $7,
              skills = $8, experience = $9::jsonb, links = $10::jsonb,
              home_country = case when home_country = '' then $11 else home_country end,
              role_families = case when cardinality(role_families) = 0 then $12::text[] else role_families end
        where id = $1`,
      [
        session.userId,
        text,
        parsed.full_name || current.full_name,
        parsed.headline || current.headline,
        parsed.location || current.location,
        parsed.years_experience || current.years_experience,
        parsed.summary || current.summary,
        parsed.skills.length ? parsed.skills : current.skills,
        JSON.stringify(parsed.experience.length ? parsed.experience : current.experience),
        JSON.stringify(Object.keys(parsed.links).length ? { ...current.links, ...parsed.links } : current.links),
        homeCountry,
        roleFamilies,
      ],
    );
    refresh();
    return { ...parsed, home_country: current.home_country || homeCountry, suggested_role_families: roleFamilies };
  });
}

// ---------------------------------------------------------------------------
// Profile + targets
// ---------------------------------------------------------------------------

const text = (max: number, label: string) => z.string().trim().max(max, `${label} is too long (max ${max} characters).`);
const list = (maxItems: number, maxLen: number, label: string) =>
  z
    .array(z.string().trim().max(maxLen, `Each ${label} must be under ${maxLen} characters.`))
    .max(maxItems, `Add at most ${maxItems} ${label}s.`)
    .transform((xs) => {
      const seen = new Set<string>();
      return xs.filter((x) => x && !seen.has(x.toLowerCase()) && seen.add(x.toLowerCase()));
    });
const url = z
  .string()
  .trim()
  .max(300)
  .refine((v) => v === '' || /^https?:\/\/\S+$/i.test(v), 'Links must start with http:// or https://.')
  .optional();

const experienceItem = z.object({
  title: text(120, 'Job title'),
  company: text(120, 'Company name'),
  start: text(40, 'Start date'),
  end: text(40, 'End date'),
  highlights: z.array(text(400, 'Highlight')).max(6, 'Keep each role to 6 highlights or fewer.'),
});

const profileSchema = z.object({
  full_name: text(120, 'Name').min(1, 'Add your name.'),
  headline: text(160, 'Headline'),
  location: text(120, 'Location'),
  years_experience: z.coerce.number().int().min(0, 'Years of experience must be 0 or more.').max(60, 'Years of experience must be 60 or less.'),
  summary: text(1500, 'Summary'),
  skills: list(50, 60, 'skill'),
  /** Omit to leave experience unchanged. */
  experience: z.array(experienceItem).max(12, 'Add at most 12 roles.').optional(),
  links: z.object({ github: url, linkedin: url, website: url }).transform((l) => {
    const out: { github?: string; linkedin?: string; website?: string } = {};
    for (const k of ['github', 'linkedin', 'website'] as const) if (l[k]) out[k] = l[k];
    return out;
  }),
});

/** `recompute: false` lets onboarding save several steps and recompute matches once at the end. */
interface SaveOptions {
  recompute?: boolean;
}

export async function saveProfile(
  input: z.input<typeof profileSchema>,
  opts: SaveOptions = {},
): Promise<ActionResult<{ matches: number }>> {
  return runAction(async () => {
    const { experience, ...rest } = profileSchema.parse(input);
    const session = await requireUser();
    // Experience is optional: coalesce keeps the stored value when it is omitted.
    await session.db.run(
      `update profiles
          set full_name = $2, headline = $3, location = $4, years_experience = $5, summary = $6, skills = $7,
              links = $8::jsonb, experience = coalesce($9::jsonb, experience)
        where id = $1`,
      [
        session.userId,
        rest.full_name,
        rest.headline,
        rest.location,
        rest.years_experience,
        rest.summary,
        rest.skills,
        JSON.stringify(rest.links),
        experience ? JSON.stringify(experience) : null,
      ],
    );
    const count = opts.recompute === false ? 0 : (await recomputeMatchesForUser(session.userId)).count;
    refresh();
    return { matches: count };
  });
}

const countryCode = z
  .string()
  .trim()
  .toUpperCase()
  .refine((c) => COUNTRY_CODES.includes(c), 'Pick a country from the list.');

const preferencesSchema = z.object({
  role_families: z
    .array(z.enum(ROLE_FAMILY_IDS, { errorMap: () => ({ message: 'Pick role types from the list.' }) }))
    .max(ROLE_FAMILY_IDS.length)
    .transform(cleanRoleFamilies),
  excluded_industries: z
    .array(z.enum(INDUSTRIES, { errorMap: () => ({ message: 'Pick industries to leave out from the list.' }) }))
    .max(INDUSTRIES.length)
    .transform((xs) => [...new Set(xs)]),
  willing_to_relocate: z.boolean(),
  work_authorization: z.array(countryCode).max(COUNTRY_CODES.length, 'Pick fewer countries.').transform((xs) => [...new Set(xs)]),
  company_stages: z
    .array(z.enum(STAGE_VALUES, { errorMap: () => ({ message: 'Pick company stages from the list.' }) }))
    .transform((xs) => [...new Set(xs)]),
  company_sizes: z
    .array(z.enum(SIZE_VALUES, { errorMap: () => ({ message: 'Pick company sizes from the list.' }) }))
    .transform((xs) => [...new Set(xs)]),
  home_country: z.union([z.literal(''), countryCode]),
});

export type PreferencesInput = z.input<typeof preferencesSchema>;
type Preferences = z.output<typeof preferencesSchema>;

const targetsSchema = z
  .object({
    target_roles: list(10, 80, 'role'),
    target_industries: list(10, 80, 'industry'),
    target_locations: list(10, 80, 'location'),
    remote_ok: z.boolean(),
    excluded_companies: list(100, 120, 'excluded company'),
    daily_send_limit: z.coerce.number().int().min(1, 'Daily send limit must be between 1 and 25.').max(25, 'Daily send limit must be between 1 and 25.'),
  })
  // Onboarding saves targets and preferences together, so matches are recomputed once.
  .merge(preferencesSchema.partial());

/** Writes the preference columns that are present; absent ones keep their stored value. */
async function writePreferences(db: Sql, userId: string, p: Partial<Preferences>): Promise<void> {
  if (Object.values(p).every((v) => v === undefined)) return;
  const home = p.home_country;
  // You can always work where you live: keep the home country in the authorised list.
  const authorised = p.work_authorization !== undefined && home !== undefined ? withHomeCountry(home, p.work_authorization) : p.work_authorization;
  await db.run(
    `update profiles
        set role_families       = coalesce($2::text[], role_families),
            excluded_industries = coalesce($3::text[], excluded_industries),
            willing_to_relocate = coalesce($4::boolean, willing_to_relocate),
            work_authorization  = coalesce($5::text[], work_authorization),
            company_stages      = coalesce($6::text[], company_stages),
            company_sizes       = coalesce($7::text[], company_sizes),
            home_country        = coalesce($8::text, home_country)
      where id = $1`,
    [
      userId,
      p.role_families ?? null,
      p.excluded_industries ?? null,
      p.willing_to_relocate ?? null,
      authorised ?? null,
      p.company_stages ?? null,
      p.company_sizes ?? null,
      home ?? null,
    ],
  );
}

export async function saveTargets(
  input: z.input<typeof targetsSchema>,
  opts: SaveOptions = {},
): Promise<ActionResult<{ matches: number }>> {
  return runAction(async () => {
    const { target_roles, target_industries, target_locations, remote_ok, excluded_companies, daily_send_limit, ...prefs } =
      targetsSchema.parse(input);
    const session = await requireUser();
    await session.db.run(
      `update profiles
          set target_roles = $2, target_industries = $3, target_locations = $4, remote_ok = $5,
              excluded_companies = $6, daily_send_limit = $7
        where id = $1`,
      [session.userId, target_roles, target_industries, target_locations, remote_ok, excluded_companies, daily_send_limit],
    );
    await writePreferences(session.db, session.userId, prefs);
    const count = opts.recompute === false ? 0 : (await recomputeMatchesForUser(session.userId)).count;
    refresh();
    return { matches: count };
  });
}

/** Where and how you want to work: location flexibility, role types, company stage and size. */
export async function savePreferences(input: PreferencesInput): Promise<ActionResult<{ matches: number }>> {
  return runAction(async () => {
    const prefs = preferencesSchema.parse(input);
    const session = await requireUser();
    await writePreferences(session.db, session.userId, prefs);
    const { count } = await recomputeMatchesForUser(session.userId);
    refresh();
    return { matches: count };
  });
}

// ---------------------------------------------------------------------------
// Onboarding
// ---------------------------------------------------------------------------

async function hasRecentIngest(db: Sql): Promise<boolean> {
  const since = new Date(Date.now() - INGEST_FRESH_MS).toISOString();
  const row = await db.one('select 1 from ingest_runs where started_at >= $1 limit 1', [since]);
  return row !== null;
}

/** Runs ingestion but stops waiting after the budget; ingestion keeps going in the background. */
async function ingestWithinBudget(userId: string): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<false>((resolve) => {
    timer = setTimeout(() => resolve(false), ONBOARDING_INGEST_BUDGET_MS);
  });
  try {
    return await Promise.race([
      runIngest({ triggeredBy: userId }).then(() => true),
      timeout,
    ]);
  } catch (err) {
    console.error('[onboarding] ingest failed', err instanceof Error ? err.message : err);
    return false;
  } finally {
    clearTimeout(timer);
  }
}

export async function completeOnboarding(): Promise<ActionResult<{ matches: number; refreshedSignals: boolean }>> {
  return runAction(async () => {
    const session = await requireUser();
    const profile = await session.db.one<{ full_name: string; target_roles: string[] }>(
      'select full_name, target_roles from profiles where id = $1',
      [session.userId],
    );
    if (!profile) throw new Error('load profile: not found');
    if (!profile.full_name.trim()) throw invalid('Add your name before finishing.');
    if (profile.target_roles.length === 0) throw invalid('Add at least one role you are looking for.');

    await session.db.run('update profiles set onboarded_at = $2 where id = $1', [session.userId, new Date().toISOString()]);

    let { count } = await recomputeMatchesForUser(session.userId);
    let refreshedSignals = false;
    if (count === 0 && !(await hasRecentIngest(session.db))) {
      refreshedSignals = await ingestWithinBudget(session.userId);
      ({ count } = await recomputeMatchesForUser(session.userId));
    }
    refresh();
    return { matches: count, refreshedSignals };
  });
}
