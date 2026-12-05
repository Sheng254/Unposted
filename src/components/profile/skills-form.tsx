'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { Card, CardBody, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { ChipInput } from '@/components/ui/chip-input';
import { Field } from '@/components/ui/field';
import type { ProfileRow } from '@/lib/database.types';
import { saveProfile } from '@/server/actions/profile';
import { profileInput } from './profile-input';
import { SaveFooter } from './save-footer';

export function SkillsForm({ profile }: { profile: ProfileRow }) {
  const router = useRouter();
  const [pending, startTransition] = React.useTransition();
  const [skills, setSkills] = React.useState<string[]>(profile.skills);

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    startTransition(async () => {
      const result = await saveProfile({ ...profileInput(profile), skills });
      if (!result.ok) return void toast.error(result.error);
      toast.success('Skills saved.');
      router.refresh();
    });
  };

  return (
    <Card>
      <form onSubmit={submit} noValidate>
        <CardHeader>
          <div>
            <CardTitle>Skills</CardTitle>
            <CardDescription>Tools, languages and areas you know well. Most important first.</CardDescription>
          </div>
        </CardHeader>
        <CardBody>
          <ChipField
            label="Skills"
            id="skills"
            value={skills}
            onChange={setSkills}
            placeholder="e.g. TypeScript"
            hint="Press Enter after each skill. Up to 30."
            max={30}
          />
        </CardBody>
        <SaveFooter pending={pending} />
      </form>
    </Card>
  );
}

interface ChipFieldProps {
  label: string;
  id: string;
  value: string[];
  onChange: (v: string[]) => void;
  placeholder?: string;
  hint?: string;
  error?: string;
  suggestions?: string[];
  max?: number;
}

/** A labelled ChipInput. */
export function ChipField({ label, id, value, onChange, placeholder, hint, error, suggestions, max }: ChipFieldProps) {
  return (
    <Field label={label} htmlFor={id} hint={hint} error={error}>
      <ChipInput id={id} name={id} value={value} onChange={onChange} placeholder={placeholder} suggestions={suggestions} max={max} />
    </Field>
  );
}
