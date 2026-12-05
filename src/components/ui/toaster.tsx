'use client';

import { Toaster as Sonner } from 'sonner';
import { useTheme } from 'next-themes';

export function Toaster() {
  const { resolvedTheme } = useTheme();
  return (
    <Sonner
      theme={resolvedTheme === 'dark' ? 'dark' : 'light'}
      position="bottom-right"
      toastOptions={{
        classNames: {
          toast: 'bg-surface! border-border! text-fg! shadow-lg! rounded-lg! text-base!',
          description: 'text-fg-muted!',
          actionButton: 'bg-accent! text-accent-fg!',
        },
      }}
    />
  );
}
