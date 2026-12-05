import { describe, expect, it } from 'vitest';
import { buildPitchPrompt, finalizePitch, pitchProblems, spaceParagraphs, stripUnsupportedLinks, unsupportedNumbers, weakOpening, type PitchInput } from './pitch';

const input: PitchInput = {
  userId: null,
  profile: {
    full_name: 'Alex Rivera',
    headline: 'Backend engineer',
    location: 'Austin, TX',
    years_experience: 7,
    summary: '',
    skills: ['Go', 'PostgreSQL'],
    experience: [{ title: 'Senior Engineer', company: 'Acme Payments', start: '2020', end: 'Present', highlights: ['Cut p95 latency by 45%'] }],
    links: {},
    resume_text: '',
    target_roles: ['Senior Backend Engineer'],
  },
  company: { name: 'Lumen', website: 'https://lumen.example', domain: null, industry: 'Fintech', description: '', location: '' },
  signals: [
    { kind: 'funding', title: 'Lumen raises $12M Series A led by CEO Jane Doe', summary: '', amount_usd: 12_000_000, published_at: '2026-11-30T10:00:00Z', source: 'hackernews' },
  ],
  match: null,
};

describe('pitch guards', () => {
  it('builds a prompt containing the signal and the numbered proof point', () => {
    const p = buildPitchPrompt(input);
    expect(p).toContain('Lumen raises $12M Series A');
    expect(p).toContain('Cut p95 latency by 45%');
    expect(p).toContain('Full name: Alex Rivera');
  });

  it('marks the newest signal as the lead and the rest as background', () => {
    const older = { ...input.signals[0], kind: 'hiring' as const, title: 'Lumen is hiring a Head of Security', published_at: '2026-11-01T10:00:00Z' };
    const p = buildPitchPrompt({ ...input, signals: [older, input.signals[0]] });
    const lead = p.indexOf('LEAD SIGNAL');
    expect(lead).toBeGreaterThan(-1);
    expect(p.indexOf('Lumen raises $12M Series A')).toBeGreaterThan(lead);
    expect(p.indexOf('background only')).toBeLessThan(p.indexOf('Head of Security'));
    expect(p.indexOf('Lumen raises $12M Series A')).toBeLessThan(p.indexOf('background only'));
  });

  it('keeps a recipient only when named in a signal', () => {
    const base = { subject: 'Your Series A', body: 'Hi Jane,\n\nText.', recipient_role: 'CEO', suggested_role: 'CTO', angle: '' };
    expect(finalizePitch({ ...base, recipient_name: 'Jane Doe' }, input).recipientName).toBe('Jane Doe');
    const guessed = finalizePitch({ ...base, recipient_name: 'Sam Smith' }, input);
    expect(guessed.recipientName).toBe('');
    expect(guessed.recipientRole).toBe('');
    expect(guessed.suggestedRole).toBe('CTO');
  });

  it('appends the sign-off when the name is missing', () => {
    const p = finalizePitch({ subject: 's', body: 'Hi team,\n\nHello.', recipient_name: '', recipient_role: '', suggested_role: '', angle: '' }, input);
    expect(p.body.endsWith('Best,\nAlex Rivera')).toBe(true);
  });

  it('flags numbers not present in the facts', () => {
    expect(unsupportedNumbers('Cut latency by 45% and saved $3M; 15-minute call', 'latency by 45%')).toEqual(['3']);
  });

  it('reports clichés and placeholders as problems', () => {
    const p = finalizePitch(
      { subject: 'Hi', body: 'I hope this email finds you well. [Your Name]', recipient_name: '', recipient_role: '', suggested_role: '', angle: '' },
      input,
    );
    const problems = pitchProblems(p, input).join(' ');
    expect(problems).toMatch(/stock phrases/);
    expect(problems).toMatch(/placeholders/);
  });

  it('reports a claim that the candidate worked at the company', () => {
    const body = 'Hi,\n\nA Series A usually means the backend has to grow up fast. I cut p95 latency by 45% at Lumen last year.\n\nBest,\nAlex Rivera';
    const p = finalizePitch({ subject: 's', body, recipient_name: '', recipient_role: '', suggested_role: '', angle: '' }, input);
    expect(pitchProblems(p, input).join(' ')).toMatch(/never worked at Lumen/);
    const honest = finalizePitch(
      { subject: 's', body: body.replace('at Lumen last year', 'at Acme Payments'), recipient_name: '', recipient_role: '', suggested_role: '', angle: '' },
      input,
    );
    expect(pitchProblems(honest, input).join(' ')).not.toMatch(/never worked/);
  });
});

describe('stripUnsupportedLinks', () => {
  const profile = (links: Record<string, string>, resume = '') =>
    ({ links, resume_text: resume }) as unknown as Parameters<typeof stripUnsupportedLinks>[1];

  it('drops a link the candidate never gave (and its now-empty line)', () => {
    const body = 'Thanks,\nJordan Tan\nhttps://linkedin.com/in/jordantan';
    expect(stripUnsupportedLinks(body, profile({}))).toBe('Thanks,\nJordan Tan');
  });

  it('keeps links from the profile or the resume', () => {
    const body = 'Best,\nJordan\nhttps://www.linkedin.com/in/jordan-real/\ngithub.com/jordan-code';
    const out = stripUnsupportedLinks(body, profile({ linkedin: 'https://linkedin.com/in/jordan-real' }, 'Code: github.com/jordan-code'));
    expect(out).toContain('linkedin.com/in/jordan-real');
    expect(out).toContain('github.com/jordan-code');
  });

  it('removes an invented link inside a sentence but keeps the sentence', () => {
    expect(stripUnsupportedLinks('See my work at https://made-up.dev today.', profile({}))).toBe('See my work at today.');
  });
});

describe('weakOpening', () => {
  it('flags stock openers after the greeting', () => {
    expect(weakOpening('Hi Wise team,\n\nCongrats on opening a larger Singapore office.')).toBe('Congrats');
    expect(weakOpening('Hi,\n\nI came across your news.')).toBe('I came across');
  });
  it('accepts an opener that says what the news means', () => {
    expect(weakOpening('Hi,\n\nA bigger Singapore office usually means someone has to build out the operations behind it.')).toBeNull();
  });
});

describe('spaceParagraphs', () => {
  it('adds blank lines between paragraphs when the model left none', () => {
    expect(spaceParagraphs('Hi Dan,\nFirst point.\nSecond point.\nBest,\nRachel Lim')).toBe(
      'Hi Dan,\n\nFirst point.\n\nSecond point.\n\nBest,\nRachel Lim',
    );
  });

  it('leaves a note that already has paragraphs alone', () => {
    const text = 'Hi Dan,\n\nOne line\nwrapped.\n\nBest,\nRachel';
    expect(spaceParagraphs(text)).toBe(text);
  });
});
