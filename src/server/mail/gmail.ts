import 'server-only';
import { z } from 'zod';
import { ConfigError, env } from '../env';
import { UpstreamError } from '../action-result';
import { decrypt } from '@/lib/crypto';
import { buildMimeMessage, toBase64Url } from '@/lib/mime';
import type { MailAccountRow } from '@/lib/database.types';
import {
  OAUTH_TIMEOUT_MS,
  OAuthHttpError,
  getOAuthAccessToken,
  postTokenForm,
  startPkce,
  type TokenResponse,
} from './oauth';
import type { FoundReply, MailProvider, OutgoingMessage, SavedDraft, SentMessage } from './types';
import { chunk, extractAddress, normaliseRecipients } from './util';

/**
 * Gmail via the Gmail API. OAuth 2.0 authorization code + PKCE; by default only the
 * `gmail.compose` scope (create drafts, send). Reply detection works only when the
 * server opts in to `gmail.readonly` (GOOGLE_GMAIL_READ_REPLIES=true) and the user granted it.
 */

export const GMAIL_COMPOSE_SCOPE = 'https://www.googleapis.com/auth/gmail.compose';
export const GMAIL_READONLY_SCOPE = 'https://www.googleapis.com/auth/gmail.readonly';
const READ_SCOPES = new Set([GMAIL_READONLY_SCOPE, 'https://www.googleapis.com/auth/gmail.modify', 'https://mail.google.com/']);
export const GMAIL_OAUTH_COOKIE = 'unposted_gmail_oauth';
export const GMAIL_COOKIE_PATH = '/api/gmail';

const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const USERINFO_URL = 'https://openidconnect.googleapis.com/v1/userinfo';
const REVOKE_URL = 'https://oauth2.googleapis.com/revoke';
const GMAIL_API = 'https://gmail.googleapis.com/gmail/v1/users/me';
const TIMEOUT_MS = 15_000;
const RECONNECT = 'Gmail access expired. Reconnect Gmail in Settings.';

export type GoogleConfig = NonNullable<ReturnType<typeof env.google>>;

export function gmailScopes(google: Pick<GoogleConfig, 'readReplies'>): string[] {
  return ['openid', 'email', GMAIL_COMPOSE_SCOPE, ...(google.readReplies ? [GMAIL_READONLY_SCOPE] : [])];
}

export function canReadGmail(scopes: string[]): boolean {
  return scopes.some((s) => READ_SCOPES.has(s));
}

/** Creates state + PKCE pair, the signed cookie that carries them, and the Google consent URL. */
export function startGmailOAuth(google: GoogleConfig, userId: string): { url: string; cookieValue: string } {
  const { state, challenge, cookieValue } = startPkce(userId, 'gmail');
  const params = new URLSearchParams({
    client_id: google.clientId,
    redirect_uri: google.redirectUri,
    response_type: 'code',
    scope: gmailScopes(google).join(' '),
    access_type: 'offline',
    prompt: 'consent',
    include_granted_scopes: 'true',
    state,
    code_challenge: challenge,
    code_challenge_method: 'S256',
  });
  return { url: `${AUTH_URL}?${params.toString()}`, cookieValue };
}

export function exchangeGmailCode(google: GoogleConfig, code: string, verifier: string): Promise<TokenResponse> {
  return postTokenForm(TOKEN_URL, {
    client_id: google.clientId,
    client_secret: google.clientSecret,
    grant_type: 'authorization_code',
    code,
    code_verifier: verifier,
    redirect_uri: google.redirectUri,
  });
}

function refreshGmailToken(google: GoogleConfig, refreshToken: string): Promise<TokenResponse> {
  return postTokenForm(TOKEN_URL, {
    client_id: google.clientId,
    client_secret: google.clientSecret,
    grant_type: 'refresh_token',
    refresh_token: refreshToken,
  });
}

export async function fetchGoogleEmail(accessToken: string): Promise<string> {
  const res = await fetch(USERINFO_URL, {
    headers: { Authorization: `Bearer ${accessToken}` },
    signal: AbortSignal.timeout(OAUTH_TIMEOUT_MS),
    cache: 'no-store',
  });
  if (!res.ok) throw new OAuthHttpError(res.status, 'userinfo_failed');
  const data = z.object({ email: z.string().email(), email_verified: z.boolean().optional() }).parse(await res.json());
  if (data.email_verified === false) throw new OAuthHttpError(400, 'email_not_verified');
  return data.email;
}

/** Best effort: a failure here must not block disconnecting locally. */
async function revokeGoogleToken(token: string): Promise<void> {
  try {
    await fetch(REVOKE_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ token }),
      signal: AbortSignal.timeout(OAUTH_TIMEOUT_MS),
    });
  } catch (err) {
    console.error('[gmail] token revoke failed', err instanceof Error ? err.message : err);
  }
}

export function gmailNotConfiguredError(): ConfigError {
  return new ConfigError('Gmail', 'GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET', 'Gmail isn’t set up on this server anymore. Connect another mailbox in Settings, or copy the message instead.');
}

async function gmailErrorMessage(res: Response): Promise<string> {
  const body = (await res.json().catch(() => ({}))) as { error?: { message?: string } };
  const detail = body.error?.message;
  switch (true) {
    case res.status === 401:
      return RECONNECT;
    case res.status === 403:
      return 'Gmail refused the request. Reconnect Gmail in Settings and allow Unposted to create drafts.';
    case res.status === 429:
      return 'Gmail is limiting requests right now. Wait a few minutes and try again.';
    case res.status >= 500:
      return 'Gmail is having trouble right now. Try again in a few minutes.';
    default:
      return detail ? `Gmail rejected the message: ${detail}` : 'Gmail rejected the message. Check the recipient and try again.';
  }
}

async function gmailFetch<T>(token: string, path: string, init: { method: 'GET' | 'POST'; body?: unknown }): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${GMAIL_API}${path}`, {
      method: init.method,
      headers: { Authorization: `Bearer ${token}`, ...(init.body === undefined ? {} : { 'Content-Type': 'application/json' }) },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
      signal: AbortSignal.timeout(TIMEOUT_MS),
      cache: 'no-store',
    });
  } catch {
    throw new UpstreamError('Could not reach Gmail. Check your connection and try again.');
  }
  if (!res.ok) throw new UpstreamError(await gmailErrorMessage(res));
  return (await res.json()) as T;
}

/** Gmail search query for replies: inbox, after a date, from any of the addresses. */
export function gmailReplyQuery(sinceIso: string, recipients: string[]): string {
  const after = Math.floor(Date.parse(sinceIso) / 1000);
  return `in:inbox after:${after} from:(${recipients.join(' OR ')})`;
}

const listSchema = z.object({ messages: z.array(z.object({ id: z.string(), threadId: z.string().optional() })).optional() });
const metaSchema = z.object({
  id: z.string(),
  threadId: z.string().optional(),
  internalDate: z.string().optional(),
  payload: z.object({ headers: z.array(z.object({ name: z.string(), value: z.string() })).optional() }).optional(),
});

type GmailRow = Pick<MailAccountRow, 'email' | 'access_token_enc' | 'refresh_token_enc' | 'token_expires_at' | 'scopes'>;

export function createGmailProvider(userId: string, row: GmailRow): MailProvider {
  const google = env.google();
  if (!google) throw gmailNotConfiguredError();
  const accessToken = () =>
    getOAuthAccessToken(userId, row, (rt) => refreshGmailToken(google, rt), {
      reconnect: RECONNECT,
      unreachable: 'Could not reach Google to refresh Gmail access. Try again shortly.',
    });

  const raw = (from: string, msg: OutgoingMessage) =>
    toBase64Url(buildMimeMessage({ from, to: msg.to, toName: msg.toName, subject: msg.subject, text: msg.text }));
  const thread = (msg: OutgoingMessage) => (msg.replyTo?.threadId ? { threadId: msg.replyTo.threadId } : {});

  return {
    kind: 'gmail',
    email: row.email,
    canReadReplies: canReadGmail(row.scopes.split(/\s+/)),

    async saveDraft(msg): Promise<SavedDraft> {
      const { token, email } = await accessToken();
      const data = await gmailFetch<{ id?: string; message?: { id?: string; threadId?: string } }>(token, '/drafts', {
        method: 'POST',
        body: { message: { raw: raw(email, msg), ...thread(msg) } },
      });
      if (!data.id || !data.message?.id) throw new UpstreamError('Gmail did not confirm the draft. Check your Drafts folder before trying again.');
      return { draftId: data.id, messageId: data.message.id, threadId: data.message.threadId || undefined };
    },

    async send(msg): Promise<SentMessage> {
      const { token, email } = await accessToken();
      const data = await gmailFetch<{ id?: string; threadId?: string }>(token, '/messages/send', {
        method: 'POST',
        body: { raw: raw(email, msg), ...thread(msg) },
      });
      if (!data.id) throw new UpstreamError('Gmail did not confirm the send. Check your Sent folder before trying again.');
      return { messageId: data.id, threadId: data.threadId || undefined };
    },

    async findReplies(sinceIso, recipients): Promise<FoundReply[]> {
      const wanted = normaliseRecipients(recipients);
      if (wanted.length === 0) return [];
      const { token, scopes } = await accessToken();
      if (!canReadGmail(scopes)) return [];
      const found: FoundReply[] = [];
      for (const group of chunk(wanted, 20)) {
        const q = encodeURIComponent(gmailReplyQuery(sinceIso, group));
        const list = listSchema.parse(await gmailFetch<unknown>(token, `/messages?maxResults=100&q=${q}`, { method: 'GET' }));
        for (const m of (list.messages ?? []).slice(0, 100)) {
          const meta = metaSchema.parse(
            await gmailFetch<unknown>(token, `/messages/${encodeURIComponent(m.id)}?format=metadata&metadataHeaders=From`, { method: 'GET' }),
          );
          const from = extractAddress(meta.payload?.headers?.find((h) => h.name.toLowerCase() === 'from')?.value);
          if (!wanted.includes(from)) continue;
          const ms = Number(meta.internalDate);
          found.push({ from, messageId: meta.id, threadId: meta.threadId, date: new Date(Number.isFinite(ms) && ms > 0 ? ms : Date.now()).toISOString() });
        }
      }
      return found;
    },

    async disconnect() {
      const enc = row.refresh_token_enc ?? row.access_token_enc;
      if (!enc) return;
      try {
        await revokeGoogleToken(decrypt(enc, env.encryptionKey()));
      } catch {
        // Undecryptable token: nothing to revoke.
      }
    },
  };
}
