/**
 * Local mode: when the app runs on your own machine there is one person using it, so it signs you in to
 * a single local account instead of asking for a password. Safe to import from middleware (no Node APIs).
 *
 * - LOCAL_MODE=1: on, for any host. Only for a machine nobody else can reach.
 * - LOCAL_MODE=0: off.
 * - Unset: on under `next dev`, and only for requests to localhost; off under `next start`.
 */

export const LOCAL_EMAIL = 'you@unposted.localhost';
export const LOCAL_SESSION_PATH = '/api/local/session';

const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

export function hostnameOf(host: string | null | undefined): string {
  if (!host) return '';
  const h = host.trim().toLowerCase();
  if (h.startsWith('[')) return h.slice(0, h.indexOf(']') + 1);
  return h.split(':')[0];
}

export function isLocalMode(host: string | null | undefined, env: { LOCAL_MODE?: string; NODE_ENV?: string } = process.env): boolean {
  const flag = env.LOCAL_MODE?.trim();
  if (flag === '1' || flag === 'true') return true;
  if (flag === '0' || flag === 'false') return false;
  return env.NODE_ENV === 'development' && LOOPBACK.has(hostnameOf(host));
}

/** A same-site path to return to after signing in, or /today. Blocks open redirects. */
export function safeNext(next: string | null | undefined): string {
  if (!next || !next.startsWith('/') || next.startsWith('//') || next.startsWith('/\\')) return '/today';
  return next;
}

export function localSessionUrl(next?: string | null): string {
  const target = safeNext(next);
  return target === '/today' ? LOCAL_SESSION_PATH : `${LOCAL_SESSION_PATH}?next=${encodeURIComponent(target)}`;
}
