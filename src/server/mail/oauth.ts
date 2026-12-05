import 'server-only';
import { z } from 'zod';
import { env } from '../env';
import { withAdmin } from '../db/client';
import { UpstreamError } from '../action-result';
import { decrypt, encrypt } from '@/lib/crypto';
import { pkceChallenge, randomToken, safeEqual, signCookieValue, verifyCookieValue } from '@/lib/signed-cookie';
import type { MailAccountRow } from '@/lib/database.types';
import type { MailProviderKind } from './types';

/**
 * Shared OAuth 2.0 plumbing for Google and Microsoft: signed state + PKCE (S256) cookie,
 * token endpoint calls, encrypted token storage and refresh.
 */

export const OAUTH_COOKIE_TTL_SECONDS = 600;
export const OAUTH_TIMEOUT_MS = 15_000;
const EXPIRY_SKEW_MS = 60_000;

export interface PkceStart {
  state: string;
  challenge: string;
  cookieValue: string;
}

/** Fresh state + PKCE verifier, bound to the user in a signed, expiring cookie. */
export function startPkce(userId: string, provider: MailProviderKind): PkceStart {
  const state = randomToken(32);
  const verifier = randomToken(32);
  const cookieValue = signCookieValue({ state, verifier, uid: userId, p: provider }, env.encryptionKey(), OAUTH_COOKIE_TTL_SECONDS);
  return { state, challenge: pkceChallenge(verifier), cookieValue };
}

/** Verifies the cookie signature, expiry, user + provider binding and returned state. Returns the PKCE verifier. */
export function verifyPkce(
  cookieValue: string | undefined,
  returnedState: string | null,
  userId: string,
  provider: MailProviderKind,
  hexKey: string = env.encryptionKey(),
  now: number = Date.now(),
): string | null {
  const data = verifyCookieValue(cookieValue, hexKey, now);
  if (!data || !returnedState) return null;
  const { state, verifier, uid, p } = data;
  if (typeof state !== 'string' || typeof verifier !== 'string' || typeof uid !== 'string') return null;
  // Cookies minted before provider binding existed carry no `p`; they are Gmail-only.
  const boundProvider = typeof p === 'string' ? p : 'gmail';
  if (boundProvider !== provider) return null;
  if (!safeEqual(state, returnedState) || !safeEqual(uid, userId)) return null;
  return verifier;
}

export function oauthCookieOptions(path: string) {
  return {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax' as const,
    path,
    maxAge: OAUTH_COOKIE_TTL_SECONDS,
  };
}

export const tokenSchema = z.object({
  access_token: z.string().min(1),
  expires_in: z.coerce.number().int().positive().optional(),
  refresh_token: z.string().min(1).optional(),
  scope: z.string().optional(),
  token_type: z.string().optional(),
});

export type TokenResponse = z.infer<typeof tokenSchema>;

export class OAuthHttpError extends Error {
  constructor(public status: number, public errorCode: string) {
    super(`oauth ${status}: ${errorCode}`);
    this.name = 'OAuthHttpError';
  }
}

export async function postTokenForm(url: string, body: Record<string, string>): Promise<TokenResponse> {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(body),
    signal: AbortSignal.timeout(OAUTH_TIMEOUT_MS),
    cache: 'no-store',
  });
  if (!res.ok) {
    const err = (await res.json().catch(() => ({}))) as { error?: string };
    throw new OAuthHttpError(res.status, err.error ?? 'unknown_error');
  }
  return tokenSchema.parse(await res.json());
}

/**
 * Stores an OAuth connection, replacing whatever mailbox the user had before.
 * A refresh token is only carried over when the previous row was the same provider and address.
 */
export async function saveOAuthAccount(
  userId: string,
  provider: Exclude<MailProviderKind, 'imap'>,
  email: string,
  tokens: TokenResponse,
): Promise<void> {
  const key = env.encryptionKey();
  const refreshEnc = tokens.refresh_token ? encrypt(tokens.refresh_token, key) : null;
  await withAdmin((sql) =>
    sql.run(
      `insert into mail_accounts
         (user_id, provider, email, access_token_enc, refresh_token_enc, token_expires_at, scopes, connected_at,
          imap_host, imap_port, smtp_host, smtp_port, username, secret_enc, drafts_mailbox)
       values ($1, $2, $3, $4, $5, $6, $7, $8, null, null, null, null, null, null, null)
       on conflict (user_id) do update set
         refresh_token_enc = case
           when mail_accounts.provider = excluded.provider and mail_accounts.email = excluded.email
             then coalesce(excluded.refresh_token_enc, mail_accounts.refresh_token_enc)
           else excluded.refresh_token_enc end,
         provider = excluded.provider,
         email = excluded.email,
         access_token_enc = excluded.access_token_enc,
         token_expires_at = excluded.token_expires_at,
         scopes = excluded.scopes,
         connected_at = excluded.connected_at,
         imap_host = null, imap_port = null, smtp_host = null, smtp_port = null,
         username = null, secret_enc = null, drafts_mailbox = null`,
      [
        userId,
        provider,
        email,
        encrypt(tokens.access_token, key),
        refreshEnc,
        new Date(Date.now() + (tokens.expires_in ?? 3600) * 1000).toISOString(),
        tokens.scope ?? '',
        new Date().toISOString(),
      ],
    ),
  );
}

type TokenRow = Pick<MailAccountRow, 'email' | 'access_token_enc' | 'refresh_token_enc' | 'token_expires_at' | 'scopes'>;

export interface AccessToken {
  token: string;
  email: string;
  scopes: string[];
}

function decryptOr(payload: string, key: string, reconnect: string): string {
  try {
    return decrypt(payload, key);
  } catch {
    // Key rotated or row corrupted: the only fix is a fresh consent.
    throw new UpstreamError(reconnect);
  }
}

/** Returns a valid access token for the stored OAuth row, refreshing (and persisting) it when expired. */
export async function getOAuthAccessToken(
  userId: string,
  row: TokenRow,
  refresh: (refreshToken: string) => Promise<TokenResponse>,
  messages: { reconnect: string; unreachable: string },
): Promise<AccessToken> {
  const key = env.encryptionKey();
  const scopes = row.scopes.split(/\s+/).filter(Boolean);
  const expiresAt = row.token_expires_at ? Date.parse(row.token_expires_at) : 0;
  if (row.access_token_enc && expiresAt - EXPIRY_SKEW_MS > Date.now()) {
    return { token: decryptOr(row.access_token_enc, key, messages.reconnect), email: row.email, scopes };
  }

  if (!row.refresh_token_enc) throw new UpstreamError(messages.reconnect);
  let refreshed: TokenResponse;
  try {
    refreshed = await refresh(decryptOr(row.refresh_token_enc, key, messages.reconnect));
  } catch (err) {
    if (err instanceof OAuthHttpError && (err.errorCode === 'invalid_grant' || err.status === 401)) throw new UpstreamError(messages.reconnect);
    if (err instanceof UpstreamError) throw err;
    throw new UpstreamError(messages.unreachable);
  }

  const expiresIso = new Date(Date.now() + (refreshed.expires_in ?? 3600) * 1000).toISOString();
  // Google only sometimes rotates the refresh token; Microsoft usually does. Keep the stored one otherwise.
  const refreshEnc = refreshed.refresh_token ? encrypt(refreshed.refresh_token, key) : null;
  try {
    await withAdmin((sql) =>
      sql.run(
        `update mail_accounts
            set access_token_enc = $2, token_expires_at = $3, refresh_token_enc = coalesce($4, refresh_token_enc)
          where user_id = $1`,
        [userId, encrypt(refreshed.access_token, key), expiresIso, refreshEnc],
      ),
    );
  } catch (err) {
    console.error('[mail] failed to persist refreshed token', err instanceof Error ? err.message : err);
  }
  return { token: refreshed.access_token, email: row.email, scopes: refreshed.scope ? refreshed.scope.split(/\s+/) : scopes };
}
