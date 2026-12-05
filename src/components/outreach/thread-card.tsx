'use client';

import * as React from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { MessageSquarePlus } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardBody, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import type { OutreachRow } from '@/lib/database.types';
import { formatDate } from '@/lib/format';
import { STAGE_LABEL, STAGE_TONE } from '@/lib/labels';
import { mailboxReady, type MailboxStatus } from '@/lib/mailbox';
import { createFollowUp } from '@/server/actions/outreach';
import { CheckRepliesButton } from './check-replies-button';

export type ThreadItem = Pick<OutreachRow, 'id' | 'parent_id' | 'sequence' | 'stage' | 'sent_at' | 'follow_up_at' | 'created_at'>;

/** Matches MAX_FOLLOW_UPS on the server. */
const MAX_FOLLOW_UPS = 2;

interface ThreadCardProps {
  currentId: string;
  /** The first note and its follow-ups, oldest first. */
  thread: ThreadItem[];
  mailbox: MailboxStatus | null;
}

function itemLabel(item: ThreadItem): string {
  return item.parent_id ? `Follow-up ${item.sequence}` : 'First note';
}

export function ThreadCard({ currentId, thread, mailbox }: ThreadCardProps) {
  const router = useRouter();
  const [pending, startTransition] = React.useTransition();

  const root = thread.find((t) => !t.parent_id) ?? thread[0];
  if (!root) return null;
  const followUps = thread.filter((t) => t.parent_id);
  if (!root.sent_at && followUps.length === 0) return null;

  const waiting = followUps.find((f) => f.stage === 'draft' || f.stage === 'in_drafts');
  const rootOpen = root.stage === 'sent' && !!root.sent_at;
  const canDraft = rootOpen && !waiting && followUps.length < MAX_FOLLOW_UPS;
  const ready = mailboxReady(mailbox);
  const canCheck = ready && rootOpen && mailbox.connected.canReadReplies;

  const draftFollowUp = () =>
    startTransition(async () => {
      const result = await createFollowUp(root.id);
      if (!result.ok) return void toast.error(result.error);
      toast.success(result.data.existing ? 'You already have a follow-up draft. Opening it.' : 'Drafted a follow-up. Read it through before sending.');
      router.push(`/outreach/${result.data.id}`);
      router.refresh();
    });

  return (
    <Card>
      <CardHeader>
        <div>
          <CardTitle>Thread</CardTitle>
          <CardDescription>
            {root.stage === 'replied'
              ? 'They replied. No more follow-ups needed.'
              : rootOpen && root.follow_up_at
                ? `Next follow-up suggested for ${formatDate(root.follow_up_at)}.`
                : 'Your first note and any follow-ups.'}
          </CardDescription>
        </div>
      </CardHeader>
      <CardBody className="flex flex-col gap-3">
        <ol className="flex flex-col gap-2 text-sm">
          {thread.map((item) => {
            const current = item.id === currentId;
            const when = item.sent_at ? `Sent ${formatDate(item.sent_at)}` : `Drafted ${formatDate(item.created_at)}`;
            return (
              <li key={item.id} className="flex items-center justify-between gap-3">
                <div className="min-w-0">
                  {current ? (
                    <span className="font-medium text-fg" aria-current="page">
                      {itemLabel(item)}
                    </span>
                  ) : (
                    <Link href={`/outreach/${item.id}`} className="font-medium text-accent hover:underline">
                      {itemLabel(item)}
                    </Link>
                  )}
                  <p className="text-fg-subtle">{when}</p>
                </div>
                <Badge tone={STAGE_TONE[item.stage]}>{STAGE_LABEL[item.stage]}</Badge>
              </li>
            );
          })}
        </ol>

        {(canDraft || canCheck || (waiting && waiting.id !== currentId)) && (
          <div className="flex flex-col gap-2 border-t border-border pt-3">
            {waiting && waiting.id !== currentId && (
              <Button asChild variant="primary" size="sm">
                <Link href={`/outreach/${waiting.id}`}>Open follow-up draft</Link>
              </Button>
            )}
            {canDraft && (
              <Button variant="secondary" size="sm" className="w-full" onClick={draftFollowUp} loading={pending}>
                {!pending && <MessageSquarePlus aria-hidden="true" />}
                Draft a follow-up
              </Button>
            )}
            {canCheck && <CheckRepliesButton size="sm" className="w-full" />}
          </div>
        )}

        {ready && rootOpen && !mailbox.connected.canReadReplies && (
          <p className="text-sm text-fg-subtle">
            Unposted can’t read your inbox with the access you granted. When they answer, set the stage to Replied.
          </p>
        )}
        {followUps.length >= MAX_FOLLOW_UPS && rootOpen && !waiting && (
          <p className="text-sm text-fg-subtle">You’ve followed up twice. If they haven’t replied, move on to the next company.</p>
        )}
      </CardBody>
    </Card>
  );
}
