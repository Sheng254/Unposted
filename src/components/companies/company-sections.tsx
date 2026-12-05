import { ExternalLink, Search } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Card, CardBody, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import type { CompanyPersonRow, JobRow, SignalRow } from '@/lib/database.types';
import { formatDate, formatUsd, pluralize, timeAgo } from '@/lib/format';
import { SIGNAL_KIND_LABEL, SOURCE_LABEL } from '@/lib/labels';
import { CONFIDENCE_LABEL, CONFIDENCE_TONE, confidenceLevel, linkedInPersonSearch, type SignalGroup } from './company-display';

const NEW_TAB = <span className="sr-only"> (opens in a new tab)</span>;

type Job = Pick<JobRow, 'id' | 'title' | 'department' | 'location' | 'remote' | 'url' | 'first_seen_at'>;

/** Open roles from the company's public job board, so you can apply as well as reach out. */
export function OpenRolesCard({
  jobs,
  careersUrl,
  hiddenCount = 0,
  placeLabel = '',
}: {
  jobs: Job[];
  careersUrl: string;
  /** Roles left out because they are outside the places the user can work. */
  hiddenCount?: number;
  /** "Singapore": where the shown roles are, when filtered to the user's places. */
  placeLabel?: string;
}) {
  const careers = careersUrl && (
    <a href={careersUrl} target="_blank" rel="noopener noreferrer" className="text-accent hover:underline">
      See all on their careers page
      {NEW_TAB}
    </a>
  );
  return (
    <Card>
      <CardHeader>
        <div>
          <CardTitle>{placeLabel && jobs.length > 0 ? `Open roles in ${placeLabel}` : 'Open roles'}</CardTitle>
          <CardDescription>
            {jobs.length > 0 ? 'From their public job board. Apply and reach out: you can do both.' : 'Roles listed on their public job board.'}
          </CardDescription>
        </div>
      </CardHeader>
      <CardBody>
        {jobs.length === 0 && hiddenCount > 0 ? (
          <p className="text-sm text-fg-muted">
            None of their {pluralize(hiddenCount, 'open role')} {hiddenCount === 1 ? 'is' : 'are'} in {placeLabel || 'your area'} yet.
            That is often how it looks before a new office starts hiring locally. {careers}
          </p>
        ) : jobs.length === 0 ? (
          <p className="text-sm text-fg-muted">
            No public job board found.
            {careersUrl && (
              <>
                {' '}
                <a href={careersUrl} target="_blank" rel="noopener noreferrer" className="text-accent hover:underline">
                  Check their careers page
                  {NEW_TAB}
                </a>
                .
              </>
            )}
          </p>
        ) : (
          <ul className="-my-2 divide-y divide-border">
            {jobs.map((j) => {
              const meta = [j.department, j.location, j.remote && !/remote/i.test(j.location) ? 'Remote' : ''].filter(Boolean).join(' · ');
              return (
                <li key={j.id} className="flex items-center gap-3 py-2">
                  <div className="min-w-0 flex-1">
                    <a href={j.url} target="_blank" rel="noopener noreferrer" className="block truncate text-base font-medium text-fg hover:text-accent hover:underline">
                      {j.title}
                      {NEW_TAB}
                    </a>
                    <p className="truncate text-sm text-fg-subtle">
                      {meta}
                      {meta && <span aria-hidden="true"> · </span>}
                      Posted <time dateTime={j.first_seen_at}>{timeAgo(j.first_seen_at)}</time>
                    </p>
                  </div>
                  <a
                    href={j.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex h-7 shrink-0 items-center gap-1 rounded-md border border-border-strong bg-surface px-2.5 text-sm font-medium text-fg hover:bg-surface-2"
                    aria-label={`Apply for ${j.title} (opens in a new tab)`}
                  >
                    Apply
                    <ExternalLink className="size-3.5" aria-hidden="true" />
                  </a>
                </li>
              );
            })}
          </ul>
        )}
        {jobs.length > 0 && hiddenCount > 0 && (
          <p className="mt-3 text-sm text-fg-subtle">
            {pluralize(hiddenCount, 'more role')} in other locations. {careers}
          </p>
        )}
      </CardBody>
    </Card>
  );
}

type Person = Pick<CompanyPersonRow, 'id' | 'name' | 'title' | 'signal_id'>;

/** People named in the news about this company. Public information only; we never guess emails. */
export function PeopleMentioned({ people, companyName, sourceUrl }: { people: Person[]; companyName: string; sourceUrl: (signalId: string | null) => string | null }) {
  if (people.length === 0) return null;
  return (
    <div>
      <h3 className="text-sm font-medium text-fg">People mentioned</h3>
      <ul className="mt-2 flex flex-col gap-2.5">
        {people.map((p) => {
          const source = sourceUrl(p.signal_id);
          return (
            <li key={p.id} className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <p className="truncate text-base text-fg">{p.name}</p>
                <p className="truncate text-sm text-fg-subtle">
                  {p.title || 'Role not stated'}
                  {source && (
                    <>
                      <span aria-hidden="true"> · </span>
                      <a href={source} target="_blank" rel="noopener noreferrer" className="hover:text-fg hover:underline">
                        Source
                        <span className="sr-only"> article mentioning {p.name} (opens in a new tab)</span>
                      </a>
                    </>
                  )}
                </p>
              </div>
              <a
                href={linkedInPersonSearch(p.name, companyName)}
                target="_blank"
                rel="noopener noreferrer"
                className="shrink-0 rounded-sm p-1 text-fg-subtle hover:bg-surface-3 hover:text-fg"
                aria-label={`Search LinkedIn for ${p.name} (opens in a new tab)`}
              >
                <Search className="size-4" aria-hidden="true" />
              </a>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/** Signals grouped by the real-world event they report, with how many outlets reported it and how sure we are. */
export function SignalTimeline({ groups }: { groups: SignalGroup[] }) {
  if (groups.length === 0) return <p className="text-sm text-fg-muted">No signals recorded for this company yet.</p>;
  return (
    <ol className="relative flex flex-col gap-5 border-l border-border pl-5">
      {groups.map((g) => {
        const lead: SignalRow = g.signals[0];
        const level = confidenceLevel(g.confidence);
        const amount = g.event?.amount_usd ?? lead.amount_usd;
        const kind = g.event?.kind ?? lead.kind;
        return (
          <li key={g.event?.id ?? lead.id} className="relative">
            <span className="absolute -left-[1.4rem] top-1.5 size-2 rounded-full border border-border-strong bg-surface" aria-hidden="true" />
            <div className="flex flex-wrap items-center gap-2">
              <Badge>{SIGNAL_KIND_LABEL[kind] ?? kind}</Badge>
              {amount ? <span className="tabular text-sm font-medium text-fg">{formatUsd(amount)}</span> : null}
              <Badge tone={CONFIDENCE_TONE[level]}>{CONFIDENCE_LABEL[level]}</Badge>
              {g.sourcesCount > 1 && <span className="text-sm text-fg-subtle">Reported by {pluralize(g.sourcesCount, 'source')}</span>}
            </div>
            <ul className="mt-1.5 flex flex-col gap-2">
              {g.signals.map((s) => (
                <li key={s.id}>
                  <a href={s.url} target="_blank" rel="noopener noreferrer" className="block text-base font-medium text-fg hover:text-accent hover:underline">
                    {s.title}
                    {NEW_TAB}
                  </a>
                  <p className="mt-0.5 text-sm text-fg-subtle">
                    {s.outlet || SOURCE_LABEL[s.source] || s.source}
                    <span aria-hidden="true"> · </span>
                    <time dateTime={s.published_at}>{formatDate(s.published_at)}</time>
                  </p>
                  {s.summary && g.signals.length === 1 && <p className="mt-1.5 text-sm text-fg-muted">{s.summary}</p>}
                </li>
              ))}
            </ul>
          </li>
        );
      })}
    </ol>
  );
}
