'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Dialog, DialogClose, DialogContent, DialogTrigger } from '@/components/ui/dialog';
import { Field } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { deleteMyAccount } from '@/server/actions/account';

export function DeleteAccount({ email }: { email: string }) {
  const router = useRouter();
  const [open, setOpen] = React.useState(false);
  const [typed, setTyped] = React.useState('');
  const [error, setError] = React.useState<string | null>(null);
  const [pending, startTransition] = React.useTransition();
  const matches = typed.trim().toLowerCase() === email.toLowerCase();

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!matches) return setError('Type your account email exactly as shown to confirm.');
    setError(null);
    startTransition(async () => {
      const result = await deleteMyAccount(typed.trim());
      if (result && !result.ok) {
        setError(result.error);
        return;
      }
      toast.success('Your account and data have been deleted.');
      router.push('/');
      router.refresh();
    });
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        if (!o) {
          setTyped('');
          setError(null);
        }
      }}
    >
      <DialogTrigger asChild>
        <Button variant="danger">
          Delete account
        </Button>
      </DialogTrigger>
      <DialogContent
        title="Delete your account?"
        description="This permanently deletes your profile, matches and outreach history, and disconnects Gmail. It can’t be undone. Emails already in your Gmail are not affected."
      >
        <form onSubmit={submit} noValidate className="flex flex-col gap-4">
          <Field label={`Type ${email} to confirm`} htmlFor="confirm_email" error={error}>
            <Input
              id="confirm_email"
              type="email"
              autoComplete="off"
              value={typed}
              onChange={(e) => setTyped(e.target.value)}
              disabled={pending}
              aria-invalid={!!error}
            />
          </Field>
          <div className="flex justify-end gap-2">
            <DialogClose asChild>
              <Button type="button" variant="ghost">
                Cancel
              </Button>
            </DialogClose>
            <Button type="submit" variant="danger" loading={pending} disabled={!matches}>
              Delete my account
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
