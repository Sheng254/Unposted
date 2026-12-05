'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { Building2, Check, ThumbsDown, ThumbsUp, UserX } from 'lucide-react';
import { cn } from '@/lib/cn';
import { giveFeedback, undoFeedback, type CompanyFeedbackKind } from '@/server/actions/feedback';

const OPTIONS: { kind: CompanyFeedbackKind; label: string; icon: React.ComponentType<{ className?: string }>; done: string }[] = [
  { kind: 'relevant', label: 'Relevant', icon: ThumbsUp, done: 'Thanks. This counts toward the accuracy of the source that reported it.' },
  { kind: 'not_relevant', label: 'Not relevant', icon: ThumbsDown, done: 'Got it. This company is hidden from your list.' },
  { kind: 'wrong_company', label: 'Wrong company', icon: Building2, done: 'Thanks. We’ll use this to fix how we name companies.' },
  { kind: 'not_hiring', label: 'Not hiring', icon: UserX, done: 'Thanks. This counts against the source that reported it.' },
];

interface FeedbackControlsProps {
  companyId: string;
  /** Kinds this user has already given for the company. */
  given: string[];
  /** Latest signal, so the feedback is tied to what the user was looking at. */
  signalId: string | null;
}

/** "Is this right?" buttons on the company page. Each toggles; feedback feeds the per-source precision on the quality page. */
export function FeedbackControls({ companyId, given, signalId }: FeedbackControlsProps) {
  const router = useRouter();
  const [pending, startTransition] = React.useTransition();
  const [active, setActive] = React.useState<Set<string>>(() => new Set(given));
  const [busyKind, setBusyKind] = React.useState<CompanyFeedbackKind | null>(null);

  const toggle = (kind: CompanyFeedbackKind, done: string) => {
    const on = active.has(kind);
    setBusyKind(kind);
    startTransition(async () => {
      const result = on ? await undoFeedback(companyId, kind) : await giveFeedback(companyId, kind, signalId);
      setBusyKind(null);
      if (!result.ok) {
        toast.error(result.error);
        return;
      }
      setActive((prev) => {
        const next = new Set(prev);
        if (on) next.delete(kind);
        else {
          next.add(kind);
          if (kind === 'relevant') next.delete('not_relevant');
          if (kind === 'not_relevant') next.delete('relevant');
        }
        return next;
      });
      toast.success(on ? 'Feedback removed.' : done);
      router.refresh();
    });
  };

  return (
    <div>
      <p className="text-sm font-medium text-fg">Is this right?</p>
      <p className="mt-0.5 text-sm text-fg-muted">Your answers are used to measure how accurate each source is. “Not relevant” also hides the company from your list.</p>
      <div className="mt-3 flex flex-wrap gap-1.5" role="group" aria-label="Feedback on this company">
        {OPTIONS.map(({ kind, label, icon: Icon, done }) => {
          const on = active.has(kind);
          return (
            <button
              key={kind}
              type="button"
              aria-pressed={on}
              disabled={pending}
              onClick={() => toggle(kind, done)}
              className={cn(
                'inline-flex h-7 items-center gap-1.5 rounded-md border px-2.5 text-sm transition-colors disabled:pointer-events-none disabled:opacity-50',
                on
                  ? 'border-accent bg-accent-soft font-medium text-accent-soft-fg'
                  : 'border-border-strong bg-surface text-fg-muted hover:bg-surface-2 hover:text-fg',
                busyKind === kind && 'opacity-60',
              )}
            >
              {on ? <Check className="size-3.5" aria-hidden="true" /> : <Icon className="size-3.5" aria-hidden="true" />}
              {label}
            </button>
          );
        })}
      </div>
    </div>
  );
}
