import { describe, expect, it } from 'vitest';
import {
  cityFromLocation,
  cityToCountry,
  COUNTRIES,
  countryName,
  INDUSTRIES,
  industrySynonyms,
  isTechIndustry,
  normalizeCountry,
  normalizeIndustry,
  ROLE_FAMILIES,
  roleFamiliesIn,
} from './taxonomy';

describe('industries', () => {
  it('is broad, unique and ends with Other', () => {
    expect(new Set(INDUSTRIES).size).toBe(INDUSTRIES.length);
    expect(INDUSTRIES.length).toBeGreaterThanOrEqual(35);
    expect(INDUSTRIES[INDUSTRIES.length - 1]).toBe('Other');
    for (const needed of ['Healthcare providers', 'Pharma', 'Financial services', 'Manufacturing', 'Retail & E-commerce', 'Nonprofit']) {
      expect(INDUSTRIES).toContain(needed);
    }
  });
  it('maps every synonym to a canonical industry', () => {
    const allowed = new Set<string>(INDUSTRIES);
    for (const target of Object.values(industrySynonyms)) expect(allowed.has(target)).toBe(true);
  });
  it('normalizes labels and synonyms', () => {
    expect(normalizeIndustry('cybersecurity')).toBe('Security');
    expect(normalizeIndustry('  HOSPITALS ')).toBe('Healthcare providers');
    expect(normalizeIndustry('fintech')).toBe('Fintech');
    expect(normalizeIndustry('Hardware')).toBe('Hardware & Semiconductors');
    expect(normalizeIndustry('Real estate')).toBe('Construction & Real estate');
    expect(normalizeIndustry('banana')).toBeNull();
    expect(normalizeIndustry('')).toBeNull();
  });
  it('separates tech from non-tech', () => {
    expect(isTechIndustry('Developer tools')).toBe(true);
    expect(isTechIndustry('Healthcare providers')).toBe(false);
    expect(isTechIndustry('Pharma')).toBe(false);
    expect(isTechIndustry('')).toBe(false);
  });
});

describe('role families', () => {
  it('has a unique id and label for each family', () => {
    expect(new Set(ROLE_FAMILIES.map((f) => f.id)).size).toBe(ROLE_FAMILIES.length);
    expect(ROLE_FAMILIES.length).toBe(15);
  });
  it.each([
    ['Senior Backend Engineer', 'engineering'],
    ['Data Scientist', 'data'],
    ['Senior Product Manager', 'product'],
    ['Product Designer', 'design'],
    ['Account Executive, Enterprise', 'sales'],
    ['Growth Marketing Lead', 'marketing'],
    ['Customer Success Manager', 'customer_success'],
    ['Chief of Staff', 'operations'],
    ['Financial Controller', 'finance'],
    ['Senior Accountant', 'finance'],
    ['Talent Acquisition Partner', 'people'],
    ['Senior Legal Counsel', 'legal'],
    ['Registered Nurse (ICU)', 'healthcare'],
    ['Primary School Teacher', 'education'],
    ['Research Scientist, Chemistry', 'research'],
    ['Warehouse Supervisor', 'manufacturing'],
  ])('%s → %s', (title, family) => {
    expect(roleFamiliesIn(title)).toContain(family);
  });
});

describe('countries', () => {
  it('covers the required countries with unique codes', () => {
    const codes = COUNTRIES.map((c) => c.code);
    expect(new Set(codes).size).toBe(codes.length);
    for (const c of ['SG', 'US', 'GB', 'IN', 'AU', 'CA', 'DE', 'FR', 'NL', 'IE', 'IL', 'JP', 'KR', 'CN', 'HK', 'TW', 'ID', 'MY', 'PH', 'VN',
      'TH', 'AE', 'SA', 'NG', 'KE', 'ZA', 'EG', 'BR', 'MX', 'AR', 'CO', 'ES', 'IT', 'PT', 'SE', 'NO', 'DK', 'FI', 'CH', 'AT', 'BE', 'PL', 'NZ']) {
      expect(codes).toContain(c);
    }
    expect(countryName('sg')).toBe('Singapore');
    expect(countryName('XX')).toBeNull();
  });

  it.each([
    ['SG', 'SG'],
    ['UK', 'GB'],
    ['Singapore', 'SG'],
    ['United Kingdom', 'GB'],
    ['London, UK', 'GB'],
    ['Berlin, Germany', 'DE'],
    ['Danish', 'DK'],
    ['South Korea', 'KR'],
    ['Seoul', 'KR'],
    ['Bengaluru', 'IN'],
    ['Austin, TX', 'US'],
    ['Palo Alto, California', 'US'],
    ['Texas', 'US'],
    ['USA', 'US'],
    ['U.S.', 'US'],
    ['Lagos', 'NG'],
    ['São Paulo, Brazil', 'BR'],
    ['Dubai, UAE', 'AE'],
    ['Hong Kong', 'HK'],
    ['headquartered in Tel Aviv', 'IL'],
    ['Irish co-founded', 'IE'],
  ])('normalizeCountry(%j) → %s', (text, code) => {
    expect(normalizeCountry(text)).toBe(code);
  });

  it('returns null for unknown or ambiguous text', () => {
    expect(normalizeCountry('')).toBeNull();
    expect(normalizeCountry('Remote')).toBeNull();
    expect(normalizeCountry('in')).toBeNull();
    expect(normalizeCountry('XX')).toBeNull();
    expect(normalizeCountry('a reading list for nice people')).toBeNull();
  });

  it('maps cities and US states to countries', () => {
    expect(cityToCountry('San Francisco')).toBe('US');
    expect(cityToCountry('New York')).toBe('US');
    expect(cityToCountry('Ohio')).toBe('US');
    expect(cityToCountry('Toronto')).toBe('CA');
    expect(cityToCountry('Munich')).toBe('DE');
    expect(cityToCountry('Jakarta')).toBe('ID');
    expect(cityToCountry('Cambridge, MA')).toBe('US');
    expect(cityToCountry('Cambridge')).toBe('GB');
    expect(cityToCountry('Atlantis')).toBeNull();
  });

  it('extracts a city from a location only when it is a city', () => {
    expect(cityFromLocation('Berlin, Germany')).toBe('Berlin');
    expect(cityFromLocation('Singapore')).toBe('Singapore');
    expect(cityFromLocation('Germany')).toBe('');
    expect(cityFromLocation('California')).toBe('');
    expect(cityFromLocation('')).toBe('');
  });
});

describe('mentionsCountry', () => {
  it('needs the text to name the country, a demonym or one of its cities', async () => {
    const { mentionsCountry } = await import('./taxonomy');
    expect(mentionsCountry('Singapore-based Aspire raises $100M', 'SG')).toBe(true);
    expect(mentionsCountry('Danish Legora raises $80M', 'DK')).toBe(true);
    expect(mentionsCountry('Bengaluru startup raises', 'IN')).toBe(true);
    expect(mentionsCountry('Acme raises $5M in the UK', 'GB')).toBe(true);
    expect(mentionsCountry('Acme raises $5M', 'US')).toBe(false);
    expect(mentionsCountry('Acme raises $5M in India', 'SG')).toBe(false);
  });
});
