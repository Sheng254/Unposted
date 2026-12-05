import { describe, expect, it } from 'vitest';
import { decrypt, encrypt } from './crypto';

const key = 'a'.repeat(64);
const otherKey = 'b'.repeat(64);

describe('crypto', () => {
  it('round-trips text', () => {
    const token = 'ya29.some-access-token-üñí';
    expect(decrypt(encrypt(token, key), key)).toBe(token);
  });
  it('uses a fresh IV each time', () => {
    expect(encrypt('same', key)).not.toBe(encrypt('same', key));
  });
  it('detects tampered ciphertext', () => {
    const [iv, tag, data] = encrypt('secret value', key).split(':');
    const flipped = (parseInt(data[0], 16) ^ 1).toString(16) + data.slice(1);
    expect(() => decrypt(`${iv}:${tag}:${flipped}`, key)).toThrow();
  });
  it('detects a tampered auth tag', () => {
    const [iv, tag, data] = encrypt('secret value', key).split(':');
    const badTag = (parseInt(tag[0], 16) ^ 1).toString(16) + tag.slice(1);
    expect(() => decrypt(`${iv}:${badTag}:${data}`, key)).toThrow();
  });
  it('fails with the wrong key', () => {
    expect(() => decrypt(encrypt('secret', key), otherKey)).toThrow();
  });
  it('rejects malformed keys and payloads', () => {
    expect(() => encrypt('x', 'short')).toThrow();
    expect(() => decrypt('nope', key)).toThrow();
  });
});
