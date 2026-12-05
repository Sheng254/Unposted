import { describe, expect, it } from 'vitest';
import { personalizeGreeting } from './greeting';

describe('personalizeGreeting', () => {
  it('personalizes generic greetings', () => {
    expect(personalizeGreeting('Hi,\n\nA bigger office…', 'Daniel Ng')).toBe('Hi Daniel,\n\nA bigger office…');
    expect(personalizeGreeting('Hi Wise team,\n\nText', 'Daniel Ng')).toBe('Hi Daniel,\n\nText');
    expect(personalizeGreeting('Hello there,\nText', 'Mei')).toBe('Hi Mei,\nText');
  });
  it('leaves personal greetings and empty names alone', () => {
    expect(personalizeGreeting('Hi Sarah,\n\nText', 'Daniel')).toBe('Hi Sarah,\n\nText');
    expect(personalizeGreeting('Hi,\n\nText', '  ')).toBe('Hi,\n\nText');
  });
});
