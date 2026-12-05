'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { Card, CardBody, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Field } from '@/components/ui/field';
import { Input, Textarea } from '@/components/ui/input';
import type { ProfileRow } from '@/lib/database.types';
import { saveProfile } from '@/server/actions/profile';
import { cleanLinks, profileInput } from './profile-input';
import { SaveFooter } from './save-footer';

export function AboutForm({ profile }: { profile: ProfileRow }) {
  const router = useRouter();
  const [pending, startTransition] = React.useTransition();
  const [fullName, setFullName] = React.useState(profile.full_name);
  const [headline, setHeadline] = React.useState(profile.headline);
  const [location, setLocation] = React.useState(profile.location);
  const [years, setYears] = React.useState(String(profile.years_experience ?? 0));
  const [summary, setSummary] = React.useState(profile.summary);
  const [links, setLinks] = React.useState({
    github: profile.links?.github ?? '',
    linkedin: profile.links?.linkedin ?? '',
    website: profile.links?.website ?? '',
  });
  const [errors, setErrors] = React.useState<{ name?: string; years?: string }>({});

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const yearsNum = Number(years);
    const next: typeof errors = {};
    if (!fullName.trim()) next.name = 'Add your name so your notes can be signed properly.';
    if (!Number.isInteger(yearsNum) || yearsNum < 0 || yearsNum > 60) next.years = 'Enter a whole number between 0 and 60.';
    setErrors(next);
    if (Object.keys(next).length) return;

    startTransition(async () => {
      const result = await saveProfile({
        ...profileInput(profile),
        full_name: fullName.trim(),
        headline: headline.trim(),
        location: location.trim(),
        years_experience: yearsNum,
        summary: summary.trim(),
        links: cleanLinks(links),
      });
      if (!result.ok) return void toast.error(result.error);
      toast.success('Saved. Your matches will use the updated details.');
      router.refresh();
    });
  };

  const disabled = pending;

  return (
    <Card>
      <form onSubmit={submit} noValidate>
        <CardHeader>
          <div>
            <CardTitle>About you</CardTitle>
            <CardDescription>Used to introduce you in the notes we help you write.</CardDescription>
          </div>
        </CardHeader>
        <CardBody className="flex flex-col gap-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Name" htmlFor="full_name" error={errors.name}>
              <Input id="full_name" value={fullName} onChange={(e) => setFullName(e.target.value)} autoComplete="name" disabled={disabled} aria-invalid={!!errors.name} />
            </Field>
            <Field label="Headline" htmlFor="headline">
              <Input id="headline" value={headline} onChange={(e) => setHeadline(e.target.value)} placeholder="e.g. Backend engineer, payments" disabled={disabled} />
            </Field>
            <Field label="Location" htmlFor="location">
              <Input id="location" value={location} onChange={(e) => setLocation(e.target.value)} placeholder="e.g. Berlin" disabled={disabled} />
            </Field>
            <Field label="Years of experience" htmlFor="years_experience" error={errors.years}>
              <Input
                id="years_experience"
                type="number"
                inputMode="numeric"
                min={0}
                max={60}
                value={years}
                onChange={(e) => setYears(e.target.value)}
                className="tabular"
                disabled={disabled}
                aria-invalid={!!errors.years}
              />
            </Field>
          </div>
          <Field label="Summary" htmlFor="summary" hint="Two or three sentences about your experience.">
            <Textarea id="summary" value={summary} onChange={(e) => setSummary(e.target.value)} disabled={disabled} />
          </Field>
          <div className="grid gap-4 sm:grid-cols-3">
            <Field label="LinkedIn" htmlFor="link_linkedin">
              <Input id="link_linkedin" type="url" value={links.linkedin} onChange={(e) => setLinks({ ...links, linkedin: e.target.value })} placeholder="https://linkedin.com/in/…" disabled={disabled} />
            </Field>
            <Field label="GitHub" htmlFor="link_github">
              <Input id="link_github" type="url" value={links.github} onChange={(e) => setLinks({ ...links, github: e.target.value })} placeholder="https://github.com/…" disabled={disabled} />
            </Field>
            <Field label="Website" htmlFor="link_website">
              <Input id="link_website" type="url" value={links.website} onChange={(e) => setLinks({ ...links, website: e.target.value })} placeholder="https://…" disabled={disabled} />
            </Field>
          </div>
        </CardBody>
        <SaveFooter pending={pending} />
      </form>
    </Card>
  );
}
