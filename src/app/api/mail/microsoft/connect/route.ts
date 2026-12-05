import { NextResponse } from 'next/server';
import { env } from '@/server/env';
import { AuthError, requireUser } from '@/server/auth';
import { MICROSOFT_COOKIE_PATH, MICROSOFT_OAUTH_COOKIE, startMicrosoftOAuth } from '@/server/mail/microsoft';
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
    console.error('[microsoft] connect: session check failed', err);
    return to('/settings?mail=error&provider=microsoft');
  }

  const cfg = env.microsoft();
  if (!cfg) return to('/settings?mail=unconfigured&provider=microsoft');

  try {
    const { url, cookieValue } = startMicrosoftOAuth(cfg, userId);
    const res = NextResponse.redirect(url);
    res.cookies.set(MICROSOFT_OAUTH_COOKIE, cookieValue, oauthCookieOptions(MICROSOFT_COOKIE_PATH));
    return res;
  } catch (err) {
    console.error('[microsoft] connect failed', err instanceof Error ? err.message : err);
    return to('/settings?mail=error&provider=microsoft');
  }
}
