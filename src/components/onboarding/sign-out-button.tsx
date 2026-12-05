'use client';

import * as React from 'react';
import { Button } from '@/components/ui/button';
import { signOut } from '@/server/actions/account';

/** signOut redirects to /login on success. */
export function SignOutButton() {
  const [pending, startTransition] = React.useTransition();
  return (
    <Button
      variant="ghost"
      size="sm"
      loading={pending}
      onClick={() =>
        startTransition(async () => {
          await signOut();
        })
      }
    >
      Sign out
    </Button>
  );
}
