'use client';

import * as React from 'react';
import { RotateCw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { loadFitSummary } from '@/server/actions/signals';

type State =
  | { status: 'loading' }
  | { status: 'ready'; text: string }
  | { status: 'error'; message: string };

interface FitSummaryProps {
  companyId: string;
  cached: string | null;
}

/** Short written fit summary. Uses the cached copy when there is one, otherwise loads it after the page renders. */
export function FitSummary({ companyId, cached }: FitSummaryProps) {
  const initial: State = cached ? { status: 'ready', text: cached } : { status: 'loading' };
  const [state, setState] = React.useState<State>(initial);
  const [attempt, setAttempt] = React.useState(0);
  const needsLoad = !cached;

  React.useEffect(() => {
    if (!needsLoad) return;
    let cancelled = false;
    loadFitSummary(companyId).then(
      (result: Awaited<ReturnType<typeof loadFitSummary>>) => {
        if (cancelled) return;
        if (result.ok) setState({ status: 'ready', text: result.data });
        else setState({ status: 'error', message: result.error });
      },
      () => {
        if (!cancelled) setState({ status: 'error', message: 'Couldn’t reach the server. Check your connection and try again.' });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [companyId, needsLoad, attempt]);

  return (
    <div className="rounded-md border border-border bg-surface-2 px-4 py-3" aria-live="polite">
      <h3 className="text-sm font-medium text-fg-muted">In short</h3>
      {state.status === 'loading' && (
        <div className="mt-2 flex flex-col gap-2" aria-busy="true" aria-label="Writing summary">
          <Skeleton className="h-3.5 w-full" />
          <Skeleton className="h-3.5 w-11/12" />
          <Skeleton className="h-3.5 w-2/3" />
        </div>
      )}
      {state.status === 'ready' && <p className="mt-1 whitespace-pre-line text-base text-fg">{state.text}</p>}
      {state.status === 'error' && (
        <div className="mt-1 flex flex-wrap items-center gap-3">
          <p className="text-sm text-fg-muted">{state.message}</p>
          <Button
            size="sm"
            variant="secondary"
            onClick={() => {
              setState({ status: 'loading' });
              setAttempt((a) => a + 1);
            }}
          >
            <RotateCw aria-hidden="true" />
            Retry
          </Button>
        </div>
      )}
    </div>
  );
}
