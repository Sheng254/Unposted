import type { Metadata } from 'next';
import Link from 'next/link';
import { ArrowUpRight, Radar, Search } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { Input } from '@/components/ui/input';
import { PageHeader } from '@/components/ui/page-header';
import type { SignalKind } from '@/lib/database.types';
import { pluralize, timeAgo } from '@/lib/format';
import { KIND_FILTERS, SIGNAL_KIND_LABEL, SOURCE_LABEL } from '@/lib/labels';
import { companyLocationLabel } from '@/components/companies/company-display';
import { cn } from '@/lib/cn';
import { EXPLORE_DAYS, listExploreCompanies } from '@/server/queries/explore';

export const metadata: Metadata = {
  title: 'Explore',
  description: 'Companies with public signs they may be about to hire, from the last 30 days. No account needed.',
};

const KINDS = new Set<string>(KIND_FILTERS.flatMap((k) => (k.value ? [k.value] : [])));

function href(q: string, kind: string | null): string {
  const p = new URLSearchParams();
  if (q) p.set('q', q);
  if (kind) p.set('kind', kind);
  const s = p.toString();
  return s ? `/explore?${s}` : '/explore';
}

/** Job-board locations can be long ("Bangkok, Thailand | ONSITE (hybrid, 2 days/week)"). Keep the place. */
function shortPlace(text: string): string {
  const head = text.split('|')[0].replace(/\([^)]*\)/g, '').replace(/[\s,]+$/, '').trim();
  return head.length > 48 ? `${head.slice(0, 47).trimEnd()}…` : head;
}

export default async function ExplorePage({ searchParams }: { searchParams: Promise<{ q?: string; kind?: string }> }) {
  const params = await searchParams;
  const q = (params.q ?? '').trim().slice(0, 80);
  const kind = params.kind && KINDS.has(params.kind) ? (params.kind as SignalKind) : null;
  const companies = await listExploreCompanies({ q, kind: kind ?? undefined });

  return (
    <div>
      <PageHeader
        title="Explore"
        description={`Companies with public signs they may be about to hire, from the last ${EXPLORE_DAYS} days. Every item links to its source. No account needed.`}
      />

      <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <form action="/explore" method="get" className="relative w-full sm:max-w-xs">
          {kind && <input type="hidden" name="kind" value={kind} />}
          <Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-fg-subtle" aria-hidden="true" />
          <Input type="search" name="q" defaultValue={q} placeholder="Company, industry or place" aria-label="Search companies" className="pl-8" />
        </form>
        <nav aria-label="Signal type" className="flex flex-wrap gap-1">
          {KIND_FILTERS.map((k) => {
            const active = (k.value ?? null) === kind;
            return (
              <Link
                key={k.label}
                href={href(q, k.value)}
                aria-current={active ? 'page' : undefined}
                className={cn(
                  'rounded-md px-2.5 py-1 text-sm',
                  active ? 'bg-surface-3 font-medium text-fg' : 'text-fg-muted hover:bg-surface-2 hover:text-fg',
                )}
              >
                {k.label}
              </Link>
            );
          })}
        </nav>
      </div>

      {companies.length === 0 ? (
        <EmptyState
          icon={Radar}
          title={q || kind ? 'No companies match' : 'No recent signals yet'}
          description={
            q || kind
              ? 'Try a different search or signal type.'
              : 'Signals arrive when the ingest job runs. Check back in a few hours.'
          }
          action={
            q || kind ? (
              <Button asChild variant="secondary">
                <Link href="/explore">Clear filters</Link>
              </Button>
            ) : undefined
          }
        />
      ) : (
        <ul className="divide-y divide-border rounded-lg border border-border bg-surface">
          {companies.map((c) => {
            const place = shortPlace(
              companyLocationLabel({ hq_city: c.hqCity, hq_country: c.hqCountry, location: c.location, location_source: c.locationSource }),
            );
            return (
              <li key={c.id} className="flex flex-col gap-1.5 px-4 py-3 sm:flex-row sm:items-start sm:gap-4">
                <div className="min-w-0 flex-1">
                  <Link href={`/explore/${c.id}`} className="text-base font-medium text-fg hover:text-accent hover:underline">
                    {c.name}
                  </Link>
                  <p className="mt-0.5 text-sm text-fg-subtle">
                    {[c.industry, place, c.openRoles > 0 ? `${pluralize(c.openRoles, 'open role')}` : ''].filter(Boolean).join(' · ') ||
                      'Industry and location not known yet'}
                  </p>
                  <a
                    href={c.latest.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="group mt-1.5 flex items-start gap-1 text-sm text-fg-muted hover:text-fg"
                  >
                    <span className="min-w-0">
                      {c.latest.title}
                      <span className="text-fg-subtle">
                        {' '}
                        · {SOURCE_LABEL[c.latest.source]} · {timeAgo(c.latest.published_at)}
                      </span>
                    </span>
                    <ArrowUpRight className="mt-0.5 size-3.5 shrink-0 text-fg-subtle group-hover:text-fg" aria-hidden="true" />
                    <span className="sr-only">(opens in a new tab)</span>
                  </a>
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  <Badge tone="neutral">{SIGNAL_KIND_LABEL[c.latest.kind]}</Badge>
                  {c.signalCount > 1 && <span className="text-sm text-fg-subtle">{pluralize(c.signalCount, 'signal')}</span>}
                </div>
              </li>
            );
          })}
        </ul>
      )}

      <p className="mt-6 text-sm text-fg-muted">
        This list is the same for everyone. To see which of these fit your background, with the reasons and a first draft of a
        note, <Link href="/signup" className="text-accent hover:underline">create a free account</Link>.
      </p>
    </div>
  );
}
