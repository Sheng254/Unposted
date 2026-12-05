'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { Check, Lock, RefreshCw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardBody, CardFooter, CardHeader, CardTitle } from '@/components/ui/card';
import { Dialog, DialogClose, DialogContent } from '@/components/ui/dialog';
import { Field } from '@/components/ui/field';
import { Input, Textarea } from '@/components/ui/input';
import { Kbd } from '@/components/ui/kbd';
import { countWords, runPreSendChecks } from '@/lib/checks';
import type { OutreachRow } from '@/lib/database.types';
import { draftsName, mailboxReady, type MailboxStatus } from '@/lib/mailbox';
import { regenerateDraft, saveToDrafts, sendNow, setNotes, updateDraft } from '@/server/actions/outreach';
import { DeliverCard, type SendAllowance } from './deliver-card';
import { PreSendChecks } from './pre-send-checks';
import { StatusCard } from './status-card';
import { ThreadCard, type ThreadItem } from './thread-card';
import { personalizeGreeting } from '@/lib/greeting';

interface DraftFields {
  recipient_name: string;
  recipient_email: string;
  recipient_role: string;
  subject: string;
  body: string;
  notes: string;
}

const FIELD_KEYS: (keyof DraftFields)[] = ['recipient_name', 'recipient_email', 'recipient_role', 'subject', 'body', 'notes'];

function fieldsFrom(o: OutreachRow): DraftFields {
  return {
    recipient_name: o.recipient_name ?? '',
    recipient_email: o.recipient_email ?? '',
    recipient_role: o.recipient_role ?? '',
    subject: o.subject ?? '',
    body: o.body ?? '',
    notes: o.notes ?? '',
  };
}

function sameFields(a: DraftFields, b: DraftFields) {
  return FIELD_KEYS.every((k) => a[k] === b[k]);
}

interface OutreachEditorProps {
  outreach: OutreachRow;
  companyName: string;
  /** Null when the connection couldn't be checked. */
  mailbox: MailboxStatus | null;
  /** The first note and its follow-ups, oldest first (includes this one). */
  thread: ThreadItem[];
  allowance: SendAllowance;
  /** Extra cards for the side column (rendered on the server). */
  aside?: React.ReactNode;
}

export function OutreachEditor({ outreach, companyName, mailbox, thread, allowance, aside }: OutreachEditorProps) {
  const router = useRouter();
  const [fields, setFields] = React.useState<DraftFields>(() => fieldsFrom(outreach));
  const [baseline, setBaseline] = React.useState<DraftFields>(() => fieldsFrom(outreach));
  const [syncedAt, setSyncedAt] = React.useState(outreach.updated_at);
  const [forceSync, setForceSync] = React.useState(false);
  const [saving, setSaving] = React.useState(false);
  const [savedOnce, setSavedOnce] = React.useState(false);
  const [delivering, setDelivering] = React.useState<'drafts' | 'send' | null>(null);
  const [rewriteOpen, setRewriteOpen] = React.useState(false);
  const [rewriting, startRewrite] = React.useTransition();
  const inFlight = React.useRef<Promise<boolean> | null>(null);

  const dirty = !sameFields(fields, baseline);

  // Pick up server changes (a rewrite, or our own save coming back) without clobbering unsaved typing.
  if (outreach.updated_at !== syncedAt) {
    setSyncedAt(outreach.updated_at);
    if (!dirty || forceSync) {
      const next = fieldsFrom(outreach);
      setFields(next);
      setBaseline(next);
      setForceSync(false);
    }
  }

  const sent = outreach.stage === 'sent' || Boolean(outreach.sent_at);
  const locked = sent;
  const ready = mailboxReady(mailbox);
  const drafts = draftsName(mailbox?.connected ?? null);
  const checks = React.useMemo(
    () => runPreSendChecks({ subject: fields.subject, body: fields.body, recipientEmail: fields.recipient_email }),
    [fields.subject, fields.body, fields.recipient_email],
  );
  const words = countWords(fields.body);

  const fieldsRef = React.useRef(fields);
  const baselineRef = React.useRef(baseline);
  React.useEffect(() => {
    fieldsRef.current = fields;
    baselineRef.current = baseline;
  }, [fields, baseline]);

  const save = React.useCallback(
    async ({ quiet = false }: { quiet?: boolean } = {}): Promise<boolean> => {
      if (inFlight.current) await inFlight.current;
      const snapshot = fieldsRef.current;
      if (sameFields(snapshot, baselineRef.current)) return true;
      const run = (async () => {
        setSaving(true);
        try {
          const result = await updateDraft(outreach.id, snapshot);
          if (!result.ok) {
            toast.error(result.error);
            return false;
          }
          baselineRef.current = snapshot;
          setBaseline(snapshot);
          setSavedOnce(true);
          if (!quiet) toast.success('Draft saved.');
          return true;
        } catch {
          toast.error('Couldn’t save. Check your connection and try again; your text is still here.');
          return false;
        } finally {
          setSaving(false);
        }
      })();
      inFlight.current = run;
      const ok = await run;
      inFlight.current = null;
      return ok;
    },
    [outreach.id],
  );

  const autosave = React.useCallback(() => {
    if (!locked) void save({ quiet: true });
  }, [locked, save]);

  const saveDraftToMailbox = React.useCallback(async () => {
    if (delivering) return;
    setDelivering('drafts');
    try {
      if (!(await save({ quiet: true }))) return;
      const result = await saveToDrafts(outreach.id);
      if (!result.ok) {
        toast.error(result.error);
        return;
      }
      toast.success(`Saved to ${result.data.place}. Review and send it from there when you’re ready.`);
      router.refresh();
    } finally {
      setDelivering(null);
    }
  }, [delivering, outreach.id, router, save]);

  const send = React.useCallback(async (): Promise<boolean> => {
    if (delivering) return false;
    setDelivering('send');
    try {
      if (!(await save({ quiet: true }))) return false;
      const result = await sendNow(outreach.id);
      if (!result.ok) {
        toast.error(result.error);
        return false;
      }
      toast.success(`Sent to ${fieldsRef.current.recipient_email.trim()}. We’ll track replies here.`);
      router.refresh();
      return true;
    } finally {
      setDelivering(null);
    }
  }, [delivering, outreach.id, router, save]);

  const rewrite = () =>
    startRewrite(async () => {
      const result = await regenerateDraft(outreach.id);
      if (!result.ok) {
        toast.error(result.error);
        return;
      }
      setForceSync(true);
      setRewriteOpen(false);
      toast.success('Rewrote your draft. Read it through before sending.');
      router.refresh();
    });

  // Keyboard: Cmd/Ctrl+S saves; Cmd/Ctrl+Enter saves to Drafts when a mailbox is connected.
  React.useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey)) return;
      if (e.key.toLowerCase() === 's') {
        e.preventDefault();
        if (!locked) void save();
      } else if (e.key === 'Enter' && ready && !locked) {
        e.preventDefault();
        void saveDraftToMailbox();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [ready, locked, save, saveDraftToMailbox]);

  // Warn before leaving the page with unsaved edits.
  React.useEffect(() => {
    if (!dirty || locked) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [dirty, locked]);

  const set = (key: keyof DraftFields) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) =>
    setFields((f) => ({ ...f, [key]: e.target.value }));

  const saveStatus = saving ? 'Saving…' : dirty ? 'Unsaved changes' : savedOnce ? 'Saved' : '';

  return (
    <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_20rem]">
      <div className="min-w-0">
        <Card>
          <CardHeader className="items-center">
            <CardTitle>Your note</CardTitle>
            {sent ? (
              <span className="inline-flex items-center gap-1 text-sm text-fg-subtle">
                <Lock className="size-3.5" aria-hidden="true" />
                Sent notes can’t be edited
              </span>
            ) : (
              <Button variant="ghost" size="sm" onClick={() => setRewriteOpen(true)} disabled={rewriting}>
                <RefreshCw aria-hidden="true" />
                Rewrite
              </Button>
            )}
          </CardHeader>
          <CardBody className="flex flex-col gap-4">
            <fieldset className="grid gap-3 sm:grid-cols-3">
              <legend className="sr-only">Recipient</legend>
              <Field label="Name" htmlFor="recipient-name">
                <Input
                  id="recipient-name"
                  value={fields.recipient_name}
                  onChange={set('recipient_name')}
                  onBlur={() => {
                    // "Hi," becomes "Hi Daniel," once you know who you're writing to.
                    setFields((f) => ({ ...f, body: personalizeGreeting(f.body, f.recipient_name) }));
                    autosave();
                  }}
                  readOnly={locked}
                  autoComplete="off"
                  placeholder="Their name"
                />
              </Field>
              <Field label="Email" htmlFor="recipient-email">
                <Input
                  id="recipient-email"
                  type="email"
                  value={fields.recipient_email}
                  onChange={set('recipient_email')}
                  onBlur={autosave}
                  readOnly={locked}
                  autoComplete="off"
                  spellCheck={false}
                  placeholder="Their work email"
                  aria-invalid={checks.items.some((i) => i.id === 'recipient' && i.level === 'block' && fields.recipient_email.trim() !== '') || undefined}
                />
              </Field>
              <Field label="Role" htmlFor="recipient-role">
                <Input
                  id="recipient-role"
                  value={fields.recipient_role}
                  onChange={set('recipient_role')}
                  onBlur={autosave}
                  readOnly={locked}
                  autoComplete="off"
                  placeholder="Founder, Head of Eng…"
                />
              </Field>
            </fieldset>

            <Field label="Subject" htmlFor="draft-subject">
              <Input id="draft-subject" value={fields.subject} onChange={set('subject')} onBlur={autosave} readOnly={locked} />
            </Field>

            <Field label="Message" htmlFor="draft-body">
              <Textarea
                id="draft-body"
                value={fields.body}
                onChange={set('body')}
                onBlur={autosave}
                readOnly={locked}
                rows={14}
                className="min-h-80 resize-y field-sizing-content"
              />
            </Field>
          </CardBody>
          <CardFooter className="justify-between">
            <div className="flex items-center gap-3 text-sm text-fg-subtle">
              <span className="tabular">{words === 1 ? '1 word' : `${words} words`}</span>
              {saveStatus && (
                <span className="inline-flex items-center gap-1" aria-live="polite">
                  {saveStatus === 'Saved' && <Check className="size-3.5 text-success" aria-hidden="true" />}
                  {saveStatus}
                </span>
              )}
            </div>
            {!sent && (
              <div className="flex items-center gap-2">
                <span className="hidden text-xs text-fg-subtle sm:inline">
                  <Kbd>⌘</Kbd> <Kbd>S</Kbd>
                </span>
                <Button variant="secondary" size="sm" onClick={() => void save()} disabled={!dirty} loading={saving}>
                  Save
                </Button>
              </div>
            )}
          </CardFooter>
        </Card>
        {outreach.stage === 'in_drafts' && (
          <p className="mt-2 text-sm text-fg-subtle">
            A copy is in your {drafts}. Edits here don’t change that copy; save it again to add an updated copy, then delete the old one.
          </p>
        )}
      </div>

      <aside className="flex flex-col gap-6">
        {!sent && <PreSendChecks items={checks.items} />}
        <DeliverCard
          mailbox={mailbox}
          allowance={allowance}
          subject={fields.subject}
          body={fields.body}
          recipientName={fields.recipient_name}
          recipientEmail={fields.recipient_email}
          canSend={checks.canSend}
          alreadySent={sent}
          inDrafts={outreach.stage === 'in_drafts'}
          isFollowUp={outreach.parent_id !== null}
          pending={delivering}
          onSaveToDrafts={() => void saveDraftToMailbox()}
          onSend={send}
        />
        <StatusCard
          outreach={outreach}
          companyName={companyName}
          notes={fields.notes}
          onNotesChange={(notes) => setFields((f) => ({ ...f, notes }))}
          onNotesBlur={
            sent
              ? () =>
                  void setNotes(outreach.id, fields.notes).then((r) => {
                    if (!r.ok) toast.error(r.error);
                  })
              : autosave
          }
        />
        <ThreadCard currentId={outreach.id} thread={thread} mailbox={mailbox} />
        {aside}
      </aside>

      <Dialog open={rewriteOpen} onOpenChange={setRewriteOpen}>
        <DialogContent
          title="Rewrite this draft?"
          description="We’ll write a fresh subject and message from the same signal and your profile. Your current text, including unsaved edits, will be replaced."
        >
          <div className="flex justify-end gap-2">
            <DialogClose asChild>
              <Button variant="secondary">Keep my text</Button>
            </DialogClose>
            <Button variant="primary" onClick={rewrite} loading={rewriting}>
              {rewriting ? 'Rewriting…' : 'Rewrite'}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
