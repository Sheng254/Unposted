import type { Metadata } from 'next';
import Link from 'next/link';
import { ArrowRight, Building2, CalendarClock, Inbox, PenLine } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import { PageHeader } from '@/components/ui/page-header';
import { Score } from '@/components/ui/score';
import { SIGNAL_KIND_LABEL, STAGE_LABEL, STAGE_TONE } from '@/lib/labels';
import { pluralize, timeAgo } from '@/lib/format';
import { requirePageSession } from '@/server/auth';
import { TopMoves } from '@/components/companies/top-moves';
import { listMatchedCompanies, getLatestIngest, listTopMoves } from '@/server/queries/companies';
import { getSendAllowance, getTodayQueue } from '@/server/queries/outreach';

export const metadata: Metadata = { title: 'Today' };

function greeting(name: string) {
  const hour = new Date().getHours();
  const part = hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening';
  const first = name.split(' ')[0];
  return first ? `${part}, ${first}` : part;
}

function Section({ title, count, href, children }: { title: string; count?: number; href?: string; children: React.ReactNode }) {
  return (
    <section className="mt-8 first:mt-0">
      <div className="mb-2 flex items-center justify-between">
        <h2 className="text-base font-semibold text-fg">
          {title}
          {count !== undefined && <span className="ml-2 font-normal text-fg-subtle tabular">{count}</span>}
        </h2>
        {href && (
          <Link href={href} className="text-sm text-fg-muted hover:text-fg">
            View all
          </Link>
        )}
      </div>
      {children}
    </section>
  );
}

export default async function TodayPage() {
  const session = await requirePageSession();
  const { db, userId, profile } = session;
  const [queue, companies, allowance, ingest, moves] = await Promise.all([
    getTodayQueue(db, userId),
    listMatchedCompanies(db, userId, { limit: 5 }),
    getSendAllowance(db, userId, profile.daily_send_limit),
    getLatestIngest(db),
    listTopMoves(db, userId, 3),
  ]);

  const actionable = [...queue.followUpsDue, ...queue.inDrafts, ...queue.drafts];
  const nothingToDo = actionable.length === 0;

  return (
    <div>
      <PageHeader
        title={greeting(profile.full_name)}
        description={
          nothingToDo
            ? 'Nothing waiting on you. Here are the companies that fit you best right now.'
            : `You have ${pluralize(actionable.length, 'conversation')} waiting on you.`
        }
      />

      {moves.length > 0 && (
        <section className="mb-8" aria-labelledby="top-moves-heading">
          <h2 id="top-moves-heading" className="mb-2 text-base font-semibold text-fg">
            {moves.length === 3 ? 'Your 3 best moves today' : moves.length === 1 ? 'Your best move today' : 'Your best moves today'}
          </h2>
          <TopMoves moves={moves} />
        </section>
      )}

      <dl className="mb-8 grid grid-cols-3 gap-px overflow-hidden rounded-lg border border-border bg-border">
        {[
          { label: 'Sent this week', value: queue.sentLast7d },
          { label: 'Replies', value: queue.repliedTotal },
          { label: 'Sends left today', value: `${allowance.remaining} of ${allowance.limit}` },
        ].map((s) => (
          <div key={s.label} className="bg-surface px-4 py-3">
            <dt className="text-sm text-fg-subtle">{s.label}</dt>
            <dd className="mt-0.5 text-lg font-semibold tabular text-fg">{s.value}</dd>
          </div>
        ))}
      </dl>

      {queue.followUpsDue.length > 0 && (
        <Section title="Follow-ups due" count={queue.followUpsDue.length} href="/outreach?stage=sent">
          <OutreachList items={queue.followUpsDue} icon={CalendarClock} meta={(o) => `Follow up was due ${timeAgo(o.follow_up_at)}`} />
        </Section>
      )}

      {queue.inDrafts.length > 0 && (
        <Section title="Waiting in your Drafts" count={queue.inDrafts.length} href="/outreach?stage=in_drafts">
          <OutreachList items={queue.inDrafts} icon={Inbox} meta={(o) => `Saved ${timeAgo(o.updated_at)} · send it from your mail app when you’re ready`} />
        </Section>
      )}

      {queue.drafts.length > 0 && (
        <Section title="Drafts to finish" count={queue.drafts.length} href="/outreach?stage=draft">
          <OutreachList items={queue.drafts} icon={PenLine} meta={(o) => `Edited ${timeAgo(o.updated_at)}`} />
        </Section>
      )}

      <Section title="Best fits right now" href="/companies">
        {companies.length === 0 ? (
          <EmptyState
            icon={Building2}
            title="No matched companies yet"
            description={
              ingest.lastOkAt
                ? 'None of the recent signals fit your targets closely. Broaden your target roles or industries in your profile.'
                : 'Signals haven’t been collected yet. Refresh signals from the Companies page to get your first matches.'
            }
            action={
              <Button asChild variant="secondary">
                <Link href={ingest.lastOkAt ? '/profile' : '/companies'}>{ingest.lastOkAt ? 'Edit targets' : 'Go to Companies'}</Link>
              </Button>
            }
          />
        ) : (
          <Card className="divide-y divide-border overflow-hidden">
            {companies.map(({ company, match, latestSignal }) => (
              <Link
                key={company.id}
                href={`/companies/${company.id}`}
                className="group flex items-center gap-4 px-4 py-3 hover:bg-surface-2"
              >
                <Score value={match.score} />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-base font-medium text-fg">{company.name}</p>
                  <p className="truncate text-sm text-fg-muted">{match.reasons[0]?.label ?? latestSignal?.title}</p>
                </div>
                {latestSignal && <Badge className="hidden sm:inline-flex">{SIGNAL_KIND_LABEL[latestSignal.kind]}</Badge>}
                <ArrowRight className="size-4 text-fg-subtle group-hover:text-fg" aria-hidden="true" />
              </Link>
            ))}
          </Card>
        )}
      </Section>
    </div>
  );
}

type QueueItem = Awaited<ReturnType<typeof getTodayQueue>>['drafts'][number];

function OutreachList({
  items,
  icon: Icon,
  meta,
}: {
  items: QueueItem[];
  icon: React.ComponentType<{ className?: string }>;
  meta: (o: QueueItem) => string;
}) {
  return (
    <Card className="divide-y divide-border overflow-hidden">
      {items.map((o) => (
        <Link key={o.id} href={`/outreach/${o.id}`} className="group flex items-center gap-3 px-4 py-3 hover:bg-surface-2">
          <Icon className="size-4 shrink-0 text-fg-subtle" />
          <div className="min-w-0 flex-1">
            <p className="truncate text-base font-medium text-fg">
              {o.company?.name ?? 'Company'}
              {o.recipient_name && <span className="font-normal text-fg-muted"> · {o.recipient_name}</span>}
            </p>
            <p className="truncate text-sm text-fg-muted">{meta(o)}</p>
          </div>
          <Badge tone={STAGE_TONE[o.stage]}>{STAGE_LABEL[o.stage]}</Badge>
        </Link>
      ))}
    </Card>
  );
}
