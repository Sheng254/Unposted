import { NextResponse, type NextRequest } from 'next/server';
import { isLocalMode, localSessionUrl } from '@/lib/local-mode';

const APP_PREFIXES = ['/today', '/companies', '/outreach', '/profile', '/settings', '/onboarding'];
const SESSION_COOKIE = 'unposted_session';

/**
 * Edge gate: signed-out visitors (no session cookie) are sent to /login before any app route renders.
 * In local mode (see src/lib/local-mode.ts) they are signed in to the local account instead. The cookie is
 * then verified against the database on the server by getSession(); a stale cookie redirects from there.
 */
export function middleware(request: NextRequest) {
  const path = request.nextUrl.pathname;
  const isApp = APP_PREFIXES.some((p) => path === p || path.startsWith(`${p}/`));
  if (isApp && !request.cookies.get(SESSION_COOKIE)?.value) {
    const next = `${path}${request.nextUrl.search}`;
    if (isLocalMode(request.headers.get('host'))) return NextResponse.redirect(new URL(localSessionUrl(next), request.url));
    const login = new URL('/login', request.url);
    login.searchParams.set('next', path);
    return NextResponse.redirect(login);
  }
  return NextResponse.next();
}

export const config = {
  matcher: ['/((?!_next/static|_next/image|favicon.ico|api/|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico)$).*)'],
};
