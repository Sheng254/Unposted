'use client';

import { AlertTriangle } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';

export default function AppError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  const isConfig = error.message?.includes('is not configured');
  return (
    <EmptyState
      icon={AlertTriangle}
      title={isConfig ? 'This server isn’t fully set up' : 'This page didn’t load'}
      description={
        isConfig
          ? error.message
          : 'Something went wrong while loading your data. Try again, and if it keeps happening, refresh the page.'
      }
      action={
        <Button variant="secondary" onClick={reset}>
          Try again
        </Button>
      }
    />
  );
}
