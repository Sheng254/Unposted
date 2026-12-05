import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ExternalLink, MapPin, Search } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardBody, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { PageHeader } from '@/components/ui/page-header';
import { Score } from '@/components/ui/score';
import { companyHost } from '@/components/companies/company-list';
import { companyLocation, companyLocationLabel, expansionLocation, groupSignalsByEvent, placeForUser, rolesForUser } from '@/components/companies/company-display';
import { countryName } from '@/lib/taxonomy';
import { OpenRolesCard, PeopleMentioned, SignalTimeline } from '@/components/companies/company-sections';
import { DraftOutreachButton } from '@/components/companies/draft-outreach-button';
import { FeedbackControls } from '@/components/companies/feedback-controls';
import { FitSummary } from '@/components/companies/fit-summary';
import { REASON_ICON } from '@/components/companies/reason-icon';
import type { CompanyRow, MatchRow, SignalRow } from '@/lib/database.types';
import { formatDate } from '@/lib/format';
import { roleFamilyLabel, sizeLabel, stageLabel } from '@/lib/preferences';
import { requirePageSession } from '@/server/auth';
import { getCompanyDetail, getCompanyEvents, getCompanyJobs, getCompanyPeople } from '@/server/queries/companies';
import { getMyCompanyFeedback } from '@/server/queries/quality';
import { isCompanyFull } from '@/server/queries/outreach';

export const metadata: Metadata = { title: 'Company' };

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default async function CompanyPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!UUID_RE.test(id)) notFound();

  const { db, userId, profile } = await requirePageSession();
  const [detail, existing, jobs, people, events, feedback, full] = await Promise.all([
    getCompanyDetail(db, userId, id),
    db.one<{ id: string }>(
      'select id from outreach where user_id = $1 and company_id = $2 order by updated_at desc limit 1',
      [userId, id],
    ),
    getCompanyJobs(db, id, 20),
    getCompanyPeople(db, id),
    getCompanyEvents(db, id),
    getMyCompanyFeedback(db, userId, id),
    isCompanyFull(db, id),
  ]);
  if (!detail) notFound();

  const { company, match, signals }: { company: CompanyRow; match: MatchRow | null; signals: SignalRow[] } = detail;
  const host = companyHost(company);
  // Fall back to where its open roles are when the headquarters isn't known.
  const userPlaces = [...profile.target_locations, profile.home_country ? (countryName(profile.home_country) ?? profile.home_country) : '']
    .map((p) => p.trim())
    .filter((p) => p && !/^(remote|anywhere)$/i.test(p));
  const roles = rolesForUser(jobs, userPlaces, {
    remoteOk: profile.remote_ok,
    strict: !profile.remote_ok && !profile.willing_to_relocate,
  });
  const location =
    placeForUser(events, jobs, userPlaces) ||
    companyLocationLabel(company) ||
    (detail.locationUnknown ? '' : [...new Set(jobs.map((j) => j.location || (j.remote ? 'Remote' : '')).filter(Boolean))].slice(0, 2).join(' · ')) ||
    expansionLocation(events);
  const groups = groupSignalsByEvent(signals, events);
  const signalUrl = new Map(signals.map((s) => [s.id, s.url]));
  const team = profile.role_families[0] ? roleFamilyLabel(profile.role_families[0]) : '';
  const linkedInSearch = `https://www.linkedin.com/search/results/people/?keywords=${encodeURIComponent([company.name, team].filter(Boolean).join(' '))}`;

  return (
    <div>
      <PageHeader
        eyebrow={
          <nav aria-label="Breadcrumb">
            <Link href="/companies" className="hover:text-fg">
              Companies
            </Link>
            <span aria-hidden="true"> / </span>
            <span aria-current="page" className="text-fg-muted">
              {company.name}
            </span>
          </nav>
        }
        title={company.name}
        description={
          <span className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
            {company.website && (
              <a
                href={company.website}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 text-accent hover:underline"
              >
                {host || 'Website'}
                <ExternalLink className="size-3.5" aria-hidden="true" />
                <span className="sr-only">(opens in a new tab)</span>
              </a>
            )}
            {company.industry && <span className="text-fg-muted">{company.industry}</span>}
            <span className="inline-flex items-center gap-1 text-fg-muted">
              <MapPin className="size-3.5 text-fg-subtle" aria-hidden="true" />
              {location || 'Location unknown'}
            </span>
          </span>
        }
        actions={
          <>
            {match && <Score value={match.score} className="mr-2" />}
            <DraftOutreachButton companyId={company.id} existingOutreachId={existing?.id ?? null} paused={full} />
          </>
        }
      />

      {company.description && <p className="-mt-2 mb-6 max-w-2xl text-base text-fg-muted">{company.description}</p>}

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_18rem]">
        <div className="flex min-w-0 flex-col gap-6">
          <Card>
            <CardHeader>
              <div>
                <CardTitle>Why it fits</CardTitle>
                <CardDescription>How this company lines up with your profile and targets.</CardDescription>
              </div>
            </CardHeader>
            <CardBody className="flex flex-col gap-4">
              {match && match.reasons.length > 0 ? (
                <ul className="flex flex-col gap-2">
                  {match.reasons.map((r, i) => {
                    const Icon = REASON_ICON[r.kind] ?? Search;
                    return (
                      <li key={`${r.kind}-${i}`} className="flex items-start gap-2.5 text-base text-fg">
                        <Icon className="mt-0.5 size-4 shrink-0 text-fg-subtle" aria-hidden="true" />
                        <span>{r.label}</span>
                      </li>
                    );
                  })}
                </ul>
              ) : (
                <p className="text-sm text-fg-muted">
                  This company isn’t ranked against your profile yet. Refresh signals from the Companies page, or update your targets in
                  your profile.
                </p>
              )}
              {match && <FitSummary companyId={company.id} cached={match.fit_summary} />}
            </CardBody>
          </Card>

          <Card>
            <CardHeader>
              <div>
                <CardTitle>Signals</CardTitle>
                <CardDescription>Public news and activity that suggest they’re about to hire.</CardDescription>
              </div>
            </CardHeader>
            <CardBody>
              <SignalTimeline groups={groups} />
            </CardBody>
          </Card>

          <OpenRolesCard
            jobs={roles.shown}
            hiddenCount={roles.hidden}
            placeLabel={!profile.remote_ok && !profile.willing_to_relocate ? userPlaces[0] ?? '' : ''}
            careersUrl={company.careers_url}
          />

          <Card>
            <CardBody className="pt-4">
              <FeedbackControls
                companyId={company.id}
                given={feedback}
                signalId={signals[0]?.id ?? null}
              />
            </CardBody>
          </Card>
        </div>

        <aside className="flex flex-col gap-6">
          <Card>
            <CardHeader>
              <CardTitle>Who to contact</CardTitle>
            </CardHeader>
            <CardBody className="flex flex-col gap-3 text-sm text-fg-muted">
              <p>
                At a small company (under about 50 people), write to a founder. At a larger one, look for the head of the team you’d join,
                or the person who would manage you.
              </p>
              <PeopleMentioned people={people} companyName={company.name} sourceUrl={(sid) => (sid ? (signalUrl.get(sid) ?? null) : null)} />
              <p>We don’t guess emails. Find the right person yourself, then add them to your draft.</p>
              <Button asChild variant="secondary" size="sm" className="self-start">
                <a href={linkedInSearch} target="_blank" rel="noopener noreferrer">
                  <Search aria-hidden="true" />
                  Search LinkedIn
                  <span className="sr-only">(opens in a new tab)</span>
                </a>
              </Button>
            </CardBody>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Company facts</CardTitle>
            </CardHeader>
            <CardBody>
              <dl className="flex flex-col gap-3 text-sm">
                {host && (
                  <div>
                    <dt className="text-fg-subtle">Domain</dt>
                    <dd className="text-fg">{host}</dd>
                  </div>
                )}
                {company.industry && (
                  <div>
                    <dt className="text-fg-subtle">Industry</dt>
                    <dd className="text-fg">{company.industry}</dd>
                  </div>
                )}
                {company.stage && (
                  <div>
                    <dt className="text-fg-subtle">Stage</dt>
                    <dd className="text-fg">{stageLabel(company.stage)}</dd>
                  </div>
                )}
                {company.size_band && (
                  <div>
                    <dt className="text-fg-subtle">Size</dt>
                    <dd className="text-fg">{sizeLabel(company.size_band)}{company.size_band === '1-10' ? '' : ' people'}</dd>
                  </div>
                )}
                <div>
                  <dt className="text-fg-subtle">{company.location_source === 'ats' ? 'Most roles in' : 'Location'}</dt>
                  <dd className={companyLocation(company) ? 'text-fg' : 'text-fg-subtle'}>{companyLocation(company) || 'Unknown'}</dd>
                </div>
                <div>
                  <dt className="text-fg-subtle">First seen</dt>
                  <dd className="text-fg">
                    <time dateTime={company.created_at}>{formatDate(company.created_at)}</time>
                  </dd>
                </div>
                {company.tags.length > 0 && (
                  <div>
                    <dt className="mb-1 text-fg-subtle">Tags</dt>
                    <dd className="flex flex-wrap gap-1">
                      {company.tags.map((t) => (
                        <Badge key={t} tone="outline">
                          {t}
                        </Badge>
                      ))}
                    </dd>
                  </div>
                )}
              </dl>
            </CardBody>
          </Card>
        </aside>
      </div>
    </div>
  );
}
