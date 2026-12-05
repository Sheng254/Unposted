'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { AlertTriangle, CheckCircle2, Mail } from 'lucide-react';
import { Button } from '@/components/ui/button';
import type { MailProvider } from '@/lib/database.types';
import { PROVIDER_CHOICE_LABEL, type ConnectedMailbox, type MailboxStatus } from '@/lib/mailbox';
import { testMailbox } from '@/server/actions/mailbox';
import { ImapForm } from './imap-form';
import { MailDisconnect } from './mail-disconnect';

const CONNECT_URL: Record<Exclude<MailProvider, 'imap'>, string> = {
  gmail: '/api/gmail/connect',
  microsoft: '/api/mail/microsoft/connect',
};

const CHOICE_DETAIL: Record<MailProvider, string> = {
  gmail: 'Sign in with Google. Unposted can create drafts and send mail you approve.',
  microsoft: 'Outlook.com, Hotmail and work or school Microsoft 365 accounts.',
  imap: 'iCloud, Yahoo, Fastmail, Zoho, AOL, GMX, Proton Mail Bridge or any provider with IMAP, using an app password.',
};

const UNCONFIGURED_REASON: Record<Exclude<MailProvider, 'imap'>, string> = {
  gmail: 'Not available yet: whoever runs this server needs to add Google sign-in keys.',
  microsoft: 'Not available yet: whoever runs this server needs to add Microsoft sign-in keys.',
};

export function MailSection({ status }: { status: MailboxStatus | null }) {
  if (!status) {
    return (
      <p className="rounded-md bg-warning-soft px-3 py-2 text-sm text-warning-soft-fg" role="status">
        We couldn’t check your email connection just now. Refresh the page to try again.
      </p>
    );
  }
  if (status.connected) return <Connected mailbox={status.connected} />;
  return <Choices configured={status.configured} />;
}

function Connected({ mailbox }: { mailbox: ConnectedMailbox }) {
  const router = useRouter();
  const [testing, startTest] = React.useTransition();
  const providerLabel =
    mailbox.provider === 'imap' ? (mailbox.name ? `${mailbox.name} (IMAP)` : 'Email (IMAP)') : PROVIDER_CHOICE_LABEL[mailbox.provider];

  const test = () =>
    startTest(async () => {
      const result = await testMailbox();
      if (!result.ok) return void toast.error(result.error);
      toast.success(result.data.message);
      router.refresh();
    });

  const revokeHint =
    mailbox.provider === 'imap'
      ? 'To fully revoke access, also delete the app password at your provider.'
      : 'You can also remove Unposted from your account’s connected apps.';

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-2">
          {mailbox.usable ? (
            <CheckCircle2 className="size-4 shrink-0 text-success" aria-hidden="true" />
          ) : (
            <AlertTriangle className="size-4 shrink-0 text-warning" aria-hidden="true" />
          )}
          <div className="min-w-0">
            <p className="truncate text-base font-medium text-fg">{mailbox.email}</p>
            <p className="truncate text-sm text-fg-muted">
              {providerLabel}
              {mailbox.host ? ` · ${mailbox.host}` : ''}
            </p>
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          {mailbox.usable && (
            <Button variant="ghost" onClick={test} loading={testing}>
              Test connection
            </Button>
          )}
          <MailDisconnect email={mailbox.email} detail={revokeHint} />
        </div>
      </div>
      {mailbox.usable ? (
        <p className="text-sm text-fg-muted">
          Notes you save go to this account’s Drafts.{' '}
          {mailbox.canReadReplies
            ? 'Unposted also checks the inbox for replies from people you’ve emailed.'
            : 'Unposted can’t read this inbox, so mark notes Replied yourself when people answer.'}
        </p>
      ) : (
        <p className="rounded-md bg-warning-soft px-3 py-2 text-sm text-warning-soft-fg" role="status">
          This server no longer supports {providerLabel}. Disconnect it, then connect your email another way.
        </p>
      )}
    </div>
  );
}

function Choices({ configured }: { configured: MailProvider[] }) {
  const [imapOpen, setImapOpen] = React.useState(false);

  return (
    <div className="flex flex-col gap-4">
      <p className="text-sm text-fg-muted">
        Unposted saves notes to your Drafts so you can review and send them yourself. Sending straight away is optional and
        always asks you first.
      </p>
      <ul className="divide-y divide-border rounded-md border border-border">
        {(['gmail', 'microsoft'] as const).map((p) => {
          const available = configured.includes(p);
          return (
            <li key={p} className="flex flex-wrap items-center justify-between gap-3 px-3 py-3">
              <div className="min-w-0 flex-1">
                <p className="text-base font-medium text-fg">{PROVIDER_CHOICE_LABEL[p]}</p>
                <p className="text-sm text-fg-muted">{available ? CHOICE_DETAIL[p] : UNCONFIGURED_REASON[p]}</p>
              </div>
              {available ? (
                <Button asChild variant="secondary">
                  <a href={CONNECT_URL[p]}>
                    <Mail aria-hidden="true" />
                    Connect
                  </a>
                </Button>
              ) : (
                <Button variant="secondary" disabled>
                  <Mail aria-hidden="true" />
                  Connect
                </Button>
              )}
            </li>
          );
        })}
        <li className="flex flex-col gap-3 px-3 py-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="min-w-0 flex-1">
              <p className="text-base font-medium text-fg">{PROVIDER_CHOICE_LABEL.imap}</p>
              <p className="text-sm text-fg-muted">{CHOICE_DETAIL.imap}</p>
            </div>
            {!imapOpen && (
              <Button variant="secondary" onClick={() => setImapOpen(true)} aria-expanded={false}>
                <Mail aria-hidden="true" />
                Set up
              </Button>
            )}
          </div>
          {imapOpen && <ImapForm onCancel={() => setImapOpen(false)} />}
        </li>
      </ul>
    </div>
  );
}
