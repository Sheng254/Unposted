'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { Card, CardBody, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import type { ProfileRow } from '@/lib/database.types';
import { saveTargets } from '@/server/actions/profile';
import { targetsInput } from './profile-input';
import { SaveFooter } from './save-footer';
import { ChipField } from './skills-form';

export function TargetsForm({ profile }: { profile: ProfileRow }) {
  const router = useRouter();
  const [pending, startTransition] = React.useTransition();
  const [roles, setRoles] = React.useState<string[]>(profile.target_roles);
  const [industries, setIndustries] = React.useState<string[]>(profile.target_industries);
  const [locations, setLocations] = React.useState<string[]>(profile.target_locations);
  const [remote, setRemote] = React.useState(profile.remote_ok);
  const [excluded, setExcluded] = React.useState<string[]>(profile.excluded_companies);
  const [errors, setErrors] = React.useState<{ roles?: string; locations?: string }>({});

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const next: typeof errors = {};
    if (roles.length === 0) next.roles = 'Add at least one role so we know what to match against.';
    if (locations.length === 0 && !remote) next.locations = 'Add a location, or tick “Open to remote”.';
    setErrors(next);
    if (Object.keys(next).length) return;

    startTransition(async () => {
      const result = await saveTargets({
        ...targetsInput(profile),
        target_roles: roles,
        target_industries: industries,
        target_locations: locations,
        remote_ok: remote,
        excluded_companies: excluded,
      });
      if (!result.ok) return void toast.error(result.error);
      toast.success('Saved. Your company matches will update to reflect this.');
      router.refresh();
    });
  };

  return (
    <Card>
      <form onSubmit={submit} noValidate>
        <CardHeader>
          <div>
            <CardTitle>What you’re looking for</CardTitle>
            <CardDescription>Companies are ranked against these.</CardDescription>
          </div>
        </CardHeader>
        <CardBody className="flex flex-col gap-4">
          <ChipField
            label="Roles"
            id="target_roles"
            value={roles}
            onChange={setRoles}
            placeholder="e.g. Staff Backend Engineer"
            hint="Press Enter after each one."
            error={errors.roles}
          />
          <ChipField
            label="Industries"
            id="target_industries"
            value={industries}
            onChange={setIndustries}
            placeholder="e.g. Developer tools"
            hint="Leave empty to see every industry."
          />
          <ChipField
            label="Locations"
            id="target_locations"
            value={locations}
            onChange={setLocations}
            placeholder="e.g. London"
            error={errors.locations}
          />
          <label className="flex items-center gap-2 text-base text-fg">
            <input
              type="checkbox"
              checked={remote}
              onChange={(e) => setRemote(e.target.checked)}
              disabled={pending}
              className="size-4 accent-accent"
            />
            Open to remote
          </label>
          <ChipField
            label="Companies to leave out"
            id="excluded_companies"
            value={excluded}
            onChange={setExcluded}
            placeholder="e.g. your current employer"
            hint="We won’t show these companies or suggest contacting them."
          />
        </CardBody>
        <SaveFooter pending={pending} />
      </form>
    </Card>
  );
}
