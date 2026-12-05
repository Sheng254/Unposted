'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { Briefcase, FileUp } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardBody, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Dialog, DialogClose, DialogContent, DialogTrigger } from '@/components/ui/dialog';
import { EmptyState } from '@/components/ui/empty-state';
import { ResumeInput } from '@/components/onboarding/resume-input';
import type { ExperienceItem, ProfileRow } from '@/lib/database.types';

function dates(item: ExperienceItem) {
  const start = item.start.trim();
  const end = item.end.trim() || (start ? 'Present' : '');
  return [start, end].filter(Boolean).join(' – ');
}

export function ExperienceCard({ profile }: { profile: ProfileRow }) {
  const router = useRouter();
  const [open, setOpen] = React.useState(false);
  const experience = profile.experience;

  // importResume saves the parsed details itself; refresh to show them.
  const onImported = () => {
    setOpen(false);
    toast.success('Resume imported. Check the details below.');
    router.refresh();
  };

  const replaceButton = (
    <DialogTrigger asChild>
      <Button variant="secondary" size="sm">
        <FileUp />
        {experience.length ? 'Replace from resume' : 'Add from resume'}
      </Button>
    </DialogTrigger>
  );

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <Card>
        <CardHeader>
          <div>
            <CardTitle>Experience</CardTitle>
            <CardDescription>Taken from your resume. Upload a newer one to replace it.</CardDescription>
          </div>
          {experience.length > 0 && replaceButton}
        </CardHeader>
        <CardBody>
          {experience.length === 0 ? (
            <EmptyState
              icon={Briefcase}
              title="No work history yet"
              description="Add your resume and we’ll pull out your roles and highlights. You can edit the details afterwards."
              action={replaceButton}
            />
          ) : (
            <ol className="flex flex-col divide-y divide-border">
              {experience.map((item, i) => (
                <li key={`${item.company}-${item.title}-${i}`} className="py-3 first:pt-0 last:pb-0">
                  <div className="flex flex-wrap items-baseline justify-between gap-x-3">
                    <p className="text-base font-medium text-fg">
                      {item.title || 'Role'}
                      {item.company && <span className="font-normal text-fg-muted"> · {item.company}</span>}
                    </p>
                    {dates(item) && <p className="tabular text-sm text-fg-subtle">{dates(item)}</p>}
                  </div>
                  {item.highlights.length > 0 && (
                    <ul className="mt-1.5 flex list-disc flex-col gap-1 pl-5 text-sm text-fg-muted marker:text-fg-subtle">
                      {item.highlights.map((h, j) => (
                        <li key={j}>{h}</li>
                      ))}
                    </ul>
                  )}
                </li>
              ))}
            </ol>
          )}
        </CardBody>
      </Card>

      <DialogContent
        title="Replace from resume"
        description="We’ll read your resume again and update your details, skills and experience. Your targets stay as they are."
      >
        <ResumeInput
          submitLabel="Replace"
          secondaryAction={
            <DialogClose asChild>
              <Button type="button" variant="ghost">
                Cancel
              </Button>
            </DialogClose>
          }
          onImported={onImported}
        />
      </DialogContent>
    </Dialog>
  );
}
