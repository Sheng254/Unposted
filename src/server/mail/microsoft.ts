import 'server-only';
import { z } from 'zod';
import { ConfigError, env } from '../env';
import { UpstreamError } from '../action-result';
import { sanitizeHeaderValue } from '@/lib/mime';
import type { MailAccountRow } from '@/lib/database.types';
import { OAUTH_TIMEOUT_MS, OAuthHttpError, getOAuthAccessToken, postTokenForm, startPkce, type TokenResponse } from './oauth';
import type { FoundReply, MailProvider, OutgoingMessage, SavedDraft, SentMessage } from './types';
import { extractAddress, normaliseRecipients } from './util';

/**
 * Microsoft (Outlook.com, Microsoft 365) via Microsoft Graph.
 * OAuth 2.0 authorization code + PKCE on the `common` endpoint, so both personal and work accounts work.
 */

export const MICROSOFT_SCOPES = ['offline_access', 'User.Read', 'Mail.ReadWrite', 'Mail.Send'];
export const MICROSOFT_OAUTH_COOKIE = 'unposted_ms_oauth';
export const MICROSOFT_COOKIE_PATH = '/api/mail/microsoft';

const AUTHORITY = 'https://login.microsoftonline.com/common/oauth2/v2.0';
const AUTH_URL = `${AUTHORITY}/authorize`;
const TOKEN_URL = `${AUTHORITY}/token`;
const GRAPH = 'https://graph.microsoft.com/v1.0';
const TIMEOUT_MS = 15_000;
const MAX_REPLY_PAGES = 5;
const RECONNECT = 'Outlook access expired. Reconnect Microsoft in Settings.';

export type MicrosoftConfig = NonNullable<ReturnType<typeof env.microsoft>>;

export function microsoftNotConfiguredError(): ConfigError {
  return new ConfigError(
    'Microsoft mail',
    'MICROSOFT_CLIENT_ID / MICROSOFT_CLIENT_SECRET',
    'Outlook isn’t set up on this server anymore. Connect another mailbox in Settings, or copy the message instead.',
  );
}

export function microsoftAuthUrl(cfg: Pick<MicrosoftConfig, 'clientId' | 'redirectUri'>, state: string, challenge: string): string {
  const params = new URLSearchParams({
    client_id: cfg.clientId,
    response_type: 'code',
    redirect_uri: cfg.redirectUri,
    response_mode: 'query',
    scope: MICROSOFT_SCOPES.join(' '),
    state,
    code_challenge: challenge,
    code_challenge_method: 'S256',
    prompt: 'select_account',
  });
  return `${AUTH_URL}?${params.toString()}`;
}

export function startMicrosoftOAuth(cfg: MicrosoftConfig, userId: string): { url: string; cookieValue: string } {
  const { state, challenge, cookieValue } = startPkce(userId, 'microsoft');
  return { url: microsoftAuthUrl(cfg, state, challenge), cookieValue };
}

export function exchangeMicrosoftCode(cfg: MicrosoftConfig, code: string, verifier: string): Promise<TokenResponse> {
  return postTokenForm(TOKEN_URL, {
    client_id: cfg.clientId,
    client_secret: cfg.clientSecret,
    grant_type: 'authorization_code',
    code,
    code_verifier: verifier,
    redirect_uri: cfg.redirectUri,
    scope: MICROSOFT_SCOPES.join(' '),
  });
}

function refreshMicrosoftToken(cfg: MicrosoftConfig, refreshToken: string): Promise<TokenResponse> {
  return postTokenForm(TOKEN_URL, {
    client_id: cfg.clientId,
    client_secret: cfg.clientSecret,
    grant_type: 'refresh_token',
    refresh_token: refreshToken,
    scope: MICROSOFT_SCOPES.join(' '),
  });
}

/** True when the granted scopes allow drafts + send (Graph returns scopes without the resource prefix or with it). */
export function hasMicrosoftMailScopes(scope: string | undefined): boolean {
  const granted = new Set((scope ?? '').split(/\s+/).map((s) => s.replace(/^https:\/\/graph\.microsoft\.com\//i, '').toLowerCase()));
  return granted.has('mail.readwrite') && granted.has('mail.send');
}

export async function fetchMicrosoftEmail(accessToken: string): Promise<string> {
  const res = await fetch(`${GRAPH}/me?$select=mail,userPrincipalName`, {
    headers: { Authorization: `Bearer ${accessToken}` },
    signal: AbortSignal.timeout(OAUTH_TIMEOUT_MS),
    cache: 'no-store',
  });
  if (!res.ok) throw new OAuthHttpError(res.status, 'me_failed');
  const data = z.object({ mail: z.string().nullish(), userPrincipalName: z.string().nullish() }).parse(await res.json());
  const email = [data.mail, data.userPrincipalName].find((v): v is string => !!v && z.string().email().safeParse(v).success);
  if (!email) throw new OAuthHttpError(400, 'no_mailbox_address');
  return email.toLowerCase();
}

export interface GraphMessage {
  subject: string;
  body: { contentType: 'Text'; content: string };
  toRecipients: { emailAddress: { address: string; name?: string } }[];
}

/** Graph message resource for a plain-text note. Header-bound values have CR/LF stripped. */
export function graphMessagePayload(msg: Pick<OutgoingMessage, 'to' | 'toName' | 'subject' | 'text'>): GraphMessage {
  const name = sanitizeHeaderValue(msg.toName ?? '');
  return {
    subject: sanitizeHeaderValue(msg.subject),
    body: { contentType: 'Text', content: msg.text.replace(/\r\n?/g, '\n') },
    toRecipients: [{ emailAddress: { address: sanitizeHeaderValue(msg.to), ...(name ? { name } : {}) } }],
  };
}

/** First page URL for inbox messages received since a moment. */
export function graphRepliesUrl(sinceIso: string): string {
  const since = new Date(sinceIso).toISOString();
  const params = new URLSearchParams({
    $filter: `receivedDateTime ge ${since}`,
    $select: 'from,internetMessageId,conversationId,receivedDateTime',
    $orderby: 'receivedDateTime desc',
    $top: '100',
  });
  return `${GRAPH}/me/mailFolders/inbox/messages?${params.toString()}`;
}

/** OData string literal: single quotes doubled. */
function odataString(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

async function graphErrorMessage(res: Response): Promise<string> {
  const body = (await res.json().catch(() => ({}))) as { error?: { message?: string } };
  switch (true) {
    case res.status === 401:
      return RECONNECT;
    case res.status === 403:
      return 'Outlook refused the request. Reconnect Microsoft in Settings and allow Unposted to create drafts and send mail.';
    case res.status === 429:
      return 'Outlook is limiting requests right now. Wait a few minutes and try again.';
    case res.status >= 500:
      return 'Outlook is having trouble right now. Try again in a few minutes.';
    default:
      return body.error?.message ? `Outlook rejected the message: ${body.error.message}` : 'Outlook rejected the message. Check the recipient and try again.';
  }
}

async function graph<T>(token: string, url: string, init: { method: 'GET' | 'POST' | 'PATCH'; body?: unknown }): Promise<T | null> {
  if (!url.startsWith(`${GRAPH}/`)) throw new UpstreamError('Outlook returned an unexpected link. Try again.');
  let res: Response;
  try {
    res = await fetch(url, {
      method: init.method,
      headers: { Authorization: `Bearer ${token}`, ...(init.body === undefined ? {} : { 'Content-Type': 'application/json' }) },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
      signal: AbortSignal.timeout(TIMEOUT_MS),
      cache: 'no-store',
    });
  } catch {
    throw new UpstreamError('Could not reach Outlook. Check your connection and try again.');
  }
  if (!res.ok) throw new UpstreamError(await graphErrorMessage(res));
  if (res.status === 202 || res.status === 204) return null;
  return (await res.json()) as T;
}

const draftSchema = z.object({ id: z.string(), internetMessageId: z.string().nullish(), conversationId: z.string().nullish() });
const listSchema = z.object({
  value: z.array(
    z.object({
      internetMessageId: z.string().nullish(),
      conversationId: z.string().nullish(),
      receivedDateTime: z.string(),
      from: z.object({ emailAddress: z.object({ address: z.string().nullish() }).nullish() }).nullish(),
    }),
  ),
  '@odata.nextLink': z.string().optional(),
});

type MicrosoftRow = Pick<MailAccountRow, 'email' | 'access_token_enc' | 'refresh_token_enc' | 'token_expires_at' | 'scopes'>;

export function createMicrosoftProvider(userId: string, row: MicrosoftRow): MailProvider {
  const cfg = env.microsoft();
  if (!cfg) throw microsoftNotConfiguredError();
  const accessToken = () =>
    getOAuthAccessToken(userId, row, (rt) => refreshMicrosoftToken(cfg, rt), {
      reconnect: RECONNECT,
      unreachable: 'Could not reach Microsoft to refresh Outlook access. Try again shortly.',
    });

  /** Creates a draft; for follow-ups, as a reply to the original so Outlook threads it. */
  async function createDraft(token: string, msg: OutgoingMessage): Promise<z.infer<typeof draftSchema>> {
    const payload = graphMessagePayload(msg);
    const parentId = msg.replyTo?.messageId;
    if (parentId) {
      try {
        const found = await graph<{ value: { id: string }[] }>(
          token,
          `${GRAPH}/me/messages?$filter=${encodeURIComponent(`internetMessageId eq ${odataString(parentId)}`)}&$select=id&$top=1`,
          { method: 'GET' },
        );
        const original = found?.value[0]?.id;
        if (original) {
          const reply = draftSchema.parse(await graph<unknown>(token, `${GRAPH}/me/messages/${encodeURIComponent(original)}/createReply`, { method: 'POST', body: {} }));
          const updated = await graph<unknown>(token, `${GRAPH}/me/messages/${encodeURIComponent(reply.id)}`, { method: 'PATCH', body: payload });
          return draftSchema.parse(updated ?? reply);
        }
      } catch (err) {
        // Fall back to a fresh message; threading is a nicety, not a requirement.
        console.error('[microsoft] reply draft failed; creating a new message', err instanceof Error ? err.message : err);
      }
    }
    return draftSchema.parse(await graph<unknown>(token, `${GRAPH}/me/messages`, { method: 'POST', body: payload }));
  }

  return {
    kind: 'microsoft',
    email: row.email,
    canReadReplies: hasMicrosoftMailScopes(row.scopes),

    async saveDraft(msg): Promise<SavedDraft> {
      const { token } = await accessToken();
      const draft = await createDraft(token, msg);
      return { draftId: draft.id, messageId: draft.internetMessageId ?? undefined, threadId: draft.conversationId ?? undefined };
    },

    async send(msg): Promise<SentMessage> {
      const { token } = await accessToken();
      // Draft first, then send it: Graph returns ids for the draft, while /sendMail returns nothing.
      const draft = await createDraft(token, msg);
      await graph<null>(token, `${GRAPH}/me/messages/${encodeURIComponent(draft.id)}/send`, { method: 'POST' });
      return { messageId: draft.internetMessageId ?? draft.id, threadId: draft.conversationId ?? undefined };
    },

    async findReplies(sinceIso, recipients): Promise<FoundReply[]> {
      const wanted = new Set(normaliseRecipients(recipients));
      if (wanted.size === 0) return [];
      const { token } = await accessToken();
      const found: FoundReply[] = [];
      let url: string | undefined = graphRepliesUrl(sinceIso);
      for (let page = 0; url && page < MAX_REPLY_PAGES; page++) {
        const data = listSchema.parse(await graph<unknown>(token, url, { method: 'GET' }));
        for (const m of data.value) {
          const from = extractAddress(m.from?.emailAddress?.address);
          if (!wanted.has(from) || !m.internetMessageId) continue;
          found.push({ from, messageId: m.internetMessageId, threadId: m.conversationId ?? undefined, date: new Date(m.receivedDateTime).toISOString() });
        }
        url = data['@odata.nextLink'];
      }
      return found;
    },

    async disconnect() {
      // Graph has no per-app token revoke for delegated access; the stored tokens are deleted by the caller.
    },
  };
}
