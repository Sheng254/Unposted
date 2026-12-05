'use client';

import * as React from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { ArrowRight, PenLine } from 'lucide-react';
import { Button, type ButtonProps } from '@/components/ui/button';
import { createDraft } from '@/server/actions/outreach';

interface DraftOutreachButtonProps {
  companyId: string;
  existingOutreachId: string | null;
  /** Enough other people are already writing to this company. */
  paused?: boolean;
  size?: ButtonProps['size'];
}

/** Writes a first draft grounded in the latest signal and your profile, then opens the editor. */
export function DraftOutreachButton({ companyId, existingOutreachId, paused = false, size }: DraftOutreachButtonProps) {
  const router = useRouter();
  const [pending, startTransition] = React.useTransition();

  if (existingOutreachId) {
    return (
      <Button asChild variant="primary" size={size}>
        <Link href={`/outreach/${existingOutreachId}`}>
          Open existing draft
          <ArrowRight aria-hidden="true" />
        </Link>
      </Button>
    );
  }

  if (paused) {
    return (
      <span className="flex items-center gap-3">
        <span id={`paused-${companyId}`} className="text-sm text-fg-muted">
          Others are already writing to them
        </span>
        <Button variant="primary" size={size} disabled aria-describedby={`paused-${companyId}`}>
          <PenLine aria-hidden="true" />
          Paused for now
        </Button>
      </span>
    );
  }

  const run = () =>
    startTransition(async () => {
      const result = await createDraft(companyId);
      if (!result.ok) {
        toast.error(result.error);
        return;
      }
      if (result.data.suggestedRole) toast.success(`Draft ready. Look for the ${result.data.suggestedRole} to send it to.`);
      router.push(`/outreach/${result.data.id}`);
    });

  return (
    <Button variant="primary" size={size} onClick={run} loading={pending}>
      {!pending && <PenLine aria-hidden="true" />}
      {pending ? 'Writing your draft…' : 'Draft outreach'}
    </Button>
  );
}
