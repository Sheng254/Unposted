import { describe, expect, it } from 'vitest';
import { countWords } from '@/lib/checks';
import {
  FOLLOW_UP_SYSTEM,
  GUILT_PHRASES,
  WORDS_MAX,
  WORDS_MIN,
  buildFollowUpPrompt,
  finalizeFollowUp,
  findGuiltPhrases,
  followUpProblems,
  type FollowUpInput,
} from './follow-up';

const input: FollowUpInput = {
  userId: null,
  profile: { full_name: 'Alex Rivera' },
  company: { name: 'Lumen' },
  signal: { kind: 'funding', title: 'Lumen raises $12M Series A', summary: 'The round will fund a new payments team.' },
  original: {
    subject: 'Congrats on the Series A',
    body: 'Hi Sam,\n\nCongrats on the $12M Series A. I cut p95 latency by 45% at Acme Payments and would love to help the new payments team.\n\nWould you be open to a 15-minute call?\n\nBest,\nAlex Rivera',
    recipient_name: 'Sam',
    sent_at: '2026-11-27T10:00:00Z',
  },
  sequence: 1,
  now: new Date('2026-12-04T10:00:00Z'),
};

const clean =
  'Hi Sam,\n\nA quick note after my message about the Series A. As the new payments team takes shape, I could help keep latency low while it grows, the way I did at Acme Payments.\n\nIf a 15-minute call would be useful, I am happy to find a time; if not, no worries at all.\n\nBest,\nAlex Rivera';

describe('follow-up guards', () => {
  it('finds guilt and pressure phrases, including curly apostrophes', () => {
    expect(findGuiltPhrases('Just following up on my last note.')).toEqual(['just following up']);
    expect(findGuiltPhrases('I haven’t heard back, so I’m circling back.')).toEqual(expect.arrayContaining(["haven't heard back", 'circling back']));
    expect(findGuiltPhrases(clean)).toEqual([]);
  });

  it('accepts a clean, grounded follow-up', () => {
    const words = countWords(clean);
    expect(words).toBeGreaterThanOrEqual(WORDS_MIN);
    expect(words).toBeLessThanOrEqual(WORDS_MAX);
    expect(followUpProblems(clean, input)).toEqual([]);
  });

  it('flags guilt-tripping', () => {
    const body = clean.replace('A quick note after my message', 'Just checking in since I never heard back after my message');
    expect(followUpProblems(body, input).join(' ')).toMatch(/pressure or guilt.*just checking in.*never heard back/);
  });

  it('flags numbers that are not in the first note or the signal', () => {
    const body = clean.replace('keep latency low', 'cut costs by 37%');
    expect(followUpProblems(body, input).join(' ')).toMatch(/not in the first note or signal.*37/);
    // Numbers from the first note are fine.
    expect(followUpProblems(clean.replace('keep latency low', 'cut latency by 45%'), input)).toEqual([]);
  });

  it('flags placeholders and length', () => {
    expect(followUpProblems(clean.replace('Sam', '[Name]'), input).join(' ')).toMatch(/placeholders/);
    expect(followUpProblems('Hi Sam,\n\nAny thoughts?\n\nBest,\nAlex Rivera', input).join(' ')).toMatch(/make it 40-80 words/);
  });

  it('adds the sign-off only when the name is missing and tidies dashes', () => {
    expect(finalizeFollowUp({ body: 'Hi Sam — quick note.' }, input)).toBe('Hi Sam - quick note.\n\nBest,\nAlex Rivera');
    expect(finalizeFollowUp({ body: clean }, input)).toBe(clean);
    expect(finalizeFollowUp({ body: 'Subject: Re: hi\n\nHi Sam' }, input)).toBe('Hi Sam\n\nBest,\nAlex Rivera');
  });

  it('builds a prompt grounded in the first note, with no doubled blank lines', () => {
    const prompt = buildFollowUpPrompt(input);
    expect(prompt).toContain('FIRST NOTE\nTo: Sam\nSubject: Congrats on the Series A');
    expect(prompt).toContain('[funding] Lumen raises $12M Series A');
    expect(prompt).toContain('This is follow-up number 1, about 7 days after the first note.');
    expect(prompt).not.toMatch(/\n\n\n/);
    expect(buildFollowUpPrompt({ ...input, sequence: 2 })).toMatch(/even shorter and offer to close the loop/);
    expect(buildFollowUpPrompt({ ...input, signal: null })).toContain('SIGNAL\n(none)');
  });

  it('tells the model to avoid every guilt phrase', () => {
    for (const phrase of GUILT_PHRASES) expect(FOLLOW_UP_SYSTEM).toContain(phrase);
  });
});
