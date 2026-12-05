import { describe, expect, it } from 'vitest';
import { countLinks, findCliches, findPlaceholders, findSpamTriggers, isValidEmail, runPreSendChecks } from './index';

const goodBody = Array.from({ length: 90 }, (_, i) => `word${i}`).join(' ');

function item(result: ReturnType<typeof runPreSendChecks>, id: string) {
  const found = result.items.find((i) => i.id === id);
  if (!found) throw new Error(`missing check ${id}`);
  return found;
}

describe('findCliches', () => {
  it('finds stock phrases case-insensitively', () => {
    expect(findCliches('I hope this email finds you well. I am PASSIONATE ABOUT data.')).toEqual(
      expect.arrayContaining(['I hope this email finds you well', 'passionate about']),
    );
  });
  it('matches inflections but respects word boundaries', () => {
    expect(findCliches('We leveraged Kafka')).toEqual(['leverage']);
    expect(findCliches('I worked on aerodynamics and bandwidths')).toEqual([]);
  });

  it('flags generic closing lines', () => {
    expect(findCliches('I would like to discuss how I can contribute.')).toEqual(['how I can contribute']);
    expect(findCliches("I'd love to help Wise scale.")).toEqual(['I would love to']);
    expect(findCliches('I would welcome the opportunity to talk.')).toEqual(['I would welcome the chance']);
    expect(findCliches('Could we talk for 15 minutes next week?')).toEqual([]);
  });
  it('handles curly apostrophes', () => {
    expect(findCliches('In today’s market')).toEqual(["in today's"]);
  });
  it('returns nothing for clean text', () => {
    expect(findCliches('Saw your Series A on Hacker News. I cut p95 latency by 40% at a fintech.')).toEqual([]);
  });
});

describe('findSpamTriggers', () => {
  it('flags phrases, shouting and punctuation runs', () => {
    const issues = findSpamTriggers('URGENT offer', 'Click here now!!! This is AMAZING');
    expect(issues.join(' ')).toMatch(/urgent/);
    expect(issues.join(' ')).toMatch(/click here/);
    expect(issues.join(' ')).toMatch(/all-caps/);
    expect(issues.join(' ')).toMatch(/repeated/);
  });
  it('allows acronyms and funding amounts', () => {
    expect(findSpamTriggers('Your $12M Series A', 'I built REST and JSON APIs on AWS for a SAAS product.')).toEqual([]);
  });
});

describe('placeholders and links', () => {
  it('finds bracket and mustache placeholders', () => {
    expect(findPlaceholders('Hi {{first_name}}, I am [Your Name] from [Company].')).toEqual(['{{first_name}}', '[Your Name]', '[Company]']);
    expect(findPlaceholders('See [1] for details')).toEqual([]);
  });
  it('counts links', () => {
    expect(countLinks('a https://a.com b http://b.io/x c www.c.org')).toBe(3);
  });
});

describe('isValidEmail', () => {
  it('accepts normal addresses and rejects bad ones', () => {
    expect(isValidEmail('jane.doe+jobs@example.co.uk')).toBe(true);
    expect(isValidEmail('jane@example')).toBe(false);
    expect(isValidEmail('jane doe@example.com')).toBe(false);
    expect(isValidEmail('jane@example.com\r\nBcc: x@y.z')).toBe(false);
  });
});

describe('runPreSendChecks', () => {
  it('passes a clean message', () => {
    const r = runPreSendChecks({ subject: 'Your Series A and data infra', body: goodBody, recipientEmail: 'cto@example.com' });
    expect(r.canSend).toBe(true);
    expect(r.items.every((i) => i.level === 'ok')).toBe(true);
  });
  it('blocks a missing or invalid recipient', () => {
    expect(runPreSendChecks({ subject: 'Hello there', body: goodBody, recipientEmail: '' }).canSend).toBe(false);
    const r = runPreSendChecks({ subject: 'Hello there', body: goodBody, recipientEmail: 'nope' });
    expect(item(r, 'recipient').level).toBe('block');
  });
  it('blocks placeholders', () => {
    const r = runPreSendChecks({ subject: 'Hi', body: `${goodBody} Best, [Your Name]`, recipientEmail: 'a@b.co' });
    expect(r.canSend).toBe(false);
    expect(item(r, 'placeholders').detail).toContain('[Your Name]');
  });
  it('warns on subject length, body length, clichés and links without blocking', () => {
    const body = 'I hope this email finds you well. https://a.com https://b.com https://c.com';
    const r = runPreSendChecks({ subject: 'Hi', body, recipientEmail: 'a@b.co' });
    expect(r.canSend).toBe(true);
    expect(item(r, 'subject').level).toBe('warn');
    expect(item(r, 'length').level).toBe('warn');
    expect(item(r, 'cliches').level).toBe('warn');
    expect(item(r, 'links').level).toBe('warn');
  });
  it('warns on overly long bodies and subjects', () => {
    const r = runPreSendChecks({ subject: 'x'.repeat(81), body: Array(200).fill('w').join(' '), recipientEmail: 'a@b.co' });
    expect(item(r, 'subject').level).toBe('warn');
    expect(item(r, 'length').level).toBe('warn');
  });
  it('blocks an empty body', () => {
    expect(runPreSendChecks({ subject: 'Hello', body: '  ', recipientEmail: 'a@b.co' }).canSend).toBe(false);
  });
});
