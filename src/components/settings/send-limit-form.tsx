'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Field } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { targetsInput } from '@/components/profile/profile-input';
import type { ProfileRow } from '@/lib/database.types';
import { saveTargets } from '@/server/actions/profile';

const MIN = 1;
const MAX = 25;

type Targets = Pick<ProfileRow, 'target_roles' | 'target_industries' | 'target_locations' | 'remote_ok' | 'excluded_companies' | 'daily_send_limit'>;

export function SendLimitForm({ targets }: { targets: Targets }) {
  const router = useRouter();
  const [value, setValue] = React.useState(String(targets.daily_send_limit));
  const [error, setError] = React.useState<string | null>(null);
  const [pending, startTransition] = React.useTransition();
  const dirty = Number(value) !== targets.daily_send_limit;

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const n = Number(value);
    if (!Number.isInteger(n) || n < MIN || n > MAX) {
      setError(`Enter a whole number from ${MIN} to ${MAX}.`);
      return;
    }
    setError(null);
    startTransition(async () => {
      const result = await saveTargets({ ...targetsInput(targets), daily_send_limit: n });
      if (!result.ok) return void toast.error(result.error);
      toast.success(`Daily limit set to ${n}.`);
      router.refresh();
    });
  };

  return (
    <form onSubmit={submit} noValidate className="flex flex-wrap items-end gap-2">
      <Field label="Emails per day" htmlFor="daily_send_limit" error={error} hint={`Between ${MIN} and ${MAX}.`}>
        <Input
          id="daily_send_limit"
          type="number"
          inputMode="numeric"
          min={MIN}
          max={MAX}
          value={value}
          onChange={(e) => setValue(e.target.value)}
          className="tabular w-24"
          disabled={pending}
          aria-invalid={!!error}
        />
      </Field>
      <Button type="submit" variant="primary" loading={pending} disabled={!dirty} className="mb-6">
        Save
      </Button>
    </form>
  );
}
