'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { ChevronDown, ExternalLink, Eye, EyeOff } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Field } from '@/components/ui/field';
import { Input, Select } from '@/components/ui/input';
import { IMAP_PRESETS, getPreset, type ImapPresetId } from '@/server/mail/presets';
import { connectImap, testMailbox, type ImapConnectInput } from '@/server/actions/mailbox';

interface FormState {
  preset: ImapPresetId;
  email: string;
  username: string;
  appPassword: string;
  imapHost: string;
  imapPort: string;
  smtpHost: string;
  smtpPort: string;
}

function initial(id: ImapPresetId): FormState {
  const p = getPreset(id);
  return {
    preset: p.id,
    email: '',
    username: '',
    appPassword: '',
    imapHost: p.imapHost,
    imapPort: String(p.imapPort),
    smtpHost: p.smtpHost,
    smtpPort: String(p.smtpPort),
  };
}

function toInput(f: FormState): ImapConnectInput {
  const port = (v: string) => (v.trim() === '' ? undefined : Number(v));
  return {
    preset: f.preset,
    email: f.email,
    username: f.username,
    appPassword: f.appPassword,
    imapHost: f.imapHost.trim() || undefined,
    imapPort: port(f.imapPort),
    smtpHost: f.smtpHost.trim() || undefined,
    smtpPort: port(f.smtpPort),
  };
}

/** Connects any IMAP/SMTP mailbox with an app password. Nothing is saved until the sign-in works. */
export function ImapForm({ onCancel }: { onCancel: () => void }) {
  const router = useRouter();
  const [form, setForm] = React.useState<FormState>(() => initial('icloud'));
  const [showPassword, setShowPassword] = React.useState(false);
  const [showServers, setShowServers] = React.useState(false);
  const [result, setResult] = React.useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = React.useState<'test' | 'connect' | null>(null);
  const preset = getPreset(form.preset);
  const serversOpen = showServers || form.preset === 'other';

  const set = (key: keyof FormState) => (e: React.ChangeEvent<HTMLInputElement>) => {
    setForm((f) => ({ ...f, [key]: e.target.value }));
    setResult(null);
  };

  const choosePreset = (id: ImapPresetId) => {
    const p = getPreset(id);
    setForm((f) => ({
      ...f,
      preset: p.id,
      imapHost: p.imapHost,
      imapPort: String(p.imapPort),
      smtpHost: p.smtpHost,
      smtpPort: String(p.smtpPort),
    }));
    setResult(null);
  };

  const test = async () => {
    setBusy('test');
    setResult(null);
    try {
      const res = await testMailbox(toInput(form));
      setResult(res.ok ? { ok: true, text: res.data.message } : { ok: false, text: res.error });
    } catch {
      setResult({ ok: false, text: 'Couldn’t reach Unposted. Check your connection and try again.' });
    } finally {
      setBusy(null);
    }
  };

  const connect = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy('connect');
    setResult(null);
    try {
      const res = await connectImap(toInput(form));
      if (!res.ok) {
        setResult({ ok: false, text: res.error });
        return;
      }
      setForm((f) => ({ ...f, appPassword: '' }));
      toast.success(`Connected ${res.data.email}. Notes you save will go to its Drafts folder.`);
      router.refresh();
    } catch {
      setResult({ ok: false, text: 'Couldn’t reach Unposted. Check your connection and try again.' });
    } finally {
      setBusy(null);
    }
  };

  return (
    <form onSubmit={connect} noValidate className="flex flex-col gap-4 rounded-md border border-border bg-surface-2 p-4">
      <Field label="Email provider" htmlFor="imap-preset">
        <div className="relative">
          <Select id="imap-preset" value={form.preset} onChange={(e) => choosePreset(e.target.value as ImapPresetId)} disabled={busy !== null}>
            {IMAP_PRESETS.map((p) => (
              <option key={p.id} value={p.id}>
                {p.label}
              </option>
            ))}
          </Select>
          <ChevronDown className="pointer-events-none absolute right-2 top-1/2 size-4 -translate-y-1/2 text-fg-subtle" aria-hidden="true" />
        </div>
      </Field>

      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Email address" htmlFor="imap-email">
          <Input
            id="imap-email"
            type="email"
            value={form.email}
            onChange={set('email')}
            autoComplete="email"
            spellCheck={false}
            placeholder="you@example.com"
            disabled={busy !== null}
            required
          />
        </Field>
        <Field label="Username" htmlFor="imap-username" hint="Leave blank if it’s your email address.">
          <Input
            id="imap-username"
            value={form.username}
            onChange={set('username')}
            autoComplete="off"
            spellCheck={false}
            disabled={busy !== null}
          />
        </Field>
      </div>

      <Field
        label="App password"
        htmlFor="imap-app-password"
        hint={
          <>
            {preset.help}{' '}
            {preset.helpUrl && (
              <a href={preset.helpUrl} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-accent hover:underline">
                Create one
                <ExternalLink className="size-3.5" aria-hidden="true" />
                <span className="sr-only">(opens in a new tab)</span>
              </a>
            )}
          </>
        }
      >
        <div className="flex items-center gap-1">
          <Input
            id="imap-app-password"
            type={showPassword ? 'text' : 'password'}
            value={form.appPassword}
            onChange={set('appPassword')}
            autoComplete="off"
            spellCheck={false}
            disabled={busy !== null}
            required
          />
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label={showPassword ? 'Hide app password' : 'Show app password'}
            aria-pressed={showPassword}
            onClick={() => setShowPassword((v) => !v)}
          >
            {showPassword ? <EyeOff aria-hidden="true" /> : <Eye aria-hidden="true" />}
          </Button>
        </div>
      </Field>

      {form.preset !== 'other' && (
        <Button
          type="button"
          variant="link"
          size="sm"
          className="self-start"
          aria-expanded={serversOpen}
          aria-controls="imap-servers"
          onClick={() => setShowServers((v) => !v)}
        >
          {serversOpen ? 'Hide server settings' : 'Change server settings'}
        </Button>
      )}

      {serversOpen && (
        <fieldset id="imap-servers" className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_6rem]">
          <legend className="sr-only">Server settings</legend>
          <Field label="IMAP server" htmlFor="imap-host">
            <Input id="imap-host" value={form.imapHost} onChange={set('imapHost')} spellCheck={false} placeholder="imap.example.com" disabled={busy !== null} />
          </Field>
          <Field label="Port" htmlFor="imap-port">
            <Input id="imap-port" type="number" inputMode="numeric" className="tabular" value={form.imapPort} onChange={set('imapPort')} disabled={busy !== null} />
          </Field>
          <Field label="SMTP server" htmlFor="smtp-host">
            <Input id="smtp-host" value={form.smtpHost} onChange={set('smtpHost')} spellCheck={false} placeholder="smtp.example.com" disabled={busy !== null} />
          </Field>
          <Field label="Port" htmlFor="smtp-port">
            <Input id="smtp-port" type="number" inputMode="numeric" className="tabular" value={form.smtpPort} onChange={set('smtpPort')} disabled={busy !== null} />
          </Field>
        </fieldset>
      )}

      {result && (
        <p
          role={result.ok ? 'status' : 'alert'}
          className={result.ok ? 'rounded-md bg-success-soft px-3 py-2 text-sm text-success-soft-fg' : 'rounded-md bg-danger-soft px-3 py-2 text-sm text-danger-soft-fg'}
        >
          {result.text}
        </p>
      )}

      <p className="text-sm text-fg-subtle">
        We sign in to check the settings before saving anything. Your app password is stored encrypted and is only used to
        save drafts, send mail you approve and look for replies.
      </p>

      <div className="flex flex-wrap justify-end gap-2">
        <Button type="button" variant="ghost" onClick={onCancel} disabled={busy !== null}>
          Cancel
        </Button>
        <Button type="button" variant="secondary" onClick={() => void test()} loading={busy === 'test'} disabled={busy !== null}>
          Test connection
        </Button>
        <Button type="submit" variant="primary" loading={busy === 'connect'} disabled={busy !== null}>
          Connect
        </Button>
      </div>
    </form>
  );
}
