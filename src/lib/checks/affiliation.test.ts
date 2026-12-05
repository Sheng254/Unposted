import { describe, expect, it } from 'vitest';
import { inventedAffiliation, withoutSentences, workedAt } from './affiliation';

const RACHEL = ['regional logistics company', 'food manufacturing group'];

describe('inventedAffiliation', () => {
  it('flags the line from the demo video', () => {
    const text =
      'Wise is expanding its Singapore footprint, so they will need someone who can build out a new regional hub. ' +
      'You can lead that effort because you already set up Wise’s Singapore headquarters, growing the team from six to 85.';
    expect(inventedAffiliation(text, 'Wise', RACHEL)).toEqual([
      'You can lead that effort because you already set up Wise’s Singapore headquarters, growing the team from six to 85.',
    ]);
  });

  it('flags other ways of claiming past work there, in second and first person', () => {
    for (const s of [
      'I grew the operations team at Wise from 6 to 85.',
      "You've worked with Wise before on vendor setup.",
      'Your time at Wise makes you a natural choice.',
      'As a former Wise employee, you know the stack.',
      'When I set up Wise\'s regional office, we hired 85 people.',
    ]) {
      expect(inventedAffiliation(s, 'Wise', RACHEL)).toEqual([s]);
    }
  });

  it('leaves honest and forward-looking lines alone', () => {
    for (const s of [
      'You set up a Singapore regional HQ before, growing the team from 6 to 85.',
      'You could do the same for Wise as it builds out its Singapore office.',
      'Wise is opening a bigger office in Singapore.',
      'Lead with the regional HQ you built, since Wise will need someone to run its new hub.',
      'I would like to help Wise scale its new Singapore hub.',
      'Wisely, you grew the team at Acme to 85.',
    ]) {
      expect(inventedAffiliation(s, 'Wise', RACHEL)).toEqual([]);
    }
  });

  it('allows the claim when the résumé names the company', () => {
    expect(inventedAffiliation('You already set up Wise’s Singapore office.', 'Wise', ['Wise', 'Acme'])).toEqual([]);
    expect(workedAt('Wise', ['Wise Payments Ltd'])).toBe(true);
    expect(workedAt('Wise', ['Wiseman Labs'])).toBe(false);
  });
});

describe('withoutSentences', () => {
  it('drops the flagged sentence and keeps the rest readable', () => {
    const text = 'Wise is opening a bigger office. You already set up Wise’s HQ. Lead with your HQ setup.';
    expect(withoutSentences(text, ['You already set up Wise’s HQ.'])).toBe('Wise is opening a bigger office. Lead with your HQ setup.');
  });
});
