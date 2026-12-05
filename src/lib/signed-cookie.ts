import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

/**
 * HMAC-SHA256 signed, expiring cookie values: `<base64url(json)>.<base64url(mac)>`.
 * The payload is readable (not encrypted); never put secrets in it beyond short-lived OAuth state.
 */

function b64url(buf: Buffer): string {
  return buf.toString('base64url');
}

function macFor(encoded: string, hexKey: string): Buffer {
  if (!/^[0-9a-fA-F]{64}$/.test(hexKey)) throw new Error('signing key must be 64 hex characters');
  return createHmac('sha256', Buffer.from(hexKey, 'hex')).update(`unposted.cookie.v1.${encoded}`).digest();
}

/** Constant-time string comparison (length leak only). */
export function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a, 'utf8');
  const bb = Buffer.from(b, 'utf8');
  if (ab.length !== bb.length) return false;
  return timingSafeEqual(ab, bb);
}

export function signCookieValue(data: Record<string, unknown>, hexKey: string, ttlSeconds: number, now = Date.now()): string {
  const encoded = b64url(Buffer.from(JSON.stringify({ ...data, exp: now + ttlSeconds * 1000 }), 'utf8'));
  return `${encoded}.${b64url(macFor(encoded, hexKey))}`;
}

/** Returns the payload when the signature is valid and not expired; otherwise null. */
export function verifyCookieValue(token: string | undefined | null, hexKey: string, now = Date.now()): Record<string, unknown> | null {
  if (!token) return null;
  const parts = token.split('.');
  if (parts.length !== 2 || !parts[0] || !parts[1]) return null;
  const [encoded, mac] = parts;
  const expected = macFor(encoded, hexKey);
  const given = Buffer.from(mac, 'base64url');
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  try {
    const data: unknown = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'));
    if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
    const record = data as Record<string, unknown>;
    if (typeof record.exp !== 'number' || record.exp < now) return null;
    return record;
  } catch {
    return null;
  }
}

/** Random URL-safe token (default 32 bytes). */
export function randomToken(bytes = 32): string {
  return b64url(randomBytes(bytes));
}

/** PKCE S256 challenge for a verifier (RFC 7636). */
export function pkceChallenge(verifier: string): string {
  return b64url(createHash('sha256').update(verifier).digest());
}
