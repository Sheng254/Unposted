import { describe, expect, it } from 'vitest';
import { boardLinksIn, newsUrl } from './collect';

describe('boardLinksIn', () => {
  it('finds Greenhouse, Lever and Ashby boards in escaped HN comment HTML', () => {
    const html =
      'Acme | Remote<p><a href="https:&#x2F;&#x2F;job-boards.greenhouse.io&#x2F;acme&#x2F;jobs&#x2F;123">x</a> ' +
      'https:&#x2F;&#x2F;boards.greenhouse.io&#x2F;embed&#x2F;job_board?for=acmeco and https://jobs.lever.co/Acme-Labs/abc-123 ' +
      'and https://jobs.ashbyhq.com/acme.ai. Also https://jobs.ashbyhq.com/acme.ai/apply';
    expect(boardLinksIn(html)).toEqual([
      { provider: 'greenhouse', token: 'acme' },
      { provider: 'greenhouse', token: 'acmeco' },
      { provider: 'lever', token: 'acme-labs' },
      { provider: 'ashby', token: 'acme.ai' },
    ]);
  });
});

describe('newsUrl', () => {
  it('asks for an exact name in a fixed date range', () => {
    const q = new URL(newsUrl('Wise', '2026-02-01', '2026-11-01')).searchParams.get('q');
    expect(q).toBe('"Wise" after:2026-02-01 before:2026-11-01');
  });
});
