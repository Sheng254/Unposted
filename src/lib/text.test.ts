import { describe, expect, it } from 'vitest';
import { plainDashes } from './text';

describe('plainDashes', () => {
  it('turns punctuation dashes into commas', () => {
    expect(plainDashes('Cognition just raised $3B — so it needs engineers.')).toBe('Cognition just raised $3B, so it needs engineers.');
    expect(plainDashes('A new office–in Singapore.')).toBe('A new office, in Singapore.');
  });
  it('keeps number ranges as hyphens', () => {
    expect(plainDashes('2019–2022')).toBe('2019-2022');
  });
  it('normalises non-breaking hyphens', () => {
    expect(plainDashes('multi‑billion')).toBe('multi-billion');
  });
});
