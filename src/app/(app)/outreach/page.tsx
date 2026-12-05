import type { Metadata } from 'next';
import Link from 'next/link';
import { CalendarClock, Send } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import { PageHeader } from '@/components/ui/page-header';
import { RowNav } from '@/components/companies/row-nav';
import { cn } from '@/lib/cn';
import type { OutreachStage } from '@/lib/database.types';
import { formatDate, timeAgo } from '@/lib/format';
import { STAGE_LABEL, STAGE_TONE } from '@/lib/labels';
import { CheckRepliesButton } from '@/components/outreach/check-replies-button';
import { mailboxReady } from '@/lib/mailbox';
import { requirePageSession } from '@/server/auth';
import { getMailbox } from '@/server/mail';
import { listOutreach } from '@/server/queries/outreach';

export const metadata: Metadata = { title: 'Outreach' };

const TABS: { stage: OutreachStage | null; label: string }[] = [
  { stage: null, label: 'All' },
  { stage: 'draft', label: 'Draft' },
  { stage: 'in_drafts', label: 'In Drafts' },
  { stage: 'sent', label: 'Sent' },
  { stage: 'replied', label: 'Replied' },
  { stage: 'closed', label: 'Closed' },
];

const STAGES = new Set<string>(TABS.map((t) => t.stage).filter(Boolean) as string[]);

export default async function OutreachPage({ searchParams }: { searchParams: Promise<{ stage?: string | string[] }> }) {
  const raw = (await searchParams).stage;
  const stageParam = Array.isArray(raw) ? raw[0] : raw;
  const stage = stageParam && STAGES.has(stageParam) ? (stageParam as OutreachStage) : null;

  const { db, userId } = await requirePageSession();
  const [all, mailbox] = await Promise.all([listOutreach(db, userId, {}), getMailbox(userId).catch(() => null)]);
  const canCheckReplies =
    mailboxReady(mailbox) && mailbox.connected.canReadReplies && all.some((o) => o.stage === 'sent');
  const items = stage ? all.filter((o) => o.stage === stage) : all;
  const counts = all.reduce<Partial<Record<OutreachStage, number>>>((acc, o) => {
    acc[o.stage] = (acc[o.stage] ?? 0) + 1;
    return acc;
  }, {});
  const now = Date.now();

  return (
    <div>
      <PageHeader
        title="Outreach"
        description="Every note you’ve drafted, saved to your Drafts or sent, with what to do next."
        actions={
          all.length > 0 ? (
            <div className="flex flex-wrap gap-2">
              {canCheckReplies && <CheckRepliesButton />}
              <Button asChild variant="secondary">
                <Link href="/companies">Find companies</Link>
              </Button>
            </div>
          ) : undefined
        }
      />

      {all.length === 0 ? (
        <EmptyState
          icon={Send}
          title="No outreach yet"
          description="Pick a company that fits you and choose Draft outreach. Your drafts and sent notes will be tracked here."
          action={
            <Button asChild variant="primary">
              <Link href="/companies">Go to Companies</Link>
            </Button>
          }
        />
      ) : (
        <>
          <nav aria-label="Filter by stage" className="mb-4 flex gap-4 overflow-x-auto border-b border-border text-sm">
            {TABS.map((t) => {
              const active = stage === t.stage;
              const count = t.stage ? (counts[t.stage] ?? 0) : all.length;
              return (
                <Link
                  key={t.label}
                  href={t.stage ? `/outreach?stage=${t.stage}` : '/outreach'}
                  scroll={false}
                  aria-current={active ? 'page' : undefined}
                  className={cn(
                    '-mb-px flex h-8 shrink-0 items-center gap-1.5 border-b-2 transition-colors',
                    active ? 'border-fg font-medium text-fg' : 'border-transparent text-fg-muted hover:text-fg',
                  )}
                >
                  {t.label}
                  <span className="tabular text-fg-subtle">{count}</span>
                </Link>
              );
            })}
          </nav>

          {items.length === 0 ? (
            <EmptyState
              icon={Send}
              title={`Nothing in ${stage ? STAGE_LABEL[stage] : 'this stage'}`}
              description="Outreach moves here as you save, send and hear back. Check another stage, or see everything."
              action={
                <Button asChild variant="secondary">
                  <Link href="/outreach">Show all</Link>
                </Button>
              }
            />
          ) : (
            <RowNav>
              <Card className="divide-y divide-border overflow-hidden">
                {items.map((o) => {
                  const open = o.stage !== 'replied' && o.stage !== 'closed';
                  const overdue = open && o.follow_up_at !== null && new Date(o.follow_up_at).getTime() < now;
                  return (
                    <Link
                      key={o.id}
                      href={`/outreach/${o.id}`}
                      data-row-link
                      className="flex items-center gap-4 px-4 py-3 outline-offset-[-2px] hover:bg-surface-2 focus-visible:bg-surface-2"
                    >
                      <div className="min-w-0 flex-1">
                        <p className="flex min-w-0 items-baseline gap-2">
                          <span className="truncate text-base font-medium text-fg">{o.company?.name ?? 'Company removed'}</span>
                          {o.sequence > 0 && <span className="shrink-0 text-sm text-fg-subtle">Follow-up {o.sequence}</span>}
                          {o.recipient_name || o.recipient_email ? (
                            <span className="truncate text-sm text-fg-muted">{o.recipient_name || o.recipient_email}</span>
                          ) : (
                            <span className="shrink-0 text-sm text-fg-subtle">No recipient yet</span>
                          )}
                        </p>
                        <p className="truncate text-sm text-fg-muted">{o.subject || 'No subject yet'}</p>
                      </div>
                      <div className="flex shrink-0 flex-col items-end gap-1">
                        <Badge tone={STAGE_TONE[o.stage]}>{STAGE_LABEL[o.stage]}</Badge>
                        <span className="text-xs text-fg-subtle">
                          <time dateTime={o.updated_at}>{timeAgo(o.updated_at)}</time>
                        </span>
                      </div>
                      {o.follow_up_at && open && (
                        <Badge tone={overdue ? 'warning' : 'outline'} className="hidden sm:inline-flex">
                          <CalendarClock aria-hidden="true" />
                          {overdue ? 'Follow up overdue' : `Follow up ${formatDate(o.follow_up_at)}`}
                        </Badge>
                      )}
                    </Link>
                  );
                })}
              </Card>
            </RowNav>
          )}
        </>
      )}
    </div>
  );
}
