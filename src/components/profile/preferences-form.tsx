'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { Card, CardBody, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import type { ProfileRow } from '@/lib/database.types';
import { savePreferences } from '@/server/actions/profile';
import { SaveFooter } from './save-footer';
import { CompanyPreferenceFields, RoleFamilyField, WhereYouCanWork, useWorkPrefs, workPrefsFrom, workPrefsPayload } from './work-preferences';

/** "Where and how you want to work": location flexibility, kinds of work, company stage and size. */
export function PreferencesForm({ profile }: { profile: ProfileRow }) {
  const router = useRouter();
  const [pending, startTransition] = React.useTransition();
  const [prefs, set] = useWorkPrefs(workPrefsFrom(profile));
  const [error, setError] = React.useState<string | undefined>();

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (prefs.role_families.length === 0) return setError('Pick at least one kind of work.');
    setError(undefined);
    startTransition(async () => {
      const result = await savePreferences(workPrefsPayload(prefs));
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
            <CardTitle>Where and how you want to work</CardTitle>
            <CardDescription>Companies outside these are left out, so keep them as open as you really are.</CardDescription>
          </div>
        </CardHeader>
        <CardBody className="flex flex-col gap-5">
          <WhereYouCanWork prefs={prefs} set={set} disabled={pending} />
          <RoleFamilyField prefs={prefs} set={set} disabled={pending} error={error} />
          <CompanyPreferenceFields prefs={prefs} set={set} disabled={pending} />
        </CardBody>
        <SaveFooter pending={pending} />
      </form>
    </Card>
  );
}
