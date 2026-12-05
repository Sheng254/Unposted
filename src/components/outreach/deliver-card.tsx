'use client';

import * as React from 'react';
import Link from 'next/link';
import { Copy, Inbox, Mail, Send } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Card, CardBody, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Dialog, DialogClose, DialogContent } from '@/components/ui/dialog';
import { Kbd } from '@/components/ui/kbd';
import { isValidEmail } from '@/lib/checks';
import { draftsName, mailboxPlace, mailboxReady, saveToDraftsLabel, type MailboxStatus } from '@/lib/mailbox';

export interface SendAllowance {
  sentLast24h: number;
  limit: number;
  remaining: number;
}

interface DeliverCardProps {
  /** Null when the connection couldn't be checked. */
  mailbox: MailboxStatus | null;
  allowance: SendAllowance;
  subject: string;
  body: string;
  recipientName: string;
  recipientEmail: string;
  canSend: boolean;
  alreadySent: boolean;
  inDrafts: boolean;
  /** This note is a follow-up in an existing thread. */
  isFollowUp: boolean;
  pending: 'drafts' | 'send' | null;
  onSaveToDrafts: () => void;
  onSend: () => Promise<boolean>;
}

export function DeliverCard({
  mailbox,
  allowance,
  subject,
  body,
  recipientName,
  recipientEmail,
  canSend,
  alreadySent,
  inDrafts,
  isFollowUp,
  pending,
  onSaveToDrafts,
  onSend,
}: DeliverCardProps) {
  const [confirmOpen, setConfirmOpen] = React.useState(false);
  const ready = mailboxReady(mailbox);
  const connected = mailbox?.connected ?? null;
  const drafts = draftsName(connected);
  const place = mailboxPlace(connected);
  const email = recipientEmail.trim();
  const mailto = `mailto:${isValidEmail(email) ? email : ''}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
  const noSendsLeft = allowance.remaining <= 0;

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(`Subject: ${subject}\n\n${body}`);
      toast.success('Copied the subject and message.');
    } catch {
      toast.error('Couldn’t copy automatically. Select the text in the editor and copy it yourself.');
    }
  };

  const sendDisabledReason = alreadySent
    ? 'This note has already been sent.'
    : !canSend
      ? 'Fix the items marked “Must fix” first.'
      : noSendsLeft
        ? `You’ve reached today’s limit of ${allowance.limit} sends. Save to ${drafts} instead, or send tomorrow.`
        : null;

  return (
    <Card>
      <CardHeader>
        <div>
          <CardTitle>Deliver</CardTitle>
          <CardDescription>
            {ready
              ? `From ${connected?.email ?? place}`
              : connected
                ? 'Your connected mailbox needs attention in Settings.'
                : 'Connect your email to save drafts there, or copy the message.'}
          </CardDescription>
        </div>
      </CardHeader>
      <CardBody className="flex flex-col gap-3">
        {ready ? (
          alreadySent ? (
            <p className="text-sm text-fg-muted">This note was sent from {place}.</p>
          ) : (
            <>
              <div>
                <Button
                  variant="primary"
                  className="w-full"
                  onClick={onSaveToDrafts}
                  loading={pending === 'drafts'}
                  disabled={pending !== null}
                >
                  {pending !== 'drafts' && <Inbox aria-hidden="true" />}
                  {inDrafts ? `${saveToDraftsLabel(connected)} again` : saveToDraftsLabel(connected)}
                </Button>
                <p className="mt-1.5 text-sm text-fg-subtle">
                  The safe choice: you review and send it from {place}. <Kbd>⌘</Kbd> <Kbd>Enter</Kbd>
                </p>
              </div>
              <Button
                variant="secondary"
                className="w-full"
                onClick={() => setConfirmOpen(true)}
                disabled={pending !== null || sendDisabledReason !== null}
              >
                <Send aria-hidden="true" />
                Send now
              </Button>
              {sendDisabledReason && <p className="-mt-1.5 text-sm text-fg-subtle">{sendDisabledReason}</p>}
            </>
          )
        ) : connected ? (
          <div className="flex flex-col items-start gap-2">
            <p className="text-sm text-fg-muted">
              {connected.email} is connected, but this server can’t use that provider right now. Disconnect it in Settings
              and connect your email again.
            </p>
            <Button asChild variant="secondary" size="sm">
              <Link href="/settings#email">Open Settings</Link>
            </Button>
          </div>
        ) : mailbox ? (
          <div>
            <Button asChild variant="primary" className="w-full">
              <Link href="/settings#email">
                <Mail aria-hidden="true" />
                Connect your email
              </Link>
            </Button>
            <p className="mt-1.5 text-sm text-fg-subtle">
              Works with Gmail, Outlook, iCloud, Yahoo and most other providers. Nothing is sent without you.
            </p>
          </div>
        ) : (
          <p className="text-sm text-fg-subtle">We couldn’t check your mailbox just now. Copy the message, or refresh to try again.</p>
        )}

        <div className="grid grid-cols-2 gap-2 border-t border-border pt-3">
          <Button variant="secondary" size="sm" onClick={copy}>
            <Copy aria-hidden="true" />
            Copy email
          </Button>
          <Button asChild variant="secondary" size="sm">
            <a href={mailto}>
              <Mail aria-hidden="true" />
              Open in mail app
            </a>
          </Button>
        </div>
      </CardBody>

      <Dialog open={confirmOpen} onOpenChange={setConfirmOpen}>
        <DialogContent
          title={isFollowUp ? 'Send this follow-up now?' : 'Send this note now?'}
          description={`It goes out from ${place} right away and can’t be unsent.${inDrafts ? ` Delete the copy in your ${drafts} so it isn’t sent twice.` : ''}`}
        >
          <dl className="flex flex-col gap-2 rounded-md border border-border bg-surface-2 px-3 py-2.5 text-sm">
            <div className="flex gap-3">
              <dt className="w-16 shrink-0 text-fg-subtle">To</dt>
              <dd className="min-w-0 break-words text-fg">
                {recipientName ? `${recipientName} <${email}>` : email}
              </dd>
            </div>
            <div className="flex gap-3">
              <dt className="w-16 shrink-0 text-fg-subtle">Subject</dt>
              <dd className="min-w-0 break-words text-fg">{subject}</dd>
            </div>
            <div className="flex gap-3">
              <dt className="w-16 shrink-0 text-fg-subtle">Today</dt>
              <dd className="tabular text-fg">
                {allowance.remaining} of {allowance.limit} sends left
              </dd>
            </div>
          </dl>
          <div className="mt-5 flex justify-end gap-2">
            <DialogClose asChild>
              <Button variant="secondary">Cancel</Button>
            </DialogClose>
            <Button
              variant="primary"
              loading={pending === 'send'}
              onClick={async () => {
                const ok = await onSend();
                if (ok) setConfirmOpen(false);
              }}
            >
              {pending !== 'send' && <Send aria-hidden="true" />}
              Send now
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </Card>
  );
}
