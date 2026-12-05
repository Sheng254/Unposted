import type { ProfileRow } from '@/lib/database.types';

/** Profile fields that saveProfile expects, taken from the stored profile so untouched fields stay unchanged. */
export function profileInput(p: Pick<ProfileRow, 'full_name' | 'headline' | 'location' | 'years_experience' | 'summary' | 'skills' | 'links'>) {
  return {
    full_name: p.full_name,
    headline: p.headline,
    location: p.location,
    years_experience: p.years_experience,
    summary: p.summary,
    skills: p.skills,
    links: cleanLinks(p.links),
  };
}

/** Target fields that saveTargets expects. */
export function targetsInput(
  p: Pick<ProfileRow, 'target_roles' | 'target_industries' | 'target_locations' | 'remote_ok' | 'excluded_companies' | 'daily_send_limit'>,
) {
  return {
    target_roles: p.target_roles,
    target_industries: p.target_industries,
    target_locations: p.target_locations,
    remote_ok: p.remote_ok,
    excluded_companies: p.excluded_companies,
    daily_send_limit: p.daily_send_limit,
  };
}

export function cleanLinks(links: ProfileRow['links'] | null | undefined): ProfileRow['links'] {
  const out: ProfileRow['links'] = {};
  for (const key of ['github', 'linkedin', 'website'] as const) {
    const v = links?.[key]?.trim();
    if (v) out[key] = v;
  }
  return out;
}

/** Preference fields that savePreferences expects. */
export function preferencesInput(
  p: Pick<
    ProfileRow,
    'role_families' | 'excluded_industries' | 'willing_to_relocate' | 'work_authorization' | 'company_stages' | 'company_sizes' | 'home_country'
  >,
) {
  return {
    role_families: p.role_families,
    excluded_industries: p.excluded_industries,
    willing_to_relocate: p.willing_to_relocate,
    work_authorization: p.work_authorization,
    company_stages: p.company_stages,
    company_sizes: p.company_sizes,
    home_country: p.home_country,
  };
}
