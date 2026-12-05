import type { Metadata } from 'next';
import Link from 'next/link';
import { Building2, EyeOff, SearchX } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { PageHeader } from '@/components/ui/page-header';
import { CompanyFilters } from '@/components/companies/company-filters';
import { KIND_FILTERS } from '@/lib/labels';
import { CompanyList, type CompanyListItem } from '@/components/companies/company-list';
import { RefreshSignalsButton } from '@/components/companies/refresh-signals-button';
import { cn } from '@/lib/cn';
import type { SignalKind } from '@/lib/database.types';
import { timeAgo } from '@/lib/format';
import { COUNTRY_CODES } from '@/lib/preferences';
import { INDUSTRIES } from '@/lib/taxonomy';
import { requirePageSession } from '@/server/auth';
import { getLatestIngest, listMatchedCompanies } from '@/server/queries/companies';

export const metadata: Metadata = { title: 'Companies' };

type SearchParams = Promise<{
  q?: string | string[];
  kind?: string | string[];
  view?: string | string[];
  country?: string | string[];
  industry?: string | string[];
}>;

const KINDS = new Set(KIND_FILTERS.map((k) => k.value).filter((k): k is SignalKind => k !== null));

function first(v: string | string[] | undefined): string {
  return (Array.isArray(v) ? v[0] : v)?.trim() ?? '';
}

export default async function CompaniesPage({ searchParams }: { searchParams: SearchParams }) {
  const params = await searchParams;
  const q = first(params.q);
  const kindParam = first(params.kind);
  const kind = KINDS.has(kindParam as SignalKind) ? (kindParam as SignalKind) : undefined;
  const view = first(params.view) === 'dismissed' ? 'dismissed' : 'all';
  const countryParam = first(params.country).toUpperCase();
  const country = COUNTRY_CODES.includes(countryParam) ? countryParam : undefined;
  const industryParam = first(params.industry);
  const industry = (INDUSTRIES as readonly string[]).includes(industryParam) ? industryParam : undefined;

  const { db, userId } = await requirePageSession();
  const [rows, ingest]: [CompanyListItem[], { lastOkAt: string | null }] = await Promise.all([
    listMatchedCompanies(db, userId, { q: q || undefined, kind, country, industry, includeDismissed: true, limit: 200 }),
    getLatestIngest(db),
  ]);

  const active = rows.filter((r) => !r.match.dismissed);
  const dismissed = rows.filter((r) => r.match.dismissed);
  const items = view === 'dismissed' ? dismissed : active;
  const hasFilters = Boolean(q || kind || country || industry);

  const viewHref = (v: 'all' | 'dismissed') => {
    const next = new URLSearchParams();
    if (q) next.set('q', q);
    if (kind) next.set('kind', kind);
    if (country) next.set('country', country);
    if (industry) next.set('industry', industry);
    if (v === 'dismissed') next.set('view', 'dismissed');
    const qs = next.toString();
    return qs ? `/companies?${qs}` : '/companies';
  };

  return (
    <div>
      <PageHeader
        title="Companies"
        description={
          <>
            Ranked by how well each one fits your profile. Updated from live signals.{' '}
            <Link href="/quality" className="text-sm text-accent hover:underline">
              How accurate is this?
            </Link>
          </>
        }
        actions={
          <RefreshSignalsButton
            updatedLabel={ingest.lastOkAt ? `Updated ${timeAgo(ingest.lastOkAt)}` : undefined}
          />
        }
      />

      <CompanyFilters />

      <div className="mb-3 flex items-center gap-4 border-b border-border text-sm" role="navigation" aria-label="List view">
        {(
          [
            { v: 'all', label: 'Matches', count: active.length },
            { v: 'dismissed', label: 'Dismissed', count: dismissed.length },
          ] as const
        ).map((t) => (
          <Link
            key={t.v}
            href={viewHref(t.v)}
            scroll={false}
            aria-current={view === t.v ? 'page' : undefined}
            className={cn(
              '-mb-px flex h-8 items-center gap-1.5 border-b-2 transition-colors',
              view === t.v ? 'border-fg font-medium text-fg' : 'border-transparent text-fg-muted hover:text-fg',
            )}
          >
            {t.label}
            <span className="tabular text-fg-subtle">{t.count}</span>
          </Link>
        ))}
      </div>

      {items.length > 0 ? (
        <CompanyList items={items} />
      ) : hasFilters ? (
        <EmptyState
          icon={SearchX}
          title="No companies match these filters"
          description="Try a different search, country, industry or signal type, or clear the filters to see your full list."
          action={
            <Button asChild variant="secondary">
              <Link href={view === 'dismissed' ? '/companies?view=dismissed' : '/companies'}>Clear filters</Link>
            </Button>
          }
        />
      ) : view === 'dismissed' ? (
        <EmptyState
          icon={EyeOff}
          title="Nothing dismissed"
          description="Companies you dismiss from your list show up here, so you can bring them back later."
          action={
            <Button asChild variant="secondary">
              <Link href="/companies">Back to matches</Link>
            </Button>
          }
        />
      ) : !ingest.lastOkAt ? (
        <EmptyState
          icon={Building2}
          title="No signals collected yet"
          description="Unposted reads public news, launches and filings to find companies about to hire. Refresh signals to collect the first batch."
          action={<RefreshSignalsButton variant="primary" />}
        />
      ) : dismissed.length > 0 ? (
        <EmptyState
          icon={EyeOff}
          title="You’ve dismissed every match"
          description="Restore companies you want to reconsider, or refresh signals to find new ones."
          action={
            <Button asChild variant="secondary">
              <Link href="/companies?view=dismissed">Show dismissed</Link>
            </Button>
          }
        />
      ) : (
        <EmptyState
          icon={Building2}
          title="No matches yet"
          description="None of the recent signals fit your targets closely. Broaden your target roles, industries or locations, then check back after the next refresh."
          action={
            <Button asChild variant="secondary">
              <Link href="/profile">Edit targets</Link>
            </Button>
          }
        />
      )}
    </div>
  );
}
