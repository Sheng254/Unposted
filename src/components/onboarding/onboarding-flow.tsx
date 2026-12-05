'use client';

import * as React from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Button } from '@/components/ui/button';
import { ChipInput } from '@/components/ui/chip-input';
import { Field } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { profileInput, targetsInput } from '@/components/profile/profile-input';
import { MorePreferences, RoleFamilyField, WhereYouCanWork, useWorkPrefs, workPrefsFrom, workPrefsPayload } from '@/components/profile/work-preferences';
import type { ProfileRow } from '@/lib/database.types';
import { industrySuggestions, inferHomeCountry, suggestRoleFamilies } from '@/lib/preferences';
import { completeOnboarding, saveProfile, saveTargets, type ImportedResume } from '@/server/actions/profile';
import { ResumeInput } from './resume-input';

type Step = 1 | 2;

interface OnboardingFlowProps {
  step: Step;
  profile: ProfileRow;
  suggestedRoles: string[];
  suggestedIndustries: string[];
}

function encodeList(xs: string[]) {
  return xs.map((x) => x.replace(/\|/g, ' ')).join('|');
}

/** Two-step onboarding. The step and the resume suggestions live in the URL so a refresh keeps your place. */
export function OnboardingFlow({ step, profile, suggestedRoles, suggestedIndustries }: OnboardingFlowProps) {
  const router = useRouter();
  const [parsed, setParsed] = React.useState<ImportedResume | null>(null);

  const onImported = (result: ImportedResume) => {
    setParsed(result);
    const params = new URLSearchParams({ step: '2' });
    if (result.suggested_roles.length) params.set('roles', encodeList(result.suggested_roles));
    if (result.suggested_industries.length) params.set('industries', encodeList(result.suggested_industries));
    router.push(`/onboarding?${params.toString()}`);
  };

  return (
    <div>
      <p className="mb-2 text-sm text-fg-subtle">Step {step} of 2</p>
      {step === 1 ? (
        <>
          <h1 className="text-xl font-semibold tracking-tight text-fg">Start with your resume</h1>
          <p className="mt-1 text-base text-fg-muted">
            We use it to understand your experience and find companies where it fits.
          </p>
          <div className="mt-6">
            <ResumeInput onImported={onImported} />
          </div>
          {profile.resume_text && (
            <p className="mt-6 text-sm text-fg-muted">
              Already added your resume?{' '}
              <Link href="/onboarding?step=2" className="font-medium text-accent hover:underline">
                Skip to step 2
              </Link>
            </p>
          )}
        </>
      ) : (
        <TargetsStep
          profile={profile}
          parsed={parsed}
          suggestedRoles={parsed?.suggested_roles ?? suggestedRoles}
          suggestedIndustries={parsed?.suggested_industries ?? suggestedIndustries}
        />
      )}
    </div>
  );
}

type Phase = 'idle' | 'saving' | 'matching';

function TargetsStep({
  profile,
  parsed,
  suggestedRoles,
  suggestedIndustries,
}: {
  profile: ProfileRow;
  parsed: ImportedResume | null;
  suggestedRoles: string[];
  suggestedIndustries: string[];
}) {
  const router = useRouter();
  const base = parsed ?? profile;
  const parsedLocation = parsed?.location || profile.location;

  const [name, setName] = React.useState(base.full_name || profile.full_name);
  const [headline, setHeadline] = React.useState(base.headline || profile.headline);
  const [roles, setRoles] = React.useState<string[]>(
    profile.target_roles.length ? profile.target_roles : suggestedRoles.slice(0, 3),
  );
  const [industries, setIndustries] = React.useState<string[]>(profile.target_industries);
  const [locations, setLocations] = React.useState<string[]>(
    profile.target_locations.length ? profile.target_locations : parsedLocation ? [parsedLocation] : [],
  );
  const [remote, setRemote] = React.useState(profile.remote_ok);
  const [prefs, setPref] = useWorkPrefs({
    ...workPrefsFrom(profile),
    home_country: profile.home_country || parsed?.home_country || inferHomeCountry(parsedLocation),
    role_families: profile.role_families.length
      ? profile.role_families
      : parsed?.suggested_role_families.length
        ? parsed.suggested_role_families
        : suggestRoleFamilies([...profile.target_roles, ...suggestedRoles, profile.headline].filter(Boolean)),
  });
  const industryOptions = React.useMemo(() => industrySuggestions(suggestedIndustries), [suggestedIndustries]);
  const [errors, setErrors] = React.useState<Partial<Record<'name' | 'roles' | 'locations' | 'families' | 'form', string>>>({});
  const [phase, setPhase] = React.useState<Phase>('idle');
  const busy = phase !== 'idle';

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const next: typeof errors = {};
    if (!name.trim()) next.name = 'Add your name so your notes can be signed properly.';
    if (roles.length === 0) next.roles = 'Add at least one role you want, or pick one of the suggestions.';
    if (locations.length === 0 && !remote && !prefs.home_country) {
      next.locations = 'Choose the country you live in, add a city, or tick “Open to remote”.';
    }
    if (prefs.role_families.length === 0) next.families = 'Pick at least one kind of work.';
    setErrors(next);
    if (Object.keys(next).length) return;

    setPhase('saving');
    const profileResult = await saveProfile({
      // importResume already saved the parsed details, so the profile prop is current.
      ...profileInput(profile),
      full_name: name.trim(),
      headline: headline.trim(),
    }, { recompute: false });
    if (!profileResult.ok) {
      setPhase('idle');
      return setErrors({ form: profileResult.error });
    }

    const targetsResult = await saveTargets({
      ...targetsInput(profile),
      target_roles: roles,
      target_industries: industries,
      target_locations: locations,
      remote_ok: remote,
      ...workPrefsPayload(prefs),
    }, { recompute: false });
    if (!targetsResult.ok) {
      setPhase('idle');
      return setErrors({ form: targetsResult.error });
    }

    setPhase('matching');
    const done = await completeOnboarding();
    if (!done.ok) {
      setPhase('idle');
      return setErrors({ form: done.error });
    }
    router.push('/today');
    router.refresh();
  };

  return (
    <>
      <h1 className="text-xl font-semibold tracking-tight text-fg">Confirm what you’re looking for</h1>
      <p className="mt-1 text-base text-fg-muted">
        We matched these from your resume. Change anything that isn’t right; you can edit it later in your profile.
      </p>

      <form onSubmit={submit} className="mt-6 flex flex-col gap-5" noValidate>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Your name" htmlFor="full_name" error={errors.name}>
            <Input
              id="full_name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              autoComplete="name"
              aria-invalid={!!errors.name}
              disabled={busy}
            />
          </Field>
          <Field label="Headline" htmlFor="headline" hint="One line about what you do.">
            <Input
              id="headline"
              value={headline}
              onChange={(e) => setHeadline(e.target.value)}
              placeholder="e.g. Backend engineer, payments"
              disabled={busy}
            />
          </Field>
        </div>

        <Field
          label="Roles you want"
          htmlFor="target_roles"
          error={errors.roles}
          hint="Press Enter after each one."
        >
          <ChipInput
            id="target_roles"
            name="target_roles"
            value={roles}
            onChange={setRoles}
            suggestions={suggestedRoles}
            placeholder="e.g. Staff Backend Engineer"
          />
        </Field>

        <RoleFamilyField prefs={prefs} set={setPref} disabled={busy} error={errors.families} />

        <Field label="Industries" htmlFor="target_industries" hint="Optional. Leave empty to see every industry.">
          <ChipInput
            id="target_industries"
            name="target_industries"
            value={industries}
            onChange={setIndustries}
            suggestions={industryOptions}
            placeholder="e.g. Healthcare"
          />
        </Field>

        <fieldset className="flex flex-col gap-3">
          <legend className="mb-2 text-base font-semibold text-fg">Where can you work?</legend>
          <WhereYouCanWork prefs={prefs} set={setPref} disabled={busy}>
            <Field label="Cities" htmlFor="target_locations" error={errors.locations} hint="Optional. Where you’d like to work in person.">
              <ChipInput
                id="target_locations"
                name="target_locations"
                value={locations}
                onChange={setLocations}
                placeholder="e.g. London"
              />
            </Field>
            <label className="flex items-center gap-2 text-base text-fg">
              <input
                type="checkbox"
                checked={remote}
                onChange={(e) => setRemote(e.target.checked)}
                disabled={busy}
                className="size-4 accent-accent"
              />
              Open to remote
            </label>
          </WhereYouCanWork>
        </fieldset>

        <MorePreferences prefs={prefs} set={setPref} disabled={busy} />

        {errors.form && (
          <p className="rounded-md bg-danger-soft px-3 py-2 text-sm text-danger-soft-fg" role="alert">
            {errors.form}
          </p>
        )}

        <div className="flex items-center justify-between gap-3 border-t border-border pt-5">
          <Button asChild variant="ghost">
            <Link href="/onboarding" aria-disabled={busy} tabIndex={busy ? -1 : undefined}>
              Back
            </Link>
          </Button>
          <Button type="submit" variant="primary" loading={busy}>
            {phase === 'saving' ? 'Saving…' : phase === 'matching' ? 'Finding companies that fit you…' : 'Find companies'}
          </Button>
        </div>
        {phase === 'matching' && (
          <p className="text-right text-sm text-fg-subtle" role="status">
            We’re checking recent signals against your profile. This can take up to a minute, so keep this page open.
          </p>
        )}
      </form>
    </>
  );
}
