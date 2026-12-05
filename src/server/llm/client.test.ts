import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { parseWithSchema } from './client';

describe('parseWithSchema', () => {
  const schema = z.object({ subject: z.string() });
  it('accepts the object itself', () => {
    expect(parseWithSchema(schema, { subject: 'Hi' })).toEqual({ subject: 'Hi' });
  });
  it('unwraps a one-item array around the object', () => {
    expect(parseWithSchema(schema, [{ subject: 'Hi' }])).toEqual({ subject: 'Hi' });
  });
  it('takes the first matching item from a longer array', () => {
    expect(parseWithSchema(schema, [{ nope: 1 }, { subject: 'b' }, { subject: 'c' }])).toEqual({ subject: 'b' });
  });
  it('still rejects anything else', () => {
    expect(() => parseWithSchema(schema, [{ nope: 1 }])).toThrow();
    expect(() => parseWithSchema(schema, { nope: 1 })).toThrow();
  });
});
