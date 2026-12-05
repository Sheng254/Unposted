import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ArrowRight, ExternalLink } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Card, CardBody, CardHeader, CardTitle } from '@/components/ui/card';
import { PageHeader } from '@/components/ui/page-header';
import { OutreachEditor } from '@/components/outreach/outreach-editor';
import { formatDate } from '@/lib/format';
import { SIGNAL_KIND_LABEL, SOURCE_LABEL } from '@/lib/labels';
import { requirePageSession } from '@/server/auth';
import type { MailboxStatus } from '@/lib/mailbox';
import { getMailbox } from '@/server/mail';
import { getOutreach, getOutreachThread, getSendAllowance } from '@/server/queries/outreach';

export const metadata: Metadata = { title: 'Draft' };

async function loadMailbox(userId: string): Promise<MailboxStatus | null> {
  try {
    return await getMailbox(userId);
  } catch {
    return null;
  }
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default async function OutreachDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!UUID_RE.test(id)) notFound();

  const { db, userId, profile } = await requirePageSession();
  const [detail, thread, mailbox, allowance] = await Promise.all([
    getOutreach(db, userId, id),
    getOutreachThread(db, userId, id),
    loadMailbox(userId),
    getSendAllowance(db, userId, profile.daily_send_limit),
  ]);
  if (!detail) notFound();

  const { outreach, company, signal } = detail;

  return (
    <div>
      <PageHeader
        eyebrow={
          <nav aria-label="Breadcrumb">
            <Link href="/outreach" className="hover:text-fg">
              Outreach
            </Link>
            <span aria-hidden="true"> / </span>
            <span aria-current="page" className="text-fg-muted">
              {company.name}
            </span>
          </nav>
        }
        title={outreach.sequence > 0 ? `Follow-up to ${company.name}` : `Note to ${company.name}`}
        description={
          outreach.recipient_name
            ? `For ${outreach.recipient_name}${outreach.recipient_role ? `, ${outreach.recipient_role}` : ''}.`
            : 'Add who you’re writing to, read it through, then save it to your Drafts or copy it.'
        }
      />

      <OutreachEditor
        outreach={outreach}
        companyName={company.name}
        thread={thread}
        mailbox={mailbox}
        allowance={{ sentLast24h: allowance.sentLast24h, limit: allowance.limit, remaining: allowance.remaining }}
        aside={
          <Card>
            <CardHeader>
              <CardTitle>Context</CardTitle>
            </CardHeader>
            <CardBody className="flex flex-col gap-3 text-sm">
              {signal ? (
                <div>
                  <p className="mb-1 text-fg-subtle">Based on</p>
                  <Badge className="mb-1.5">{SIGNAL_KIND_LABEL[signal.kind]}</Badge>
                  <a
                    href={signal.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="block text-base font-medium text-fg hover:text-accent hover:underline"
                  >
                    {signal.title}
                    <ExternalLink className="ml-1 inline size-3.5 align-[-2px] text-fg-subtle" aria-hidden="true" />
                    <span className="sr-only"> (opens in a new tab)</span>
                  </a>
                  <p className="mt-0.5 text-fg-subtle">
                    {SOURCE_LABEL[signal.source]}
                    <span aria-hidden="true"> · </span>
                    <time dateTime={signal.published_at}>{formatDate(signal.published_at)}</time>
                  </p>
                </div>
              ) : (
                <p className="text-fg-muted">This draft isn’t tied to a specific signal.</p>
              )}
              <Link href={`/companies/${company.id}`} className="inline-flex items-center gap-1 text-accent hover:underline">
                About {company.name}
                <ArrowRight className="size-3.5" aria-hidden="true" />
              </Link>
            </CardBody>
          </Card>
        }
      />
    </div>
  );
}
