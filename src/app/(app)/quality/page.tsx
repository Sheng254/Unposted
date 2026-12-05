import type { Metadata } from 'next';
import Link from 'next/link';
import { BarChart3 } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Card, CardBody, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import { PageHeader } from '@/components/ui/page-header';
import type { FeedbackKind } from '@/lib/database.types';
import { formatDate, pluralize, timeAgo } from '@/lib/format';
import { SIGNAL_KIND_LABEL, SOURCE_LABEL } from '@/lib/labels';
import { requirePageSession } from '@/server/auth';
import { getFirstSnapshotDay, getLatestQualityReports, getMyFeedbackCounts } from '@/server/queries/quality';
import { formatLift, formatShare, MIN_HISTORY_DAYS, readBacktest, readCoverage, weeksOfHistoryNeeded } from './report';

export const metadata: Metadata = { title: 'Signal quality' };

const FEEDBACK_LABEL: Record<FeedbackKind, string> = {
  relevant: 'Relevant',
  not_relevant: 'Not relevant',
  wrong_company: 'Wrong company',
  not_hiring: 'Not hiring',
  got_reply: 'Got a reply',
  got_interview: 'Got an interview',
};

const regionNames = new Intl.DisplayNames(['en'], { type: 'region' });
function countryName(code: string): string {
  if (!code) return 'Unknown';
  if (!/^[A-Z]{2}$/i.test(code)) return code;
  try {
    return regionNames.of(code.toUpperCase()) ?? code;
  } catch {
    return code;
  }
}

function labelFor<T extends string>(map: Record<T, string>, key: string): string {
  return (map as Record<string, string>)[key] ?? key.replace(/_/g, ' ').replace(/^\w/, (c) => c.toUpperCase());
}

function Stat({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="bg-surface px-4 py-3">
      <dt className="text-sm text-fg-subtle">{label}</dt>
      <dd className="mt-0.5 text-lg font-semibold tabular text-fg">{value}</dd>
      {hint && <dd className="text-xs text-fg-subtle">{hint}</dd>}
    </div>
  );
}

export default async function QualityPage() {
  const { db, userId } = await requirePageSession();
  const [reports, feedback, firstSnapshotDay] = await Promise.all([
    getLatestQualityReports(db),
    getMyFeedbackCounts(db, userId),
    getFirstSnapshotDay(db),
  ]);
  const weeksNeeded = weeksOfHistoryNeeded(firstSnapshotDay);
  const coverage = reports.coverage ? readCoverage(reports.coverage.report) : null;
  const backtest = reports.backtest ? readBacktest(reports.backtest.report) : null;
  const feedbackRows = (Object.entries(feedback) as [FeedbackKind, number][]).filter(([, n]) => n > 0);
  const totalCountries = coverage?.byCountry.reduce((sum, c) => sum + c.companies, 0) ?? 0;

  return (
    <div className="max-w-4xl">
      <PageHeader
        eyebrow={
          <nav aria-label="Breadcrumb">
            <Link href="/companies" className="hover:text-fg">
              Companies
            </Link>
            <span aria-hidden="true"> / </span>
            <span aria-current="page" className="text-fg-muted">
              Signal quality
            </span>
          </nav>
        }
        title="Signal quality"
        description="How complete our company data is, and whether the signals we show have actually been followed by hiring."
      />

      <div className="flex flex-col gap-6">
        <Card>
          <CardHeader>
            <div>
              <CardTitle>Coverage</CardTitle>
              <CardDescription>
                {reports.coverage
                  ? `What we know about the companies we track. Measured ${timeAgo(reports.coverage.created_at)}.`
                  : 'What we know about the companies we track.'}
              </CardDescription>
            </div>
          </CardHeader>
          <CardBody className="flex flex-col gap-6">
            {!coverage ? (
              <EmptyState
                icon={BarChart3}
                title="Not measured yet"
                description="Coverage is measured after each signal refresh. Refresh signals from the Companies page, then check back."
              />
            ) : (
              <>
                <dl className="grid grid-cols-2 gap-px overflow-hidden rounded-lg border border-border bg-border sm:grid-cols-3">
                  <Stat label="Location known" value={formatShare(coverage.locationKnown)} />
                  <Stat label="Industry known" value={formatShare(coverage.industryKnown)} />
                  <Stat label="Outside the US" value={formatShare(coverage.nonUs)} />
                  <Stat label="Outside tech" value={formatShare(coverage.nonTech)} />
                  <Stat label="Duplicate stories" value={formatShare(coverage.duplicateRate)} hint="Same event reported twice" />
                  <Stat
                    label="Companies tracked"
                    value={coverage.companies === null ? 'Not measured' : coverage.companies.toLocaleString('en')}
                    hint={coverage.signals === null ? undefined : `${pluralize(coverage.signals, 'signal')}`}
                  />
                </dl>

                {coverage.sources.length > 0 && (
                  <section>
                    <h3 className="mb-2 text-base font-semibold text-fg">Sources</h3>
                    <div className="overflow-x-auto rounded-md border border-border">
                      <table className="w-full text-left text-sm">
                        <thead className="bg-surface-2 text-fg-subtle">
                          <tr>
                            <th scope="col" className="px-3 py-2 font-medium">Source</th>
                            <th scope="col" className="px-3 py-2 font-medium">Status</th>
                            <th scope="col" className="px-3 py-2 text-right font-medium">Found</th>
                            <th scope="col" className="px-3 py-2 text-right font-medium">New</th>
                            <th scope="col" className="px-3 py-2 font-medium">Last run</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-border">
                          {coverage.sources.map((s) => (
                            <tr key={s.source}>
                              <td className="px-3 py-2 text-fg">{labelFor(SOURCE_LABEL, s.source)}</td>
                              <td className="px-3 py-2">
                                {s.ok === null ? (
                                  <Badge>Unknown</Badge>
                                ) : s.ok ? (
                                  <Badge tone="success">Working</Badge>
                                ) : (
                                  <span title={s.error ?? undefined}>
                                    <Badge tone="danger">Failing</Badge>
                                  </span>
                                )}
                              </td>
                              <td className="px-3 py-2 text-right tabular text-fg-muted">{s.found ?? '–'}</td>
                              <td className="px-3 py-2 text-right tabular text-fg-muted">{s.inserted ?? '–'}</td>
                              <td className="px-3 py-2 text-fg-muted">{s.lastRunAt ? timeAgo(s.lastRunAt) : '–'}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </section>
                )}

                {coverage.byCountry.length > 0 && (
                  <section>
                    <h3 className="mb-2 text-base font-semibold text-fg">Signals by country</h3>
                    <ul className="flex flex-col gap-1.5">
                      {coverage.byCountry.slice(0, 12).map((c) => {
                        const pct = totalCountries ? c.companies / totalCountries : 0;
                        return (
                          <li key={c.country || 'unknown'} className="grid grid-cols-[9rem_1fr_3rem] items-center gap-3 text-sm">
                            <span className="truncate text-fg">{countryName(c.country)}</span>
                            <span className="h-1.5 overflow-hidden rounded-full bg-surface-3" aria-hidden="true">
                              <span className="block h-full rounded-full bg-accent" style={{ width: `${Math.max(pct * 100, 1)}%` }} />
                            </span>
                            <span className="text-right tabular text-fg-muted">{c.companies}</span>
                          </li>
                        );
                      })}
                    </ul>
                  </section>
                )}
              </>
            )}
          </CardBody>
        </Card>

        <Card>
          <CardHeader>
            <div>
              <CardTitle>Do signals predict hiring?</CardTitle>
              <CardDescription>
                For companies with a public job board, we compare open roles after a signal with companies that had no signal in the same
                period.
              </CardDescription>
            </div>
          </CardHeader>
          <CardBody>
            {!backtest || backtest.insufficient ? (
              <div className="flex flex-col gap-2">
                <p className="rounded-md bg-surface-2 px-3 py-2 text-sm text-fg-muted">
                  {weeksNeeded > 0
                    ? `Not enough history yet: we need ${pluralize(weeksNeeded, 'more week')} of job-board snapshots.`
                    : `Not enough history yet: too few companies with a public job board have had a signal and ${MIN_HISTORY_DAYS} days of snapshots since. This fills in as we collect more.`}
                </p>
                {backtest && backtest.kinds.some((k) => (k.n ?? 0) > 0) && (
                  <BacktestTable kinds={backtest.kinds} />
                )}
              </div>
            ) : (
              <>
                <BacktestTable kinds={backtest.kinds} />
                <p className="mt-2 text-xs text-fg-subtle">
                  “Hired after” is the share of companies that added open roles in the days after the signal. “No signal” is the same share
                  for similar companies with no news. Lift above 1× means the signal did better than chance.
                  {backtest.companiesWithSnapshots !== null && ` Based on ${pluralize(backtest.companiesWithSnapshots, 'company', 'companies')} with a public job board.`}
                  {reports.backtest && ` Measured ${formatDate(reports.backtest.created_at)}.`}
                </p>
              </>
            )}
          </CardBody>
        </Card>

        <Card>
          <CardHeader>
            <div>
              <CardTitle>Your feedback</CardTitle>
              <CardDescription>What you’ve told us about the companies we showed you.</CardDescription>
            </div>
          </CardHeader>
          <CardBody>
            {backtest && backtest.feedback.length > 0 && (
              <section className="mb-5">
                <h3 className="mb-2 text-sm font-medium text-fg">Rated useful, by source (everyone’s answers)</h3>
                <dl className="flex flex-wrap gap-x-8 gap-y-3">
                  {backtest.feedback.map((f) => (
                    <div key={f.source}>
                      <dt className="text-sm text-fg-subtle">{labelFor(SOURCE_LABEL, f.source)}</dt>
                      <dd className="text-lg font-semibold tabular text-fg">
                        {formatShare(f.precision)}
                        <span className="ml-1.5 text-sm font-normal text-fg-subtle">of {pluralize(f.positive + f.negative, 'rating')}</span>
                      </dd>
                    </div>
                  ))}
                </dl>
              </section>
            )}
            {feedbackRows.length === 0 ? (
              <p className="text-sm text-fg-muted">
                You haven’t rated any companies yet. Use “Is this right?” on a company page to tell us when a signal is wrong.
              </p>
            ) : (
              <dl className="flex flex-wrap gap-x-8 gap-y-3">
                {feedbackRows.map(([kind, n]) => (
                  <div key={kind}>
                    <dt className="text-sm text-fg-subtle">{FEEDBACK_LABEL[kind] ?? kind}</dt>
                    <dd className="text-lg font-semibold tabular text-fg">{n}</dd>
                  </div>
                ))}
              </dl>
            )}
          </CardBody>
        </Card>
      </div>
    </div>
  );
}

function BacktestTable({ kinds }: { kinds: ReturnType<typeof readBacktest>['kinds'] }) {
  return (
    <div className="overflow-x-auto rounded-md border border-border">
      <table className="w-full text-left text-sm">
        <thead className="bg-surface-2 text-fg-subtle">
          <tr>
            <th scope="col" className="px-3 py-2 font-medium">Signal</th>
            <th scope="col" className="px-3 py-2 text-right font-medium">Companies</th>
            <th scope="col" className="px-3 py-2 text-right font-medium">Hired after</th>
            <th scope="col" className="px-3 py-2 text-right font-medium">No signal</th>
            <th scope="col" className="px-3 py-2 text-right font-medium">Lift</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-border">
          {kinds.map((k) => (
            <tr key={k.kind}>
              <td className="px-3 py-2 text-fg">
                {labelFor(SIGNAL_KIND_LABEL, k.kind)}
                {k.windowDays && <span className="text-fg-subtle"> · {k.windowDays} days</span>}
              </td>
              <td className="px-3 py-2 text-right tabular text-fg-muted">{k.n ?? '–'}</td>
              <td className="px-3 py-2 text-right tabular text-fg-muted">{k.insufficient ? 'Too few' : formatShare(k.hiringRate)}</td>
              <td className="px-3 py-2 text-right tabular text-fg-muted">{formatShare(k.controlRate)}</td>
              <td className="px-3 py-2 text-right tabular font-medium text-fg">{k.insufficient ? '–' : formatLift(k.lift)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
