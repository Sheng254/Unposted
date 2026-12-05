'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Dialog, DialogClose, DialogContent, DialogTrigger } from '@/components/ui/dialog';
import { disconnectMailbox } from '@/server/actions/mailbox';

interface MailDisconnectProps {
  email: string;
  /** Extra sentence for the confirmation, e.g. how to revoke an app password. */
  detail: string;
}

export function MailDisconnect({ email, detail }: MailDisconnectProps) {
  const router = useRouter();
  const [open, setOpen] = React.useState(false);
  const [pending, startTransition] = React.useTransition();

  const disconnect = () =>
    startTransition(async () => {
      const result = await disconnectMailbox();
      if (!result.ok) return void toast.error(result.error);
      setOpen(false);
      toast.success(`${email} disconnected.`);
      router.refresh();
    });

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="secondary">
          Disconnect
        </Button>
      </DialogTrigger>
      <DialogContent
        title="Disconnect your email?"
        description={`We’ll remove access to ${email}. Drafts and sent mail already in your mailbox stay there. ${detail}`}
      >
        <div className="flex justify-end gap-2">
          <DialogClose asChild>
            <Button variant="ghost">Cancel</Button>
          </DialogClose>
          <Button variant="danger" loading={pending} onClick={disconnect}>
            Disconnect
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
