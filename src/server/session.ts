import 'server-only';
import { createHash, randomBytes } from 'node:crypto';
import { cookies } from 'next/headers';
import { withAdmin } from './db/client';

export const SESSION_COOKIE = 'unposted_session';
const SESSION_DAYS = 30;

const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');

/** Creates a server-side session and sets an httpOnly cookie holding only a random token. */
export async function createSession(userId: string): Promise<void> {
  const token = randomBytes(32).toString('base64url');
  const expires = new Date(Date.now() + SESSION_DAYS * 86400_000);
  await withAdmin((sql) =>
    sql.run('insert into auth.sessions (token_hash, user_id, expires_at) values ($1, $2, $3)', [
      hashToken(token),
      userId,
      expires.toISOString(),
    ]),
  );
  const jar = await cookies();
  jar.set(SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production' && !process.env.NEXT_PUBLIC_APP_URL?.startsWith('http://localhost'),
    path: '/',
    expires,
  });
}

/** Resolves the cookie to a user id, or null when missing, unknown or expired. */
export async function readSessionUser(): Promise<{ userId: string; email: string } | null> {
  const jar = await cookies();
  const token = jar.get(SESSION_COOKIE)?.value;
  if (!token || token.length < 32) return null;
  return withAdmin((sql) =>
    sql.one<{ userId: string; email: string }>(
      `select u.id as "userId", u.email
         from auth.sessions s join auth.users u on u.id = s.user_id
        where s.token_hash = $1 and s.expires_at > now()`,
      [hashToken(token)],
    ),
  );
}

export async function destroySession(): Promise<void> {
  const jar = await cookies();
  const token = jar.get(SESSION_COOKIE)?.value;
  if (token) await withAdmin((sql) => sql.run('delete from auth.sessions where token_hash = $1', [hashToken(token)]));
  jar.delete(SESSION_COOKIE);
}
