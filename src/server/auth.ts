import 'server-only';
import { cache } from 'react';
import { redirect } from 'next/navigation';
import type { ProfileRow } from '@/lib/database.types';
import { userSql, type Sql } from './db/client';
import { readSessionUser } from './session';
import { localModeNow } from './local';
import { LOCAL_SESSION_PATH } from '@/lib/local-mode';

export class AuthError extends Error {
  constructor(message = 'You need to sign in to do that.') {
    super(message);
    this.name = 'AuthError';
  }
}

export interface Session {
  userId: string;
  email: string | null;
  profile: ProfileRow;
  /** RLS-scoped SQL handle: every query runs as this user. */
  db: Sql;
}

/** Returns the session or null. Cached per request. */
export const getSession = cache(async (): Promise<Session | null> => {
  const user = await readSessionUser();
  if (!user) return null;
  const db = userSql(user.userId);
  const profile = await db.one<ProfileRow>('select * from profiles where id = $1', [user.userId]);
  if (!profile) return null;
  return { userId: user.userId, email: user.email, profile, db };
});

/** For server actions and route handlers: throws when signed out. */
export async function requireUser(): Promise<Session> {
  const session = await getSession();
  if (!session) throw new AuthError();
  return session;
}

/** For pages: redirects instead of throwing. */
export async function requirePageSession(opts: { onboarded?: boolean } = { onboarded: true }): Promise<Session> {
  const session = await getSession();
  if (!session) redirect((await localModeNow()) ? LOCAL_SESSION_PATH : '/login');
  if (opts.onboarded && !session.profile.onboarded_at) redirect('/onboarding');
  return session;
}
