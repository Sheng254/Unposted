'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { RefreshCw } from 'lucide-react';
import { Button, type ButtonProps } from '@/components/ui/button';
import { pluralize } from '@/lib/format';
import { refreshSignals } from '@/server/actions/signals';

interface RefreshSignalsButtonProps {
  updatedLabel?: string;
  variant?: ButtonProps['variant'];
}

/** Collects new public signals and re-ranks matches. The server throttles it to once every 15 minutes. */
export function RefreshSignalsButton({ updatedLabel, variant = 'secondary' }: RefreshSignalsButtonProps) {
  const router = useRouter();
  const [pending, startTransition] = React.useTransition();

  const run = () =>
    startTransition(async () => {
      const result = await refreshSignals();
      if (!result.ok) {
        toast.error(result.error);
        return;
      }
      const { inserted } = result.data;
      if (inserted > 0) toast.success(`Found ${pluralize(inserted, 'new signal')}. Your list is up to date.`);
      else toast.success('No new signals since the last refresh. Check back later today.');
      router.refresh();
    });

  return (
    <div className="flex items-center gap-3">
      {updatedLabel && <span className="text-sm text-fg-subtle">{updatedLabel}</span>}
      <Button variant={variant} onClick={run} loading={pending}>
        {!pending && <RefreshCw aria-hidden="true" />}
        {pending ? 'Refreshing…' : 'Refresh signals'}
      </Button>
    </div>
  );
}
