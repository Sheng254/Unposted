import { NextResponse, type NextRequest } from 'next/server';
import { env } from '@/server/env';
import { requireUser } from '@/server/auth';
import {
  MICROSOFT_COOKIE_PATH,
  MICROSOFT_OAUTH_COOKIE,
  exchangeMicrosoftCode,
  fetchMicrosoftEmail,
  hasMicrosoftMailScopes,
} from '@/server/mail/microsoft';
import { oauthCookieOptions, saveOAuthAccount, verifyPkce } from '@/server/mail/oauth';

export const dynamic = 'force-dynamic';

function finish(status: 'connected' | 'error' | 'denied' | 'unconfigured'): NextResponse {
  const res = NextResponse.redirect(`${env.appUrl()}/settings?mail=${status}&provider=microsoft`);
  res.cookies.set(MICROSOFT_OAUTH_COOKIE, '', { ...oauthCookieOptions(MICROSOFT_COOKIE_PATH), maxAge: 0 });
  return res;
}

export async function GET(req: NextRequest): Promise<NextResponse> {
  try {
    const cfg = env.microsoft();
    if (!cfg) return finish('unconfigured');
    const session = await requireUser();

    const params = req.nextUrl.searchParams;
    if (params.get('error')) return finish('denied');
    const code = params.get('code');
    const verifier = verifyPkce(req.cookies.get(MICROSOFT_OAUTH_COOKIE)?.value, params.get('state'), session.userId, 'microsoft');
    if (!code || !verifier) return finish('error');

    const tokens = await exchangeMicrosoftCode(cfg, code, verifier);
    if (!hasMicrosoftMailScopes(tokens.scope)) return finish('denied');
    const email = await fetchMicrosoftEmail(tokens.access_token);
    await saveOAuthAccount(session.userId, 'microsoft', email, tokens);
    return finish('connected');
  } catch (err) {
    console.error('[microsoft] callback failed', err instanceof Error ? err.message : err);
    return finish('error');
  }
}
