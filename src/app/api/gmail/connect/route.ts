import { NextResponse } from 'next/server';
import { env } from '@/server/env';
import { AuthError, requireUser } from '@/server/auth';
import { GMAIL_COOKIE_PATH, GMAIL_OAUTH_COOKIE, startGmailOAuth } from '@/server/mail/gmail';
import { oauthCookieOptions } from '@/server/mail/oauth';

export const dynamic = 'force-dynamic';

function to(path: string): NextResponse {
  return NextResponse.redirect(`${env.appUrl()}${path}`);
}

export async function GET(): Promise<NextResponse> {
  let userId: string;
  try {
    userId = (await requireUser()).userId;
  } catch (err) {
    if (err instanceof AuthError) return to('/login');
    console.error('[gmail] connect: session check failed', err);
    return to('/settings?mail=error&provider=gmail');
  }

  const google = env.google();
  if (!google) return to('/settings?mail=unconfigured&provider=gmail');

  try {
    const { url, cookieValue } = startGmailOAuth(google, userId);
    const res = NextResponse.redirect(url);
    res.cookies.set(GMAIL_OAUTH_COOKIE, cookieValue, oauthCookieOptions(GMAIL_COOKIE_PATH));
    return res;
  } catch (err) {
    console.error('[gmail] connect failed', err instanceof Error ? err.message : err);
    return to('/settings?mail=error&provider=gmail');
  }
}
