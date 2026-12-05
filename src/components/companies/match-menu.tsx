'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { EyeOff, MoreHorizontal, Undo2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { dismissMatch, restoreMatch } from '@/server/actions/signals';

interface MatchMenuProps {
  companyId: string;
  companyName: string;
  dismissed: boolean;
}

/** Row overflow menu: hide a company from your list, or bring it back. */
export function MatchMenu({ companyId, companyName, dismissed }: MatchMenuProps) {
  const router = useRouter();
  const [pending, startTransition] = React.useTransition();

  const run = () =>
    startTransition(async () => {
      const result = dismissed ? await restoreMatch(companyId) : await dismissMatch(companyId);
      if (!result.ok) {
        toast.error(result.error);
        return;
      }
      toast.success(dismissed ? `${companyName} is back in your list.` : `${companyName} is hidden. Find it under Dismissed.`);
      router.refresh();
    });

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon-sm" aria-label={`More actions for ${companyName}`} loading={pending}>
          {!pending && <MoreHorizontal aria-hidden="true" />}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem onSelect={run}>
          {dismissed ? <Undo2 /> : <EyeOff />}
          {dismissed ? 'Restore to list' : 'Dismiss'}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
