import { describe, expect, it } from 'vitest';
import { hostnameOf, isLocalMode, localSessionUrl, safeNext } from './local-mode';

describe('isLocalMode', () => {
  it('is on under next dev for localhost only', () => {
    const env = { NODE_ENV: 'development' };
    expect(isLocalMode('localhost:3000', env)).toBe(true);
    expect(isLocalMode('127.0.0.1:3000', env)).toBe(true);
    expect(isLocalMode('[::1]:3000', env)).toBe(true);
    expect(isLocalMode('unposted.example.com', env)).toBe(false);
    expect(isLocalMode('192.168.1.20:3000', env)).toBe(false);
    expect(isLocalMode(null, env)).toBe(false);
  });

  it('is off under next start unless switched on', () => {
    expect(isLocalMode('localhost:3000', { NODE_ENV: 'production' })).toBe(false);
    expect(isLocalMode('box.example.com', { NODE_ENV: 'production', LOCAL_MODE: '1' })).toBe(true);
  });

  it('LOCAL_MODE=0 always asks for a password', () => {
    expect(isLocalMode('localhost:3000', { NODE_ENV: 'development', LOCAL_MODE: '0' })).toBe(false);
  });
});

describe('hostnameOf', () => {
  it('drops the port', () => {
    expect(hostnameOf('LocalHost:3000')).toBe('localhost');
    expect(hostnameOf('[::1]:3000')).toBe('[::1]');
  });
});

describe('safeNext', () => {
  it('keeps same-site paths and refuses everything else', () => {
    expect(safeNext('/companies?kind=funding')).toBe('/companies?kind=funding');
    expect(safeNext('//evil.example.com')).toBe('/today');
    expect(safeNext('/\\evil.example.com')).toBe('/today');
    expect(safeNext('https://evil.example.com')).toBe('/today');
    expect(safeNext(null)).toBe('/today');
  });

  it('builds the session url', () => {
    expect(localSessionUrl()).toBe('/api/local/session');
    expect(localSessionUrl('/profile')).toBe('/api/local/session?next=%2Fprofile');
  });
});
