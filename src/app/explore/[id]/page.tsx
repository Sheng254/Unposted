import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ExternalLink, MapPin } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardBody, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { PageHeader } from '@/components/ui/page-header';
import { companyHost } from '@/components/companies/company-list';
import { companyLocation, companyLocationLabel, expansionLocation, groupSignalsByEvent } from '@/components/companies/company-display';
import { OpenRolesCard, SignalTimeline } from '@/components/companies/company-sections';
import { formatDate } from '@/lib/format';
import { sizeLabel, stageLabel } from '@/lib/preferences';
import { getSession } from '@/server/auth';
import { getExploreCompany } from '@/server/queries/explore';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }): Promise<Metadata> {
  const { id } = await params;
  if (!UUID_RE.test(id)) return { title: 'Company' };
  const data = await getExploreCompany(id);
  return { title: data?.company.name ?? 'Company' };
}

export default async function ExploreCompanyPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!UUID_RE.test(id)) notFound();
  const [data, session] = await Promise.all([getExploreCompany(id), getSession()]);
  if (!data) notFound();

  const { company, signals, events, jobs } = data;
  const host = companyHost(company);
  const location = companyLocationLabel(company) || expansionLocation(events);
  const groups = groupSignalsByEvent(signals, events);

  return (
    <div>
      <PageHeader
        eyebrow={
          <nav aria-label="Breadcrumb">
            <Link href="/explore" className="hover:text-fg">
              Explore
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
      />

      {company.description && <p className="-mt-2 mb-6 max-w-2xl text-base text-fg-muted">{company.description}</p>}

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_18rem]">
        <div className="flex min-w-0 flex-col gap-6">
          <Card>
            <CardHeader>
              <div>
                <CardTitle>Signals</CardTitle>
                <CardDescription>Public news and activity that suggest they may be about to hire.</CardDescription>
              </div>
            </CardHeader>
            <CardBody>
              <SignalTimeline groups={groups} />
            </CardBody>
          </Card>

          <OpenRolesCard jobs={jobs} careersUrl={company.careers_url} />
        </div>

        <aside className="flex flex-col gap-6">
          <Card>
            <CardHeader>
              <CardTitle>Does it fit you?</CardTitle>
            </CardHeader>
            <CardBody className="flex flex-col gap-3 text-sm text-fg-muted">
              <p>
                Add your résumé and targets to see how this company scores for you, why, and a first draft of a short note to
                someone there.
              </p>
              <Button asChild variant="primary" size="sm" className="self-start">
                {session ? <Link href={`/companies/${company.id}`}>See your match</Link> : <Link href="/signup">Create a free account</Link>}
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
                    <dd className="text-fg">
                      {sizeLabel(company.size_band)}
                      {company.size_band === '1-10' ? '' : ' people'}
                    </dd>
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
