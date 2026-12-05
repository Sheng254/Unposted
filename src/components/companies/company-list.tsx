import Link from 'next/link';
import { Badge } from '@/components/ui/badge';
import { Card } from '@/components/ui/card';
import { Score } from '@/components/ui/score';
import type { CompanyRow, EventRow, MatchRow, SignalRow } from '@/lib/database.types';
import { hostname, pluralize, timeAgo } from '@/lib/format';
import { SIGNAL_KIND_LABEL } from '@/lib/labels';
import { companyLocationLabel, expansionLocation } from './company-display';
import { MatchMenu } from './match-menu';
import { RowNav } from './row-nav';

export interface CompanyListItem {
  company: CompanyRow;
  match: MatchRow;
  latestSignal: SignalRow | null;
  signalCount: number;
  /** The latest signal's event, when clustered. */
  event?: { sources_count: number; confidence: number; kind?: EventRow['kind']; location?: string } | null;
  /** Roles open on the company's public job board. */
  openRoles?: { open: number; new14d: number } | null;
  locationUnknown?: boolean;
}

export function companyHost(company: Pick<CompanyRow, 'website' | 'domain'>): string {
  return hostname(company.website) || company.domain || '';
}

/** Ranked company rows. Each row is a real link; j/k moves focus between them. */
export function CompanyList({ items }: { items: CompanyListItem[] }) {
  return (
    <RowNav>
      <Card className="divide-y divide-border overflow-hidden">
        {items.map(({ company, match, latestSignal, event, openRoles, locationUnknown }) => {
          const host = companyHost(company);
          const reason = match.reasons[0]?.label;
          // Empty when we only know where it hires from its job board (shown via the open-roles badge).
          const location = locationUnknown ? expansionLocation(event?.kind ? [{ kind: event.kind, location: event.location ?? '' }] : []) || 'Location unknown' : companyLocationLabel(company);
          return (
            <div key={company.id} className="group flex items-center gap-2 pr-2 hover:bg-surface-2 focus-within:bg-surface-2">
              <Link
                href={`/companies/${company.id}`}
                data-row-link
                className="flex min-w-0 flex-1 items-center gap-4 py-3 pl-4 outline-offset-[-2px]"
              >
                <Score value={match.score} />
                <div className="min-w-0 flex-1">
                  <p className="flex min-w-0 items-baseline gap-2">
                    <span className="truncate text-base font-medium text-fg">{company.name}</span>
                    {host && <span className="hidden shrink-0 text-sm text-fg-subtle sm:inline">{host}</span>}
                  </p>
                  {reason && <p className="truncate text-sm text-fg-muted">{reason}</p>}
                  <p className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-sm text-fg-subtle">
                    {location && <span className="truncate">{location}</span>}
                    {openRoles && openRoles.open > 0 && (
                      <Badge tone="success">
                        {pluralize(openRoles.open, 'open role')}
                        {openRoles.new14d > 0 && `, ${openRoles.new14d} new`}
                      </Badge>
                    )}
                    {event && event.sources_count > 1 && <Badge tone="outline">{event.sources_count} sources</Badge>}
                  </p>
                  {latestSignal && (
                    <p className="truncate text-sm text-fg-subtle">
                      {latestSignal.title}
                      <span aria-hidden="true"> · </span>
                      <time dateTime={latestSignal.published_at}>{timeAgo(latestSignal.published_at)}</time>
                    </p>
                  )}
                </div>
                {latestSignal && <Badge className="hidden sm:inline-flex">{SIGNAL_KIND_LABEL[latestSignal.kind]}</Badge>}
              </Link>
              <MatchMenu companyId={company.id} companyName={company.name} dismissed={match.dismissed} />
            </div>
          );
        })}
      </Card>
      <p className="mt-2 hidden text-xs text-fg-subtle md:block">
        Press <span className="font-medium text-fg-muted">j</span> and <span className="font-medium text-fg-muted">k</span> to move
        between companies, Enter to open.
      </p>
    </RowNav>
  );
}
