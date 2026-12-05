import type { Metadata } from 'next';
import { Card, CardBody, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { PageHeader } from '@/components/ui/page-header';
import { AppearanceControl } from '@/components/settings/appearance-control';
import { DeleteAccount } from '@/components/settings/delete-account';
import { ExportButton } from '@/components/settings/export-button';
import { MailNotice, type MailNoticeProvider, type MailNoticeStatus } from '@/components/settings/mail-notice';
import { MailSection } from '@/components/settings/mail-section';
import { SendLimitForm } from '@/components/settings/send-limit-form';
import { requirePageSession } from '@/server/auth';
import type { MailboxStatus } from '@/lib/mailbox';
import { getMailbox } from '@/server/mail';
import { getSendAllowance } from '@/server/queries/outreach';

export const metadata: Metadata = { title: 'Settings' };

const NOTICE_STATUSES: MailNoticeStatus[] = ['connected', 'error', 'unconfigured', 'denied'];
const NOTICE_PROVIDERS: MailNoticeProvider[] = ['gmail', 'microsoft'];

async function loadMailbox(userId: string): Promise<MailboxStatus | null> {
  try {
    return await getMailbox(userId);
  } catch {
    return null;
  }
}

export default async function SettingsPage({ searchParams }: { searchParams: Promise<{ mail?: string; provider?: string; gmail?: string }> }) {
  const { db, userId, profile, email } = await requirePageSession();
  const [params, mailbox, allowance] = await Promise.all([
    searchParams,
    loadMailbox(userId),
    getSendAllowance(db, userId, profile.daily_send_limit),
  ]);
  const accountEmail = email ?? profile.email ?? '';
  // `?gmail=` is the pre-multi-provider form of `?mail=…&provider=gmail`.
  const notice = NOTICE_STATUSES.find((s) => s === (params.mail ?? params.gmail));
  const noticeProvider = params.gmail ? 'gmail' : (NOTICE_PROVIDERS.find((p) => p === params.provider) ?? null);

  return (
    <div className="max-w-2xl">
      {notice && <MailNotice status={notice} provider={noticeProvider} />}
      <PageHeader title="Settings" />

      <div className="flex flex-col gap-6">
        <Card>
          <CardHeader>
            <div>
              <CardTitle>Appearance</CardTitle>
              <CardDescription>Saved on this device.</CardDescription>
            </div>
          </CardHeader>
          <CardBody>
            <AppearanceControl />
          </CardBody>
        </Card>

        <Card id="email" className="scroll-mt-6">
          <CardHeader>
            <div>
              <CardTitle>Email</CardTitle>
              <CardDescription>Save notes straight to your own Drafts, or send them from your own address.</CardDescription>
            </div>
          </CardHeader>
          <CardBody>
            <MailSection status={mailbox} />
          </CardBody>
        </Card>

        <Card>
          <CardHeader>
            <div>
              <CardTitle>Sending</CardTitle>
              <CardDescription>A cap on how many emails Unposted will send for you in any 24 hours.</CardDescription>
            </div>
          </CardHeader>
          <CardBody className="flex flex-col gap-4">
            <p className="text-base text-fg">
              <span className="tabular font-semibold">{allowance.sentLast24h}</span>
              <span className="text-fg-muted">
                {' '}
                of <span className="tabular">{allowance.limit}</span> sent in the last 24 hours
              </span>
            </p>
            <SendLimitForm targets={profile} />
            <p className="text-sm text-fg-muted">
              To keep your outreach personal, you can only email the same person once every 30 days. Saving to your
              Drafts doesn’t count; only emails sent through Unposted do.
            </p>
          </CardBody>
        </Card>

        <Card>
          <CardHeader>
            <div>
              <CardTitle>Your data</CardTitle>
              <CardDescription>
                Download everything we store about you as a JSON file: your profile, matches and outreach.
              </CardDescription>
            </div>
          </CardHeader>
          <CardBody className="flex flex-wrap items-center justify-between gap-3">
            <div className="min-w-0">
              <p className="text-sm text-fg-subtle">Account email</p>
              <p className="truncate text-base text-fg">{accountEmail || 'No email on this account'}</p>
            </div>
            <ExportButton />
          </CardBody>
        </Card>

        <Card className="border-danger-soft">
          <CardHeader>
            <div>
              <CardTitle>Danger zone</CardTitle>
              <CardDescription>Delete your account and everything in it. This can’t be undone.</CardDescription>
            </div>
          </CardHeader>
          <CardBody className="flex flex-wrap items-center justify-between gap-3">
            <span />
            <DeleteAccount email={accountEmail} />
          </CardBody>
        </Card>
      </div>
    </div>
  );
}
