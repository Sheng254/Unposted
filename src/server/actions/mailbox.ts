'use server';

import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { requireUser } from '../auth';
import { LimitError, runAction, type ActionResult } from '../action-result';
import { withAdmin } from '../db/client';
import { env } from '../env';
import { encrypt } from '@/lib/crypto';
import { isValidEmail } from '@/lib/checks';
import { disconnectMailboxFor, getProvider } from '../mail';
import { verifyImapSettings, type ImapSettings } from '../mail/imap';
import { IMAP_PORTS, IMAP_PRESET_IDS, SMTP_PORTS, getPreset } from '../mail/presets';

/** IMAP/SMTP sign-in attempts per user, to stop this server being used to guess passwords. */
const ATTEMPT_WINDOW_MS = 10 * 60_000;
const MAX_ATTEMPTS = 6;
const attempts = new Map<string, number[]>();

function throttle(userId: string): void {
  const now = Date.now();
  const recent = (attempts.get(userId) ?? []).filter((t) => now - t < ATTEMPT_WINDOW_MS);
  if (recent.length >= MAX_ATTEMPTS) {
    throw new LimitError('Too many connection attempts. Wait 10 minutes, then check your settings and try again.');
  }
  recent.push(now);
  attempts.set(userId, recent);
}

const HOST_RE = /^(?=.{1,253}$)(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)*[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$|^\d{1,3}(?:\.\d{1,3}){3}$/;
const host = (label: string) =>
  z.string().trim().toLowerCase().min(1, `Enter the ${label} server name.`).regex(HOST_RE, `Enter a valid ${label} server name, like ${label.toLowerCase()}.example.com.`);
const port = (allowed: readonly number[], label: string) =>
  z.coerce
    .number({ invalid_type_error: `Enter the ${label} port.` })
    .int()
    .refine((p) => allowed.includes(p), `Use a standard ${label} port: ${allowed.join(', ')}.`);

const imapInputSchema = z.object({
  preset: z.enum(IMAP_PRESET_IDS, { errorMap: () => ({ message: 'Choose your email provider.' }) }),
  email: z.string().trim().toLowerCase().max(254).refine(isValidEmail, 'Enter the email address you send from.'),
  username: z.string().trim().max(254).optional().default(''),
  appPassword: z.string().min(1, 'Enter the app password.').max(256, 'That app password is too long.'),
  imapHost: host('IMAP').optional(),
  imapPort: port(IMAP_PORTS, 'IMAP').optional(),
  smtpHost: host('SMTP').optional(),
  smtpPort: port(SMTP_PORTS, 'SMTP').optional(),
});

export type ImapConnectInput = z.input<typeof imapInputSchema>;

/** Preset values fill anything not given; explicit host/ports win (e.g. Zoho EU, GMX .net). */
function toSettings(input: z.infer<typeof imapInputSchema>): ImapSettings {
  const preset = getPreset(input.preset);
  const settings: ImapSettings = {
    email: input.email,
    username: input.username || input.email,
    // App passwords are often shown in groups ("abcd efgh ijkl mnop"); providers expect them without spaces.
    password: /^[a-z]{4}( [a-z]{4}){3}$/i.test(input.appPassword.trim()) ? input.appPassword.replace(/\s+/g, '') : input.appPassword,
    imapHost: input.imapHost || preset.imapHost,
    imapPort: input.imapPort ?? preset.imapPort,
    smtpHost: input.smtpHost || preset.smtpHost,
    smtpPort: input.smtpPort ?? preset.smtpPort,
  };
  if (!settings.imapHost) throw new z.ZodError([{ code: 'custom', path: ['imapHost'], message: 'Enter the IMAP server name.' }]);
  if (!settings.smtpHost) throw new z.ZodError([{ code: 'custom', path: ['smtpHost'], message: 'Enter the SMTP server name.' }]);
  return settings;
}

/** Signs in to IMAP and SMTP with an app password, finds Drafts, then saves the (encrypted) connection. */
export async function connectImap(input: ImapConnectInput): Promise<ActionResult<{ email: string }>> {
  return runAction(async () => {
    const parsed = imapInputSchema.parse(input);
    const session = await requireUser();
    const settings = toSettings(parsed);
    throttle(session.userId);
    const { draftsMailbox } = await verifyImapSettings(settings);

    const secretEnc = encrypt(settings.password, env.encryptionKey());
    await withAdmin((sql) =>
      sql.run(
        `insert into mail_accounts
           (user_id, provider, email, access_token_enc, refresh_token_enc, token_expires_at, scopes, connected_at,
            imap_host, imap_port, smtp_host, smtp_port, username, secret_enc, drafts_mailbox)
         values ($1, 'imap', $2, null, null, null, '', $3, $4, $5, $6, $7, $8, $9, $10)
         on conflict (user_id) do update set
           provider = 'imap', email = excluded.email, access_token_enc = null, refresh_token_enc = null,
           token_expires_at = null, scopes = '', connected_at = excluded.connected_at,
           imap_host = excluded.imap_host, imap_port = excluded.imap_port,
           smtp_host = excluded.smtp_host, smtp_port = excluded.smtp_port,
           username = excluded.username, secret_enc = excluded.secret_enc, drafts_mailbox = excluded.drafts_mailbox`,
        [
          session.userId,
          settings.email,
          new Date().toISOString(),
          settings.imapHost,
          settings.imapPort,
          settings.smtpHost,
          settings.smtpPort,
          settings.username,
          secretEnc,
          draftsMailbox,
        ],
      ),
    );
    revalidatePath('/settings');
    revalidatePath('/outreach', 'layout');
    return { email: settings.email };
  });
}

export async function disconnectMailbox(): Promise<ActionResult> {
  return runAction(async () => {
    const session = await requireUser();
    await disconnectMailboxFor(session.userId);
    revalidatePath('/settings');
    revalidatePath('/outreach', 'layout');
    return undefined;
  });
}

/**
 * With settings: signs in to IMAP + SMTP without saving anything (the "Test connection" button).
 * Without: checks the connected mailbox still works, by reading the inbox where access allows.
 */
export async function testMailbox(input?: ImapConnectInput): Promise<ActionResult<{ message: string }>> {
  return runAction(async () => {
    if (input) {
      const parsed = imapInputSchema.parse(input);
      const session = await requireUser();
      const settings = toSettings(parsed);
      throttle(session.userId);
      const { draftsMailbox } = await verifyImapSettings(settings);
      return { message: `Signed in to IMAP and SMTP. Drafts will be saved to “${draftsMailbox}”.` };
    }
    const session = await requireUser();
    throttle(session.userId);
    const provider = await getProvider(session.userId);
    if (!provider.canReadReplies) {
      return { message: `${provider.email} is connected. Unposted can save drafts and send, but can’t read replies with the access granted.` };
    }
    // A cheap, read-only round trip: look for mail from yourself in the last day.
    await provider.findReplies(new Date(Date.now() - 24 * 3600_000).toISOString(), [provider.email]);
    return { message: `${provider.email} is connected and working.` };
  });
}
