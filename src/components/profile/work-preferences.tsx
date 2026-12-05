'use client';

import * as React from 'react';
import { ChevronRight } from 'lucide-react';
import { Field } from '@/components/ui/field';
import type { ProfileRow } from '@/lib/database.types';
import type { PreferencesInput } from '@/server/actions/profile';
import { COUNTRY_OPTIONS, SIZE_OPTIONS, STAGE_OPTIONS } from '@/lib/preferences';
import { INDUSTRIES, ROLE_FAMILIES } from '@/lib/taxonomy';
import { CountrySelect, MultiSelect, ToggleChips } from './preference-fields';

export interface WorkPrefs {
  home_country: string;
  willing_to_relocate: boolean;
  work_authorization: string[];
  role_families: string[];
  company_stages: string[];
  company_sizes: string[];
  excluded_industries: string[];
}

export function workPrefsFrom(p: Pick<ProfileRow, keyof WorkPrefs>): WorkPrefs {
  return {
    home_country: p.home_country,
    willing_to_relocate: p.willing_to_relocate,
    work_authorization: p.work_authorization,
    role_families: p.role_families,
    company_stages: p.company_stages,
    company_sizes: p.company_sizes,
    excluded_industries: p.excluded_industries,
  };
}

/** What the server expects: authorised countries only matter when you'd relocate (your home country is added on save). */
export function workPrefsPayload(prefs: WorkPrefs): PreferencesInput {
  // Values come from the option lists; the server validates them again.
  return {
    ...prefs,
    work_authorization: prefs.willing_to_relocate ? prefs.work_authorization.filter((c) => c !== prefs.home_country) : [],
  } as PreferencesInput;
}

const ROLE_FAMILY_OPTIONS = ROLE_FAMILIES.map((f) => ({ value: f.id, label: f.label }));
const STAGE_CHIP_OPTIONS = STAGE_OPTIONS.map((o) => ({ value: o.value, label: o.label }));
const SIZE_CHIP_OPTIONS = SIZE_OPTIONS.map((o) => ({ value: o.value, label: o.label }));
const INDUSTRY_OPTIONS = INDUSTRIES.filter((i) => i !== 'Other').map((i) => ({ value: i, label: i }));

export type SetPref = <K extends keyof WorkPrefs>(key: K, value: WorkPrefs[K]) => void;

interface FieldsProps {
  prefs: WorkPrefs;
  set: SetPref;
  disabled?: boolean;
}

/**
 * Home country, plus the relocation toggle that reveals the countries you can work in.
 * `children` sits between them, for the remote checkbox and city list owned by the caller.
 */
export function WhereYouCanWork({ prefs, set, disabled, children }: FieldsProps & { children?: React.ReactNode }) {
  const otherCountries = COUNTRY_OPTIONS.filter((c) => c.code !== prefs.home_country).map((c) => ({ value: c.code, label: c.name }));
  return (
    <div className="flex flex-col gap-3">
      <Field label="Country you live in" htmlFor="home_country" hint="We assume you can work here.">
        <div className="sm:max-w-xs">
          <CountrySelect
            id="home_country"
            options={COUNTRY_OPTIONS}
            value={prefs.home_country}
            onChange={(v) => set('home_country', v)}
            disabled={disabled}
          />
        </div>
      </Field>
      {children}
      <label className="flex items-center gap-2 text-base text-fg">
        <input
          type="checkbox"
          checked={prefs.willing_to_relocate}
          onChange={(e) => set('willing_to_relocate', e.target.checked)}
          disabled={disabled}
          className="size-4 accent-accent"
        />
        Open to relocating
      </label>
      {prefs.willing_to_relocate && (
        <Field label="Other countries you’re allowed to work in" htmlFor="work_authorization" hint="Only add countries where you have the right to work, or would get a visa.">
          <MultiSelect
            id="work_authorization"
            options={otherCountries}
            value={prefs.work_authorization.filter((c) => c !== prefs.home_country)}
            onChange={(v) => set('work_authorization', v)}
            disabled={disabled}
            placeholder="Add a country"
          />
        </Field>
      )}
    </div>
  );
}

export function RoleFamilyField({ prefs, set, disabled, error }: FieldsProps & { error?: string }) {
  return (
    <div className="flex flex-col gap-1.5">
      <p className="text-sm font-medium text-fg" id="role_families_label">
        Kinds of work
      </p>
      <ToggleChips
        label="Kinds of work"
        options={ROLE_FAMILY_OPTIONS}
        value={prefs.role_families}
        onChange={(v) => set('role_families', v)}
        disabled={disabled}
      />
      {error ? (
        <p className="text-sm text-danger-soft-fg" role="alert">
          {error}
        </p>
      ) : (
        <p className="text-sm text-fg-subtle">We use these to tell which news means a company will hire people like you.</p>
      )}
    </div>
  );
}

/** Company stage, size and industries to leave out. Empty means no preference. */
export function CompanyPreferenceFields({ prefs, set, disabled }: FieldsProps) {
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-1.5">
        <p className="text-sm font-medium text-fg">Company stage</p>
        <ToggleChips label="Company stage" options={STAGE_CHIP_OPTIONS} value={prefs.company_stages} onChange={(v) => set('company_stages', v)} disabled={disabled} />
        <p className="text-sm text-fg-subtle">Leave empty for any stage.</p>
      </div>
      <div className="flex flex-col gap-1.5">
        <p className="text-sm font-medium text-fg">Company size</p>
        <ToggleChips label="Company size" options={SIZE_CHIP_OPTIONS} value={prefs.company_sizes} onChange={(v) => set('company_sizes', v)} disabled={disabled} />
        <p className="text-sm text-fg-subtle">Leave empty for any size.</p>
      </div>
      <Field label="Industries to leave out" htmlFor="excluded_industries" hint="We won’t show companies in these industries.">
        <MultiSelect
          id="excluded_industries"
          options={INDUSTRY_OPTIONS}
          value={prefs.excluded_industries}
          onChange={(v) => set('excluded_industries', v)}
          disabled={disabled}
          placeholder="Add an industry"
        />
      </Field>
    </div>
  );
}

/** Collapsed-by-default disclosure for the optional company preferences. */
export function MorePreferences({ prefs, set, disabled, defaultOpen = false }: FieldsProps & { defaultOpen?: boolean }) {
  const chosen = prefs.company_stages.length + prefs.company_sizes.length + prefs.excluded_industries.length;
  return (
    <details className="group rounded-md border border-border" open={defaultOpen}>
      <summary className="flex cursor-pointer list-none items-center gap-1.5 px-3 py-2 text-sm font-medium text-fg [&::-webkit-details-marker]:hidden">
        <ChevronRight className="size-4 text-fg-subtle transition-transform group-open:rotate-90" aria-hidden="true" />
        More preferences
        <span className="font-normal text-fg-subtle">{chosen > 0 ? `${chosen} set` : 'Optional: company stage, size, industries to avoid'}</span>
      </summary>
      <div className="border-t border-border px-3 py-3">
        <CompanyPreferenceFields prefs={prefs} set={set} disabled={disabled} />
      </div>
    </details>
  );
}

/** State hook for the preference fields. */
export function useWorkPrefs(initial: WorkPrefs): [WorkPrefs, SetPref] {
  const [prefs, setPrefs] = React.useState<WorkPrefs>(initial);
  const set = React.useCallback<SetPref>((key, value) => setPrefs((p) => ({ ...p, [key]: value })), []);
  return [prefs, set];
}
