'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { MailCheck } from 'lucide-react';
import { Button, type ButtonProps } from '@/components/ui/button';
import { checkReplies } from '@/server/actions/outreach';

/** Looks in the connected inbox for replies to sent notes and marks those threads Replied. */
export function CheckRepliesButton({ variant = 'secondary', size = 'md', className }: Pick<ButtonProps, 'variant' | 'size' | 'className'>) {
  const router = useRouter();
  const [pending, startTransition] = React.useTransition();

  const run = () =>
    startTransition(async () => {
      const result = await checkReplies();
      if (!result.ok) return void toast.error(result.error);
      const { supported, checked, replied } = result.data;
      if (!supported) {
        toast.error('Your connected mailbox doesn’t let Unposted read replies. Mark a note Replied yourself when they answer.');
        return;
      }
      if (checked === 0) toast.success('Nothing to check yet. Replies are looked for on notes you’ve sent.');
      else if (replied === 0) toast.success(`No new replies yet. Checked ${checked === 1 ? '1 sent note' : `${checked} sent notes`}.`);
      else toast.success(replied === 1 ? 'Found a reply. That thread is now marked Replied.' : `Found ${replied} replies. Those threads are now marked Replied.`);
      router.refresh();
    });

  return (
    <Button variant={variant} size={size} className={className} onClick={run} loading={pending}>
      {!pending && <MailCheck aria-hidden="true" />}
      Check for replies
    </Button>
  );
}
