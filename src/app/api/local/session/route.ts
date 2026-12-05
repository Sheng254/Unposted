import { NextResponse, type NextRequest } from 'next/server';
import { isLocalMode, LOCAL_EMAIL, safeNext } from '@/lib/local-mode';
import { withAdmin } from '@/server/db/client';
import { createSession, readSessionUser } from '@/server/session';

export const dynamic = 'force-dynamic';

/** Local mode only: signs this browser in to the single local account, creating it the first time. */
export async function GET(req: NextRequest): Promise<NextResponse> {
  if (!isLocalMode(req.headers.get('host'))) return NextResponse.json({ error: 'Not found' }, { status: 404 });
  const next = safeNext(req.nextUrl.searchParams.get('next'));
  const target = new URL(next, req.url);

  if (await readSessionUser()) return NextResponse.redirect(target);

  const user = await withAdmin(async (sql) => {
    const existing = await sql.one<{ id: string }>('select id from auth.users where email = $1', [LOCAL_EMAIL]);
    if (existing) return existing;
    // No password: this account can only be opened through local mode. The trigger creates the profile.
    return sql.one<{ id: string }>(`insert into auth.users (email, password_hash) values ($1, '!local') returning id`, [LOCAL_EMAIL]);
  });
  if (!user) return NextResponse.json({ error: 'Could not create the local account.' }, { status: 500 });
  await createSession(user.id);
  return NextResponse.redirect(target);
}
