import { describe, expect, it } from 'vitest';
import { pkceChallenge, randomToken, safeEqual, signCookieValue, verifyCookieValue } from './signed-cookie';

const key = '0123456789abcdef'.repeat(4);
const now = 1_700_000_000_000;

describe('signed cookie', () => {
  it('verifies a value it signed', () => {
    const token = signCookieValue({ state: 's1', verifier: 'v1' }, key, 600, now);
    expect(verifyCookieValue(token, key, now + 1000)).toMatchObject({ state: 's1', verifier: 'v1' });
  });
  it('rejects expired values', () => {
    const token = signCookieValue({ state: 's1' }, key, 600, now);
    expect(verifyCookieValue(token, key, now + 601_000)).toBeNull();
  });
  it('rejects a tampered payload', () => {
    const token = signCookieValue({ state: 's1' }, key, 600, now);
    const [, mac] = token.split('.');
    const forged = Buffer.from(JSON.stringify({ state: 'attacker', exp: now + 600_000 })).toString('base64url');
    expect(verifyCookieValue(`${forged}.${mac}`, key, now)).toBeNull();
  });
  it('rejects a tampered signature', () => {
    const token = signCookieValue({ state: 's1' }, key, 600, now);
    const flipped = token.slice(0, -2) + (token.endsWith('AA') ? 'AB' : 'AA');
    expect(verifyCookieValue(flipped, key, now)).toBeNull();
  });
  it('rejects a different key', () => {
    const token = signCookieValue({ state: 's1' }, key, 600, now);
    expect(verifyCookieValue(token, 'f'.repeat(64), now)).toBeNull();
  });
  it('rejects junk', () => {
    expect(verifyCookieValue(undefined, key)).toBeNull();
    expect(verifyCookieValue('', key)).toBeNull();
    expect(verifyCookieValue('abc', key)).toBeNull();
    expect(verifyCookieValue('a.b.c', key)).toBeNull();
  });
  it('safeEqual compares strings', () => {
    expect(safeEqual('abc', 'abc')).toBe(true);
    expect(safeEqual('abc', 'abd')).toBe(false);
    expect(safeEqual('abc', 'abcd')).toBe(false);
  });
  it('randomToken yields 43-char base64url for 32 bytes', () => {
    const t = randomToken();
    expect(t).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(randomToken()).not.toBe(t);
  });
  it('pkceChallenge is the unpadded base64url SHA-256 of the verifier', () => {
    const verifier = randomToken();
    const challenge = pkceChallenge(verifier);
    expect(challenge).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(pkceChallenge(verifier)).toBe(challenge);
    expect(pkceChallenge('abc')).toBe('ungWv48Bz-pBQUDeXa4iI7ADYaOWF3qctBD_YfIAFa0');
  });
});
