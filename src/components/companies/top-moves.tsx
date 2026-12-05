import { MapPin } from 'lucide-react';
import Link from 'next/link';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Score } from '@/components/ui/score';
import type { CompanyRow, MatchRow, SignalRow } from '@/lib/database.types';
import { timeAgo } from '@/lib/format';
import { SIGNAL_KIND_LABEL } from '@/lib/labels';
import { DraftOutreachButton } from './draft-outreach-button';

export interface TopMove {
  company: CompanyRow;
  match: MatchRow;
  latestSignal: SignalRow | null;
  /** One line on why to reach out now. */
  whyNow: string;
}

interface TopMovesProps {
  /** Companies you haven't contacted yet, so each card starts a new draft. */
  moves: TopMove[];
}

/** Today's three best moves: fresh, likely to hire, and a good fit. Each card leads straight to a draft. */
export function TopMoves({ moves }: TopMovesProps) {
  return (
    <ol className="grid gap-3 md:grid-cols-3">
      {moves.map(({ company, match, latestSignal, whyNow }, i) => (
        <li key={company.id} className="min-w-0">
          <Card className="flex h-full flex-col gap-3 p-4">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <p className="text-xs text-fg-subtle">
                  <span className="sr-only">Move </span>
                  {i + 1}
                  {latestSignal && (
                    <>
                      <span aria-hidden="true"> · </span>
                      {SIGNAL_KIND_LABEL[latestSignal.kind] ?? latestSignal.kind}
                      <span aria-hidden="true"> · </span>
                      <time dateTime={latestSignal.published_at}>{timeAgo(latestSignal.published_at)}</time>
                    </>
                  )}
                </p>
                <h3 className="mt-0.5 truncate text-base font-semibold text-fg">
                  <Link href={`/companies/${company.id}`} className="hover:underline">
                    {company.name}
                  </Link>
                </h3>
              </div>
              <Score value={match.score} className="shrink-0" />
            </div>
            <div className="flex-1">
              <p className="line-clamp-2 text-sm text-fg-muted">{whyNow}</p>
              {match.reasons.find((r) => r.kind === 'location') && (
                <p className="mt-1 flex items-center gap-1 text-sm text-fg-subtle">
                  <MapPin className="size-3.5 shrink-0" aria-hidden="true" />
                  <span className="truncate">{match.reasons.find((r) => r.kind === 'location')?.label}</span>
                </p>
              )}
            </div>
            <div className="flex items-center gap-2">
              <DraftOutreachButton
                companyId={company.id}
                existingOutreachId={null}
                size="sm"
              />
              <Button asChild variant="ghost" size="sm">
                <Link href={`/companies/${company.id}`} aria-label={`View ${company.name}`}>
                  View
                </Link>
              </Button>
            </div>
          </Card>
        </li>
      ))}
    </ol>
  );
}
