'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';

export type MailNoticeStatus = 'connected' | 'error' | 'unconfigured' | 'denied';
export type MailNoticeProvider = 'gmail' | 'microsoft';

const NAME: Record<MailNoticeProvider, string> = { gmail: 'Gmail', microsoft: 'Outlook' };

function message(status: MailNoticeStatus, provider: MailNoticeProvider | null): { ok: boolean; text: string } {
  const name = provider ? NAME[provider] : 'Your email';
  switch (status) {
    case 'connected':
      return { ok: true, text: `${name} connected. Notes you save will go to your ${provider ? `${name} ` : ''}Drafts.` };
    case 'error':
      return { ok: false, text: `${name} didn’t connect. Try again and allow the requested permissions.` };
    case 'unconfigured':
      return { ok: false, text: `${name} isn’t set up on this server, so it can’t be connected yet.` };
    case 'denied':
      return { ok: false, text: `${name} wasn’t connected because permission to create drafts and send mail wasn’t granted. Try again and allow it.` };
  }
}

/** Shows the result of an OAuth round trip once, then removes ?mail= from the URL. */
export function MailNotice({ status, provider }: { status: MailNoticeStatus; provider: MailNoticeProvider | null }) {
  const router = useRouter();
  const shown = React.useRef(false);

  React.useEffect(() => {
    if (shown.current) return;
    shown.current = true;
    const { ok, text } = message(status, provider);
    if (ok) toast.success(text);
    else toast.error(text);
    router.replace('/settings', { scroll: false });
  }, [status, provider, router]);

  return null;
}
