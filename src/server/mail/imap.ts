import 'server-only';
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { ImapFlow, type ListResponse } from 'imapflow';
import nodemailer from 'nodemailer';
import { env } from '../env';
import { UpstreamError } from '../action-result';
import { decrypt } from '@/lib/crypto';
import { buildMimeMessage, cleanMessageId, newMessageId } from '@/lib/mime';
import type { MailAccountRow } from '@/lib/database.types';
import { isImplicitTls, presetForHost } from './presets';
import type { FoundReply, MailProvider, OutgoingMessage, SavedDraft, SentMessage } from './types';
import { chunk, extractAddress, normaliseRecipients } from './util';

/**
 * Any provider over IMAP (drafts, reply detection) + SMTP (sending), signed in with an app password.
 * TLS is always on: implicit on 993/465, required STARTTLS otherwise. Every network step has a 15 s timeout.
 */

const TIMEOUT_MS = 15_000;
const OPERATION_DEADLINE_MS = 45_000;
const MAX_REPLY_UIDS = 200;

export interface ImapSettings {
  email: string;
  username: string;
  password: string;
  imapHost: string;
  imapPort: number;
  smtpHost: string;
  smtpPort: number;
}

// ---------------------------------------------------------------------------
// Pure helpers (unit tested)
// ---------------------------------------------------------------------------

type MailboxListing = Pick<ListResponse, 'path' | 'specialUse' | 'flags'>;

const FALLBACK_NAMES: Record<'\\Drafts' | '\\Sent', string[]> = {
  '\\Drafts': ['Drafts', 'INBOX.Drafts', '[Gmail]/Drafts', 'INBOX/Drafts', 'Draft', 'Draft Messages'],
  '\\Sent': ['Sent', 'INBOX.Sent', '[Gmail]/Sent Mail', 'Sent Items', 'Sent Messages', 'INBOX/Sent', 'Sent Mail'],
};

/**
 * Finds the Drafts (or Sent) mailbox: SPECIAL-USE attribute first (RFC 6154), then well-known
 * names, compared case-insensitively. Returns the path to use with APPEND, or null.
 */
export function resolveSpecialMailbox(list: MailboxListing[], use: '\\Drafts' | '\\Sent'): string | null {
  const bySpecialUse = list.find((m) => m.specialUse === use || m.flags?.has(use));
  if (bySpecialUse) return bySpecialUse.path;
  for (const name of FALLBACK_NAMES[use]) {
    const hit = list.find((m) => m.path.toLowerCase() === name.toLowerCase());
    if (hit) return hit.path;
  }
  return null;
}

/** The RFC 5322 message we APPEND to Drafts / send over SMTP, plus its Message-ID. */
export function buildImapMessage(
  from: string,
  msg: OutgoingMessage,
  opts: { messageId?: string; date?: Date; boundary?: string } = {},
): { raw: string; messageId: string } {
  const messageId = opts.messageId ?? newMessageId(from);
  const parent = cleanMessageId(msg.replyTo?.messageId);
  const root = cleanMessageId(msg.replyTo?.threadId);
  const references = [root, parent].filter((r, i, all): r is string => r !== null && all.indexOf(r) === i);
  const raw = buildMimeMessage({
    from,
    to: msg.to,
    toName: msg.toName,
    subject: msg.subject,
    text: msg.text,
    messageId,
    date: opts.date ?? new Date(),
    inReplyTo: parent ?? undefined,
    references,
    boundary: opts.boundary,
  });
  return { raw, messageId };
}

/** True for loopback, private, link-local, CGNAT and unspecified addresses (IPv4 and IPv6). */
export function isPrivateAddress(ip: string): boolean {
  const mapped = ip.toLowerCase().match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  const v4 = mapped ? mapped[1] : ip;
  if (isIP(v4) === 4) {
    const [a, b] = v4.split('.').map(Number);
    return (
      a === 0 || a === 10 || a === 127 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168)
    );
  }
  const v6 = ip.toLowerCase();
  return v6 === '::' || v6 === '::1' || /^f[cd]/.test(v6) || /^fe[89ab]/.test(v6);
}

export function isLoopbackAddress(ip: string): boolean {
  const v = ip.toLowerCase().replace(/^::ffff:/, '');
  return v === '::1' || /^127\./.test(v);
}

function errorField(err: unknown, key: string): unknown {
  return err && typeof err === 'object' && key in err ? (err as Record<string, unknown>)[key] : undefined;
}

const UNREACHABLE_CODES = new Set([
  'ECONNREFUSED', 'ETIMEDOUT', 'ETIMEOUT', 'CONNECT_TIMEOUT', 'GREETING_TIMEOUT', 'UPGRADE_TIMEOUT', 'ECONNECTION',
  'ESOCKET', 'EHOSTUNREACH', 'ENETUNREACH', 'ECONNRESET', 'NoConnection', 'EConnectionClosed', 'EPIPE',
]);

/** Turns IMAP/SMTP/DNS errors into one plain sentence that says what to do. Never includes secrets. */
export function describeMailError(err: unknown, where: { service: 'IMAP' | 'SMTP'; host: string; port: number }): string {
  const code = String(errorField(err, 'code') ?? '');
  const text = [err instanceof Error ? err.message : '', String(errorField(err, 'responseText') ?? ''), String(errorField(err, 'response') ?? '')].join(' ');
  const target = `${where.host}:${where.port}`;
  if (errorField(err, 'authenticationFailed') === true || code === 'EAUTH' || /AUTHENTICATIONFAILED|invalid credentials|authentication failed|\b535\b|LOGIN failed/i.test(text)) {
    return where.service === 'IMAP'
      ? 'Your provider rejected the app password. Check the username and app password, and that IMAP access is turned on for this account.'
      : 'Your provider rejected the app password for sending (SMTP). Check the username and app password, and that SMTP is allowed for this account.';
  }
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN' || code === 'ENODATA') return `Couldn’t find ${where.host}. Check the server name.`;
  if (errorField(err, 'tlsFailed') === true || /CERT|SSL|TLS|SELF_SIGNED|DEPTH_ZERO/i.test(code) || /certificate|wrong version number|tls/i.test(text)) {
    return `Couldn’t make a secure connection to ${target}. Check the port: usually 993 for IMAP and 465 or 587 for SMTP.`;
  }
  if (UNREACHABLE_CODES.has(code) || /timed? ?out|connection (closed|refused)/i.test(text)) {
    return `Couldn’t reach ${target}. Check the server name and port, then try again.`;
  }
  return `The ${where.service} server at ${target} didn’t accept the connection. Check the settings and try again.`;
}

// ---------------------------------------------------------------------------
// Network
// ---------------------------------------------------------------------------

interface Endpoint {
  host: string;
  port: number;
  /** Resolved once and connected to directly, so DNS can't be swapped between check and use. */
  address: string;
  loopback: boolean;
}

async function resolveEndpoint(host: string, port: number, service: 'IMAP' | 'SMTP'): Promise<Endpoint> {
  let address: string;
  try {
    address = isIP(host) ? host : (await lookup(host)).address;
  } catch (err) {
    throw new UpstreamError(describeMailError(err, { service, host, port }));
  }
  if (isPrivateAddress(address) && !env.allowPrivateMailHosts()) {
    throw new UpstreamError(`${host} points to a private network address, which this server doesn’t allow. Use your provider’s public ${service} server.`);
  }
  return { host, port, address, loopback: isLoopbackAddress(address) };
}

function withDeadline<T>(work: Promise<T>, ms: number, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new UpstreamError(message)), ms);
  });
  return Promise.race([work, timeout]).finally(() => clearTimeout(timer));
}

function imapClient(ep: Endpoint, username: string, password: string): ImapFlow {
  const implicit = isImplicitTls(ep.port);
  const client = new ImapFlow({
    host: ep.address,
    servername: isIP(ep.host) ? undefined : ep.host,
    port: ep.port,
    secure: implicit,
    ...(implicit ? {} : { doSTARTTLS: true }),
    auth: { user: username, pass: password },
    logger: false,
    disableAutoIdle: true,
    connectionTimeout: TIMEOUT_MS,
    greetingTimeout: TIMEOUT_MS,
    socketTimeout: TIMEOUT_MS,
    // Self-signed certificates are accepted only on loopback (e.g. Proton Mail Bridge).
    tls: { rejectUnauthorized: !ep.loopback, ...(isIP(ep.host) ? {} : { servername: ep.host }) },
  });
  // Without a listener a late socket error would crash the process.
  client.on('error', (err: unknown) => console.error('[imap] connection error', String(errorField(err, 'code') ?? 'unknown')));
  return client;
}

async function withImap<T>(ep: Endpoint, username: string, password: string, fn: (client: ImapFlow) => Promise<T>): Promise<T> {
  const where = { service: 'IMAP' as const, host: ep.host, port: ep.port };
  const client = imapClient(ep, username, password);
  try {
    await client.connect();
  } catch (err) {
    client.close();
    throw new UpstreamError(describeMailError(err, where));
  }
  try {
    return await withDeadline(fn(client), OPERATION_DEADLINE_MS, `${ep.host} took too long to respond. Try again.`);
  } catch (err) {
    if (err instanceof UpstreamError) throw err;
    throw new UpstreamError(describeMailError(err, where));
  } finally {
    await client.logout().catch(() => client.close());
  }
}

function smtpTransport(ep: Endpoint, username: string, password: string) {
  const implicit = isImplicitTls(ep.port);
  return nodemailer.createTransport({
    host: ep.address,
    port: ep.port,
    secure: implicit,
    requireTLS: !implicit,
    auth: { user: username, pass: password },
    connectionTimeout: TIMEOUT_MS,
    greetingTimeout: TIMEOUT_MS,
    socketTimeout: TIMEOUT_MS,
    logger: false,
    debug: false,
    tls: { rejectUnauthorized: !ep.loopback, ...(isIP(ep.host) ? {} : { servername: ep.host }) },
  });
}

/**
 * Signs in to IMAP and SMTP with the given settings and finds the Drafts folder.
 * Nothing is sent and nothing is saved. Throws UpstreamError with a human message on failure.
 */
export async function verifyImapSettings(s: ImapSettings): Promise<{ draftsMailbox: string }> {
  const [imapEp, smtpEp] = await Promise.all([resolveEndpoint(s.imapHost, s.imapPort, 'IMAP'), resolveEndpoint(s.smtpHost, s.smtpPort, 'SMTP')]);
  const draftsMailbox = await withImap(imapEp, s.username, s.password, async (client) => {
    const box = resolveSpecialMailbox(await client.list(), '\\Drafts');
    if (!box) throw new UpstreamError('We signed in, but couldn’t find a Drafts folder. Create a folder named Drafts in your mail app, then try again.');
    return box;
  });
  const transport = smtpTransport(smtpEp, s.username, s.password);
  try {
    await withDeadline(transport.verify(), OPERATION_DEADLINE_MS, `${s.smtpHost} took too long to respond. Try again.`);
  } catch (err) {
    if (err instanceof UpstreamError) throw err;
    throw new UpstreamError(describeMailError(err, { service: 'SMTP', host: s.smtpHost, port: s.smtpPort }));
  } finally {
    transport.close();
  }
  return { draftsMailbox };
}

type ImapRow = Pick<MailAccountRow, 'email' | 'imap_host' | 'imap_port' | 'smtp_host' | 'smtp_port' | 'username' | 'secret_enc' | 'drafts_mailbox'>;

const RECONNECT = 'Your mailbox settings are incomplete. Reconnect your email in Settings.';

export function createImapProvider(row: ImapRow): MailProvider {
  const { imap_host: imapHost, imap_port: imapPort, smtp_host: smtpHost, smtp_port: smtpPort, username, secret_enc: secretEnc } = row;
  if (!imapHost || !imapPort || !smtpHost || !smtpPort || !username || !secretEnc) throw new UpstreamError(RECONNECT);
  const password = () => {
    try {
      return decrypt(secretEnc, env.encryptionKey());
    } catch {
      throw new UpstreamError('We can’t read your saved app password anymore. Reconnect your email in Settings.');
    }
  };
  const imap = async <T>(fn: (client: ImapFlow) => Promise<T>) =>
    withImap(await resolveEndpoint(imapHost, imapPort, 'IMAP'), username, password(), fn);
  const smtpSavesSent = presetForHost(imapHost)?.smtpSavesSent ?? false;
  const threadOf = (msg: OutgoingMessage, messageId: string) => cleanMessageId(msg.replyTo?.threadId) ?? messageId;

  return {
    kind: 'imap',
    email: row.email,
    canReadReplies: true,

    async saveDraft(msg): Promise<SavedDraft> {
      const { raw, messageId } = buildImapMessage(row.email, msg);
      return imap(async (client) => {
        const box = row.drafts_mailbox || resolveSpecialMailbox(await client.list(), '\\Drafts');
        if (!box) throw new UpstreamError('We couldn’t find your Drafts folder. Create a folder named Drafts in your mail app, then try again.');
        const res = await client.append(box, raw, ['\\Draft', '\\Seen']);
        if (!res) throw new UpstreamError('Your mail server didn’t confirm the draft. Check your Drafts folder before trying again.');
        return { draftId: res.uid ? String(res.uid) : messageId, messageId, threadId: threadOf(msg, messageId) };
      });
    },

    async send(msg): Promise<SentMessage> {
      const { raw, messageId } = buildImapMessage(row.email, msg);
      const ep = await resolveEndpoint(smtpHost, smtpPort, 'SMTP');
      const transport = smtpTransport(ep, username, password());
      try {
        await withDeadline(
          transport.sendMail({ envelope: { from: row.email, to: [msg.to] }, raw }),
          OPERATION_DEADLINE_MS,
          'Your mail server took too long to confirm the send. Check your Sent folder before trying again.',
        );
      } catch (err) {
        if (err instanceof UpstreamError) throw err;
        throw new UpstreamError(describeMailError(err, { service: 'SMTP', host: smtpHost, port: smtpPort }));
      } finally {
        transport.close();
      }

      if (!smtpSavesSent) {
        // Most providers don't file SMTP mail in Sent by themselves; add a copy unless one is already there.
        try {
          await imap(async (client) => {
            const sent = resolveSpecialMailbox(await client.list(), '\\Sent');
            if (!sent) return;
            const lock = await client.getMailboxLock(sent);
            try {
              const existing = await client.search({ header: { 'message-id': messageId } }, { uid: true });
              if (existing && existing.length > 0) return;
            } finally {
              lock.release();
            }
            await client.append(sent, raw, ['\\Seen']);
          });
        } catch (err) {
          console.error('[imap] sent, but saving a copy to Sent failed', err instanceof Error ? err.message : err);
        }
      }
      return { messageId, threadId: threadOf(msg, messageId) };
    },

    async findReplies(sinceIso, recipients): Promise<FoundReply[]> {
      const wanted = normaliseRecipients(recipients);
      if (wanted.length === 0) return [];
      const since = new Date(sinceIso);
      return imap(async (client) => {
        const lock = await client.getMailboxLock('INBOX', { readOnly: true });
        try {
          const uids = new Set<number>();
          for (const group of chunk(wanted, 10)) {
            const query = group.length === 1 ? { since, from: group[0] } : { since, or: group.map((from) => ({ from })) };
            const hits = await client.search(query, { uid: true });
            for (const uid of hits || []) uids.add(uid);
          }
          if (uids.size === 0) return [];
          const recent = [...uids].sort((a, b) => b - a).slice(0, MAX_REPLY_UIDS);
          const messages = await client.fetchAll(recent.join(','), { uid: true, envelope: true, internalDate: true }, { uid: true });
          const found: FoundReply[] = [];
          for (const m of messages) {
            const from = extractAddress(m.envelope?.from?.[0]?.address);
            if (!wanted.includes(from)) continue;
            const when = m.internalDate ?? m.envelope?.date;
            found.push({
              from,
              messageId: m.envelope?.messageId || `uid:${m.uid}`,
              threadId: m.envelope?.inReplyTo || undefined,
              date: new Date(when ?? Date.now()).toISOString(),
            });
          }
          return found;
        } finally {
          lock.release();
        }
      });
    },

    async disconnect() {
      // App passwords can only be revoked by the user at their provider; the stored copy is deleted by the caller.
    },
  };
}
