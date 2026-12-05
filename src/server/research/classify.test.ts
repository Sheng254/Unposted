import { describe, expect, it } from 'vitest';
import { labelHeadline, mentionsCompany } from './classify';

describe('labelHeadline', () => {
  it('labels signals only when the rules name this company as the subject', () => {
    expect(labelHeadline('Checkly raises $20M Series B to expand - TechCrunch', 'Checkly')).toEqual({ kind: 'funding' });
    expect(labelHeadline('DeepL acquires Mixhalo for live-event audio streaming - TechCrunch', 'DeepL')).toEqual({ kind: 'growth' });
    expect(labelHeadline('Langdock names Jane Smith as CTO', 'Langdock')).toEqual({ kind: 'leadership' });
    // Another company is the subject: only a mention.
    expect(labelHeadline('GlobalFoundries acquires Redpanda rival', 'Redpanda')).toEqual({ kind: 'mention' });
    expect(labelHeadline('Mixhalo acquired by DeepL', 'Mixhalo')).toEqual({ kind: 'mention' });
  });

  it('reads the country of an expansion', () => {
    expect(labelHeadline('Wise opens larger Singapore office to support growth', 'Wise')).toEqual({ kind: 'expansion', country: 'SG' });
    expect(labelHeadline('Acme to hire 300 engineers in Dublin - Irish Times', 'Acme')).toEqual({ kind: 'hiring', country: 'IE' });
  });

  it('labels layoffs that open with the company', () => {
    expect(labelHeadline('DeepL is laying off a quarter of its workforce - Techzine Global', 'DeepL')).toEqual({ kind: 'layoff' });
    expect(labelHeadline("Acme's job cuts hit sales team", 'Acme')).toEqual({ kind: 'layoff' });
    expect(labelHeadline('Acme to cut 10% of staff', 'Acme')).toEqual({ kind: 'layoff' });
    expect(labelHeadline('Google Translate rival DeepL to cut 25% of staff', 'DeepL')).toEqual({ kind: 'mention' });
  });

  it('drops headlines that do not name the company as a word', () => {
    expect(labelHeadline('Pearson raises prices', 'Pear')).toBeNull();
    expect(mentionsCompany('Why Pear backed it', 'Pear')).toBe(true);
    expect(mentionsCompany('x', 'AI')).toBe(false);
  });
});
