import { describe, expect, it } from 'vitest';
import {
  COUNTRY_OPTIONS,
  cleanRoleFamilies,
  industrySuggestions,
  inferHomeCountry,
  roleFamilyLabel,
  suggestRoleFamilies,
  withHomeCountry,
} from './preferences';
import { isTechIndustry } from './taxonomy';

describe('suggestRoleFamilies', () => {
  it('maps job titles to role families, most mentioned first', () => {
    expect(suggestRoleFamilies(['Senior Accountant', 'Financial Analyst', 'Operations Manager'])).toEqual(['finance', 'operations']);
  });

  it('covers non-tech roles', () => {
    expect(suggestRoleFamilies(['Registered Nurse'])).toEqual(['healthcare']);
    expect(suggestRoleFamilies(['Secondary school teacher'])).toContain('education');
  });

  it('caps the number of suggestions and returns nothing for unknown titles', () => {
    expect(suggestRoleFamilies(['Backend engineer', 'Data scientist', 'Product manager', 'Designer'], 2)).toHaveLength(2);
    expect(suggestRoleFamilies(['Zookeeper'])).toEqual([]);
  });
});

describe('cleanRoleFamilies', () => {
  it('drops unknown ids and keeps taxonomy order without duplicates', () => {
    expect(cleanRoleFamilies(['finance', 'nope', 'engineering', 'finance'])).toEqual(['engineering', 'finance']);
  });
});

describe('inferHomeCountry', () => {
  it('reads countries and cities from free-text locations', () => {
    expect(inferHomeCountry('Singapore')).toBe('SG');
    expect(inferHomeCountry('Austin, TX')).toBe('US');
    expect(inferHomeCountry('London, UK')).toBe('GB');
  });

  it('returns an empty string when it cannot tell', () => {
    expect(inferHomeCountry('')).toBe('');
    expect(inferHomeCountry(null)).toBe('');
    expect(inferHomeCountry('Remote')).toBe('');
  });
});

describe('withHomeCountry', () => {
  it('puts the home country first without duplicates', () => {
    expect(withHomeCountry('SG', ['MY', 'SG', 'AU'])).toEqual(['SG', 'MY', 'AU']);
  });

  it('leaves the list alone when there is no home country', () => {
    expect(withHomeCountry('', ['MY'])).toEqual(['MY']);
  });
});

describe('industrySuggestions', () => {
  it('puts resume suggestions first in canonical form', () => {
    const out = industrySuggestions(['cybersecurity', 'Hospitals']);
    expect(out.slice(0, 2)).toEqual(['Security', 'Healthcare providers']);
  });

  it('shows non-tech options early and skips chosen ones', () => {
    const out = industrySuggestions([], ['Healthcare']);
    expect(out).not.toContain('Healthcare');
    expect(out.slice(0, 8).filter((i) => !isTechIndustry(i)).length).toBeGreaterThanOrEqual(4);
    expect(out).not.toContain('Other');
  });
});

describe('options', () => {
  it('lists countries alphabetically and labels role families', () => {
    const names = COUNTRY_OPTIONS.map((c) => c.name);
    expect(names).toEqual([...names].sort((a, b) => a.localeCompare(b)));
    expect(roleFamilyLabel('finance')).toBe('Finance & accounting');
    expect(roleFamilyLabel('unknown')).toBe('unknown');
  });
});
