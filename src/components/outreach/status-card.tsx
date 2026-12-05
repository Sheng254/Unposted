'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { ChevronDown, ExternalLink, Trash2, X } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardBody, CardHeader, CardTitle } from '@/components/ui/card';
import { Dialog, DialogClose, DialogContent } from '@/components/ui/dialog';
import { Field } from '@/components/ui/field';
import { Input, Select, Textarea } from '@/components/ui/input';
import type { OutreachRow, OutreachStage } from '@/lib/database.types';
import { formatDate } from '@/lib/format';
import { STAGE_LABEL, STAGE_TONE } from '@/lib/labels';
import { deleteOutreach, setFollowUp, setStage } from '@/server/actions/outreach';

type EditableStage = 'draft' | 'replied' | 'closed';

interface StatusCardProps {
  outreach: Pick<OutreachRow, 'id' | 'stage' | 'follow_up_at' | 'sent_at' | 'replied_at' | 'thread_id' | 'mail_provider'>;
  companyName: string;
  notes: string;
  onNotesChange: (value: string) => void;
  onNotesBlur: () => void;
}

/** Follow-up dates are stored at noon UTC so the calendar day is the same in nearly every time zone. */
function toDateInput(iso: string | null): string {
  return iso ? iso.slice(0, 10) : '';
}

export function StatusCard({ outreach, companyName, notes, onNotesChange, onNotesBlur }: StatusCardProps) {
  const router = useRouter();
  const [pending, startTransition] = React.useTransition();
  const [deleting, startDelete] = React.useTransition();
  const [deleteOpen, setDeleteOpen] = React.useState(false);
  const [followUp, setFollowUpValue] = React.useState(toDateInput(outreach.follow_up_at));
  const [lastFollowUp, setLastFollowUp] = React.useState(outreach.follow_up_at);

  if (outreach.follow_up_at !== lastFollowUp) {
    setLastFollowUp(outreach.follow_up_at);
    setFollowUpValue(toDateInput(outreach.follow_up_at));
  }

  const stageOptions: EditableStage[] = outreach.sent_at ? ['replied', 'closed'] : ['draft', 'replied', 'closed'];
  const stageLocked = outreach.stage === 'in_drafts' || outreach.stage === 'sent';
  const gmailThread = outreach.mail_provider === 'gmail' && outreach.thread_id ? outreach.thread_id : null;

  const changeStage = (next: OutreachStage) =>
    startTransition(async () => {
      if (next === outreach.stage || next === 'in_drafts' || next === 'sent') return;
      const result = await setStage(outreach.id, next);
      if (!result.ok) {
        toast.error(result.error);
        return;
      }
      toast.success(`Marked as ${STAGE_LABEL[next]}.`);
      router.refresh();
    });

  const changeFollowUp = (value: string) => {
    setFollowUpValue(value);
    startTransition(async () => {
      const iso = value ? `${value}T12:00:00.000Z` : null;
      const result = await setFollowUp(outreach.id, iso);
      if (!result.ok) {
        toast.error(result.error);
        setFollowUpValue(toDateInput(outreach.follow_up_at));
        return;
      }
      toast.success(iso ? `Follow-up set for ${formatDate(iso)}.` : 'Follow-up cleared.');
      router.refresh();
    });
  };

  const remove = () =>
    startDelete(async () => {
      const result = await deleteOutreach(outreach.id);
      if (!result.ok) {
        toast.error(result.error);
        return;
      }
      setDeleteOpen(false);
      toast.success('Draft deleted.');
      router.push('/outreach');
      router.refresh();
    });

  return (
    <Card>
      <CardHeader>
        <CardTitle>Status</CardTitle>
        <Badge tone={STAGE_TONE[outreach.stage]}>{STAGE_LABEL[outreach.stage]}</Badge>
      </CardHeader>
      <CardBody className="flex flex-col gap-4">
        <Field
          label="Stage"
          htmlFor="outreach-stage"
          hint={stageLocked ? 'Set when you save or send. Change it when you hear back or decide to stop.' : undefined}
        >
          <div className="relative">
            <Select
              id="outreach-stage"
              value={outreach.stage}
              disabled={pending}
              onChange={(e) => changeStage(e.target.value as OutreachStage)}
            >
              {stageLocked && (
                <option value={outreach.stage} disabled>
                  {STAGE_LABEL[outreach.stage]}
                </option>
              )}
              {stageOptions.map((s) => (
                <option key={s} value={s}>
                  {STAGE_LABEL[s]}
                </option>
              ))}
            </Select>
            <ChevronDown className="pointer-events-none absolute right-2 top-1/2 size-4 -translate-y-1/2 text-fg-subtle" aria-hidden="true" />
          </div>
        </Field>

        <Field label="Follow up on" htmlFor="outreach-follow-up" hint="We’ll remind you on Today when it’s due.">
          <div className="flex items-center gap-1">
            <Input
              id="outreach-follow-up"
              type="date"
              value={followUp}
              disabled={pending}
              onChange={(e) => changeFollowUp(e.target.value)}
            />
            {followUp && (
              <Button variant="ghost" size="icon" aria-label="Clear follow-up date" onClick={() => changeFollowUp('')} disabled={pending}>
                <X aria-hidden="true" />
              </Button>
            )}
          </div>
        </Field>

        <Field label="Private notes" htmlFor="outreach-notes" hint="Only you see these.">
          <Textarea
            id="outreach-notes"
            value={notes}
            rows={3}
            onChange={(e) => onNotesChange(e.target.value)}
            onBlur={onNotesBlur}
            placeholder="Who referred you, what to mention next time…"
            className="min-h-20"
          />
        </Field>

        {(outreach.sent_at || outreach.replied_at || gmailThread) && (
          <dl className="flex flex-col gap-2 border-t border-border pt-3 text-sm">
            {outreach.sent_at && (
              <div className="flex justify-between gap-3">
                <dt className="text-fg-subtle">Sent</dt>
                <dd className="text-fg">
                  <time dateTime={outreach.sent_at}>{formatDate(outreach.sent_at)}</time>
                </dd>
              </div>
            )}
            {outreach.replied_at && (
              <div className="flex justify-between gap-3">
                <dt className="text-fg-subtle">Reply found</dt>
                <dd className="text-fg">
                  <time dateTime={outreach.replied_at}>{formatDate(outreach.replied_at)}</time>
                </dd>
              </div>
            )}
            {gmailThread && (
              <div className="flex justify-between gap-3">
                <dt className="text-fg-subtle">Gmail</dt>
                <dd>
                  <a
                    href={`https://mail.google.com/mail/u/0/#all/${encodeURIComponent(gmailThread)}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 text-accent hover:underline"
                  >
                    Open thread
                    <ExternalLink className="size-3.5" aria-hidden="true" />
                    <span className="sr-only">(opens in a new tab)</span>
                  </a>
                </dd>
              </div>
            )}
          </dl>
        )}

        <div className="border-t border-border pt-3">
          <Button variant="ghost" size="sm" onClick={() => setDeleteOpen(true)} className="hover:text-danger">
            <Trash2 aria-hidden="true" />
            Delete
          </Button>
        </div>
      </CardBody>

      <Dialog open={deleteOpen} onOpenChange={setDeleteOpen}>
        <DialogContent
          title="Delete this outreach?"
          description={`Your note to ${companyName} and its notes are removed from Unposted. This can’t be undone. Anything already in your mailbox stays there.`}
        >
          <div className="flex justify-end gap-2">
            <DialogClose asChild>
              <Button variant="secondary">Cancel</Button>
            </DialogClose>
            <Button variant="danger" onClick={remove} loading={deleting}>
              Delete
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </Card>
  );
}
