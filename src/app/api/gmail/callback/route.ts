import { NextResponse, type NextRequest } from 'next/server';
import { env } from '@/server/env';
import { requireUser } from '@/server/auth';
import {
  GMAIL_COMPOSE_SCOPE,
  GMAIL_COOKIE_PATH,
  GMAIL_OAUTH_COOKIE,
  exchangeGmailCode,
  fetchGoogleEmail,
} from '@/server/mail/gmail';
import { oauthCookieOptions, saveOAuthAccount, verifyPkce } from '@/server/mail/oauth';

export const dynamic = 'force-dynamic';

function finish(status: 'connected' | 'error' | 'denied' | 'unconfigured'): NextResponse {
  const res = NextResponse.redirect(`${env.appUrl()}/settings?mail=${status}&provider=gmail`);
  res.cookies.set(GMAIL_OAUTH_COOKIE, '', { ...oauthCookieOptions(GMAIL_COOKIE_PATH), maxAge: 0 });
  return res;
}

export async function GET(req: NextRequest): Promise<NextResponse> {
  try {
    const google = env.google();
    if (!google) return finish('unconfigured');
    const session = await requireUser();

    const params = req.nextUrl.searchParams;
    if (params.get('error')) return finish('denied');
    const code = params.get('code');
    const verifier = verifyPkce(req.cookies.get(GMAIL_OAUTH_COOKIE)?.value, params.get('state'), session.userId, 'gmail');
    if (!code || !verifier) return finish('error');

    const tokens = await exchangeGmailCode(google, code, verifier);
    if (!(tokens.scope ?? '').split(' ').includes(GMAIL_COMPOSE_SCOPE)) return finish('denied');
    const email = await fetchGoogleEmail(tokens.access_token);
    await saveOAuthAccount(session.userId, 'gmail', email, tokens);
    return finish('connected');
  } catch (err) {
    console.error('[gmail] callback failed', err instanceof Error ? err.message : err);
    return finish('error');
  }
}
