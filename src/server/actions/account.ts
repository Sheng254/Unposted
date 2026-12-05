'use server';

import { redirect } from 'next/navigation';
import { z } from 'zod';
import { requireUser } from '../auth';
import { LimitError, runAction, UpstreamError, type ActionResult } from '../action-result';
import { withAdmin } from '../db/client';
import { createSession, destroySession } from '../session';
import { disconnectMailboxFor } from '../mail';
import { hashPassword, verifyPassword } from '@/lib/password';
import { LOCAL_EMAIL } from '@/lib/local-mode';

// ---------------------------------------------------------------------------
// Data export / deletion
// ---------------------------------------------------------------------------

/** Everything we store about you, as JSON. Mail tokens, app passwords and password hashes are never included. */
export async function exportMyData(): Promise<ActionResult<string>> {
  return runAction(async () => {
    const { db } = await requireUser();
    const [profile, matches, outreach, llmCalls] = await Promise.all([
      db.one(`select id, email, full_name, headline, location, years_experience, summary, skills, experience, links,
                     resume_text, target_roles, target_industries, target_locations, remote_ok, excluded_companies,
                     daily_send_limit, onboarded_at, created_at, updated_at
                from profiles`),
      db.many(`select m.*, c.name as company_name, c.website as company_website
                 from matches m join companies c on c.id = m.company_id order by m.score desc`),
      db.many(`select o.*, c.name as company_name, c.website as company_website
                 from outreach o join companies c on c.id = o.company_id order by o.created_at desc`),
      db.many(`select purpose, provider, model, input_tokens, output_tokens, latency_ms, ok, created_at
                 from llm_calls order by created_at desc`),
    ]);
    return JSON.stringify(
      { exported_at: new Date().toISOString(), profile, matches, outreach, llm_calls: llmCalls },
      null,
      2,
    );
  });
}

const deleteSchema = z.string().trim().min(1, 'Type your email address to confirm.');

export async function deleteMyAccount(confirmEmail: string): Promise<ActionResult | void> {
  const result = await runAction(async () => {
    const typed = deleteSchema.parse(confirmEmail).toLowerCase();
    const session = await requireUser();
    if (!session.email || typed !== session.email.toLowerCase()) {
      throw new z.ZodError([{ code: 'custom', path: [], message: 'That email does not match your account. Type it exactly to confirm.' }]);
    }
    try {
      await disconnectMailboxFor(session.userId);
    } catch (err) {
      // Stored credentials are deleted by cascade anyway; remote revocation is best effort.
      console.error('[account] mailbox disconnect during deletion failed', err instanceof Error ? err.message : err);
    }
    await withAdmin((sql) => sql.run('delete from auth.users where id = $1', [session.userId]));
    await destroySession();
    return undefined;
  });
  if (!result.ok) return result;
  redirect('/');
}

// ---------------------------------------------------------------------------
// Auth
// ---------------------------------------------------------------------------

export async function signOut(): Promise<void> {
  try {
    await destroySession();
  } catch (err) {
    console.error('[auth] sign out failed', err instanceof Error ? err.message : err);
  }
  redirect('/');
}

const credentialsSchema = z.object({
  email: z.string().trim().toLowerCase().email('Enter a valid email address.'),
  password: z.string().min(8, 'Use at least 8 characters for your password.').max(200, 'That password is too long.'),
});

function readCredentials(formData: FormData) {
  return credentialsSchema.parse({ email: formData.get('email') ?? '', password: formData.get('password') ?? '' });
}

const MAX_FAILED_ATTEMPTS = 8;
const ATTEMPT_WINDOW = '15 minutes';

export async function signInWithPassword(formData: FormData): Promise<ActionResult<unknown> | void> {
  const result = await runAction(async () => {
    const { email, password } = readCredentials(formData);
    const user = await withAdmin(async (sql) => {
      const recent = await sql.one<{ n: number }>(
        `select count(*)::int as n from auth.login_attempts
          where email = $1 and not ok and created_at > now() - $2::interval`,
        [email, ATTEMPT_WINDOW],
      );
      if ((recent?.n ?? 0) >= MAX_FAILED_ATTEMPTS) {
        throw new LimitError('Too many failed attempts. Wait 15 minutes and try again.');
      }
      return sql.one<{ id: string; password_hash: string }>(
        `select u.id, u.password_hash from auth.users u where u.email = $1`,
        [email],
      );
    });
    // Verify against a decoy hash when the user is unknown so timing doesn't reveal which emails exist.
    const ok = await verifyPassword(password, user?.password_hash ?? DECOY_HASH);
    await withAdmin((sql) => sql.run('insert into auth.login_attempts (email, ok) values ($1, $2)', [email, ok && !!user]));
    if (!user || !ok) throw new UpstreamError('That email and password don’t match. Check them and try again.');
    await createSession(user.id);
    return undefined;
  });
  if (!result.ok) return result;
  redirect('/today');
}

const DECOY_HASH = 'scrypt$16384$8$1$AAAAAAAAAAAAAAAAAAAAAA$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';

export async function signUpWithPassword(formData: FormData): Promise<ActionResult<unknown> | void> {
  const result = await runAction(async () => {
    const { email, password } = readCredentials(formData);
    if (email === LOCAL_EMAIL) throw new UpstreamError('That address is reserved. Use your own email address.');
    const passwordHash = await hashPassword(password);
    const created = await withAdmin(async (sql) => {
      const exists = await sql.one('select 1 from auth.users where email = $1', [email]);
      if (exists) return null;
      // The on_auth_user_created trigger creates the matching profile row.
      return sql.one<{ id: string }>('insert into auth.users (email, password_hash) values ($1, $2) returning id', [email, passwordHash]);
    });
    if (!created) throw new UpstreamError('An account with that email already exists. Sign in instead.');
    await createSession(created.id);
    return undefined;
  });
  if (!result.ok) return result;
  redirect('/onboarding');
}
