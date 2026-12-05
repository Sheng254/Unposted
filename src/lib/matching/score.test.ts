import { describe, expect, it } from 'vitest';
import type { CompanyRow, EventRow, SignalRow } from '@/lib/database.types';
import {
  WEIGHTS,
  tidyReasons,
  describeEvent,
  describeSignal,
  diversify,
  formatAgo,
  hiringLikelihood,
  isLocationUnknown,
  scoreCompany,
  type JobsSummary,
  type ScoreProfile,
} from './score';
import { parseEventPriors } from './priors';

const NOW = new Date('2026-12-03T12:00:00Z');
const daysAgo = (d: number) => new Date(NOW.getTime() - d * 86_400_000).toISOString();

function company(overrides: Partial<CompanyRow> = {}): CompanyRow {
  return {
    id: 'c1', slug: 'lancedb', name: 'LanceDB', domain: 'lancedb.com', website: 'https://lancedb.com',
    description: 'Open-source multimodal database for AI, written in Rust with TypeScript and Python SDKs.',
    industry: 'Developer tools', location: 'San Francisco, CA', tags: ['Rust', 'TypeScript', 'database'],
    last_signal_at: daysAgo(3), hq_city: '', hq_country: '', location_source: '', size_band: '', stage: '',
    ats_provider: '', ats_token: '', ats_checked_at: null, careers_url: '',
    created_at: daysAgo(30), updated_at: daysAgo(3), ...overrides,
  };
}

function signal(overrides: Partial<SignalRow> = {}): SignalRow {
  return {
    id: 's1', company_id: 'c1', source: 'hackernews', kind: 'funding',
    title: 'LanceDB Raises $57.5M Series B', url: 'https://example.org/a', summary: '',
    amount_usd: 57_500_000, strength: 80, published_at: daysAgo(3), metadata: { round: 'Series B', points: 120 },
    event_id: null, confidence: 0.7, extraction: 'rules', country: '', outlet: '',
    created_at: daysAgo(3), ...overrides,
  };
}

function event(overrides: Partial<EventRow> = {}): EventRow {
  return {
    id: 'e1', company_id: 'c1', kind: 'funding', title: 'Raises $20M', amount_usd: 20_000_000, round: 'Series A', location: '',
    sources_count: 1, confidence: 0.7, first_seen_at: daysAgo(3), last_seen_at: daysAgo(2), created_at: daysAgo(3), ...overrides,
  };
}

function jobs(overrides: Partial<JobsSummary> = {}): JobsSummary {
  return { open: 0, new14d: 0, departments: [], locations: [], remote: false, roles: [], ...overrides };
}

const basePrefs = {
  role_families: [] as string[],
  excluded_industries: [] as string[],
  willing_to_relocate: false,
  work_authorization: [] as string[],
  company_stages: [] as string[],
  company_sizes: [] as string[],
  home_country: '',
};

const engineer: ScoreProfile = {
  ...basePrefs,
  skills: ['TypeScript', 'Postgres', 'Rust', 'Go'],
  target_roles: ['Backend Engineer'],
  target_industries: ['DevTools', 'AI'],
  target_locations: ['San Francisco'],
  remote_ok: true,
  excluded_companies: [],
  headline: 'Senior backend engineer',
  years_experience: 6,
};

const marketer: ScoreProfile = {
  ...basePrefs,
  skills: ['SEO', 'Content strategy', 'HubSpot'],
  target_roles: ['Content Marketing Manager'],
  target_industries: ['Healthcare'],
  target_locations: ['London'],
  remote_ok: false,
  excluded_companies: [],
  headline: 'Content marketer',
  years_experience: 4,
};

describe('scoreCompany (soft score)', () => {
  it('scores a strong fit highly with specific reasons', () => {
    const r = scoreCompany({ profile: engineer, company: company(), signals: [signal()], now: NOW })!;
    expect(r.score).toBeGreaterThanOrEqual(75);
    const labels = r.reasons.map((x) => x.label);
    expect(labels).toContain('Raised $57.5M Series B 3 days ago');
    expect(labels).toContain('Uses TypeScript and Rust from your skills');
    expect(labels.some((l) => l.startsWith('Works in Developer tools'))).toBe(true);
    expect(labels).toContain('Based in San Francisco, CA, one of your target locations');
    expect(r.locationUnknown).toBe(false);
  });

  it('scores a poor fit low', () => {
    const r = scoreCompany({
      profile: { ...marketer, target_locations: [] },
      company: company(),
      signals: [signal({ published_at: daysAgo(40) })],
      now: NOW,
    })!;
    expect(r.score).toBeLessThan(35);
  });

  it('spreads scores between strong and weak fits', () => {
    const strong = scoreCompany({ profile: engineer, company: company(), signals: [signal()], now: NOW })!.score;
    const weak = scoreCompany({ profile: { ...marketer, target_locations: [] }, company: company(), signals: [signal()], now: NOW })!.score;
    expect(strong - weak).toBeGreaterThanOrEqual(35);
  });

  it('treats industry synonyms as matches (AI ~ LLM ~ Machine Learning, Payments ~ Fintech)', () => {
    const ai = company({ industry: 'AI / Machine Learning', tags: [], description: '' });
    const r = scoreCompany({ profile: { ...engineer, target_industries: ['LLM'] }, company: ai, signals: [signal()], now: NOW })!;
    expect(r.reasons.find((x) => x.kind === 'industry')?.weight).toBe(WEIGHTS.industry);
    const fin = company({ industry: 'Fintech', tags: [], description: 'Payments API' });
    const p = scoreCompany({ profile: { ...engineer, target_industries: ['Payments'] }, company: fin, signals: [signal()], now: NOW })!;
    expect(p.reasons.some((x) => x.kind === 'industry')).toBe(true);
  });

  it('gives partial industry credit for related industries', () => {
    const c = company({ industry: 'Healthcare providers', tags: [], description: '' });
    const r = scoreCompany({ profile: { ...engineer, target_industries: ['Biotech'] }, company: c, signals: [signal()], now: NOW })!;
    const reason = r.reasons.find((x) => x.kind === 'industry')!;
    expect(reason.label).toBe('Works in Healthcare providers, close to your interest in Biotech');
    expect(reason.weight).toBeLessThan(WEIGHTS.industry);
  });

  it('decays freshness over 30 days', () => {
    const fresh = scoreCompany({ profile: engineer, company: company(), signals: [signal({ published_at: daysAgo(1) })], now: NOW })!;
    const stale = scoreCompany({ profile: engineer, company: company(), signals: [signal({ published_at: daysAgo(29) })], now: NOW })!;
    expect(fresh.score).toBeGreaterThan(stale.score);
    expect(stale.reasons.find((r) => r.kind === 'timing')?.weight ?? 0).toBeLessThanOrEqual(1);
  });

  it('weights bigger rounds higher', () => {
    const big = scoreCompany({ profile: engineer, company: company(), signals: [signal({ amount_usd: 500_000_000 })], now: NOW })!;
    const small = scoreCompany({ profile: engineer, company: company(), signals: [signal({ amount_usd: 1_000_000 })], now: NOW })!;
    expect(big.score).toBeGreaterThan(small.score);
  });

  it('boosts engineering roles on hiring signals', () => {
    const plain = company({ industry: '', tags: [], description: '', location: '' });
    const hiring = scoreCompany({ profile: engineer, company: plain, signals: [signal({ kind: 'hiring', amount_usd: null, metadata: {} })], now: NOW })!;
    const role = hiring.reasons.find((r) => r.kind === 'role');
    expect(role?.label).toBe('Hiring now, which fits your Backend Engineer search');
    expect(role?.weight).toBeGreaterThanOrEqual(13);
  });

  it('does not match short skills like "Go" inside free text, but matches aliases', () => {
    const go = company({ tags: [], description: 'Ready to go to market with a new database' });
    expect(scoreCompany({ profile: { ...engineer, skills: ['Go'] }, company: go, signals: [signal()], now: NOW })!.reasons.some((x) => x.kind === 'skills')).toBe(false);
    const pg = company({ tags: [], description: 'Managed PostgreSQL for agents' });
    expect(scoreCompany({ profile: { ...engineer, skills: ['Postgres'] }, company: pg, signals: [signal()], now: NOW })!.reasons.find((x) => x.kind === 'skills')?.label).toBe(
      'Uses Postgres from your skills',
    );
  });

  it('matches skills against open job titles', () => {
    const c = company({ tags: [], description: '' });
    const r = scoreCompany({
      profile: { ...engineer, skills: ['Kubernetes'] },
      company: c,
      signals: [signal()],
      jobs: jobs({ open: 1, roles: [{ title: 'Platform Engineer (Kubernetes)', department: 'Engineering', isNew: false }] }),
      now: NOW,
    })!;
    expect(r.reasons.find((x) => x.kind === 'skills')?.label).toBe('Uses Kubernetes from your skills');
  });

  it('handles a company without signals', () => {
    const r = scoreCompany({ profile: engineer, company: company(), signals: [], now: NOW })!;
    expect(r.score).toBeGreaterThan(0);
    expect(r.score).toBeLessThan(65);
    expect(r.reasons.some((x) => x.kind === 'timing')).toBe(false);
  });

  it('keeps scores within 0–100 and reasons sorted by weight', () => {
    const r = scoreCompany({
      profile: engineer,
      company: company(),
      signals: [signal(), signal({ id: 's2', kind: 'hiring', amount_usd: null, url: 'u2' }), signal({ id: 's3', kind: 'engineering', amount_usd: null, url: 'u3', metadata: { stars: 900 } })],
      events: [event({ sources_count: 4, confidence: 1 })],
      jobs: jobs({ open: 20, new14d: 12, roles: [{ title: 'Backend Engineer', department: 'Engineering', isNew: true }] }),
      now: NOW,
    })!;
    expect(r.score).toBeLessThanOrEqual(100);
    const weights = r.reasons.map((x) => x.weight);
    expect([...weights].sort((a, b) => b - a)).toEqual(weights);
  });
});

describe('hiring likelihood, corroboration, priors', () => {
  it('multiplies prior × recency × (1 + velocity) × confidence', () => {
    const base = hiringLikelihood({ events: [event({ confidence: 0.5 })], signals: [], now: NOW });
    // A low hiring prior keeps the direct job-board path out of the way, isolating the velocity term.
    const busy = hiringLikelihood({ events: [event({ confidence: 0.5 })], signals: [], jobs: jobs({ open: 10, new14d: 5 }), priors: { hiring: 0.1 }, now: NOW });
    const confident = hiringLikelihood({ events: [event({ confidence: 1 })], signals: [], now: NOW });
    const old = hiringLikelihood({ events: [event({ confidence: 0.5, first_seen_at: daysAgo(42) })], signals: [], now: NOW });
    expect(busy.value).toBeCloseTo(Math.min(1, base.value * 1.5), 5);
    expect(confident.value).toBeCloseTo(base.value * 2, 5);
    expect(old.value).toBeLessThan(base.value / 3);
    expect(busy.label).toBe('Posted 5 new roles in the last 14 days');
  });

  it('uses learned backtest priors when present', () => {
    const priors = parseEventPriors({ event_priors: { funding: 0.2, bogus: 3, launch: 'x' } });
    expect(priors).toEqual({ funding: 0.2 });
    const def = hiringLikelihood({ events: [event()], signals: [], now: NOW });
    const learned = hiringLikelihood({ events: [event()], signals: [], priors, now: NOW });
    expect(learned.value).toBeLessThan(def.value);
  });

  it('says how many outlets reported the event', () => {
    const r = scoreCompany({ profile: engineer, company: company(), signals: [], events: [event({ sources_count: 3 })], now: NOW })!;
    expect(r.reasons.find((x) => x.kind === 'confidence')?.label).toBe('Reported by 3 outlets');
  });

  it('describes expansion events', () => {
    expect(describeEvent(event({ kind: 'expansion', location: 'Singapore', amount_usd: null }))).toBe('Opening an office in Singapore');
    expect(describeSignal(signal({ kind: 'expansion', amount_usd: null, metadata: { location: 'Austin' } }))).toBe('Opening an office in Austin');
  });
});

// ---------------------------------------------------------------------------
// Personas
// ---------------------------------------------------------------------------

const sgFinance: ScoreProfile = {
  ...basePrefs,
  skills: ['Financial modelling', 'Excel', 'IFRS'],
  target_roles: ['Financial Analyst'],
  role_families: ['finance'],
  target_industries: ['Financial services', 'Fintech'],
  target_locations: ['Singapore'],
  remote_ok: false,
  excluded_companies: [],
  excluded_industries: ['Crypto'],
  headline: 'Financial analyst',
  years_experience: 3,
  home_country: 'SG',
};

const londonNurse: ScoreProfile = {
  ...basePrefs,
  skills: ['Patient care', 'Triage'],
  target_roles: ['Registered Nurse'],
  role_families: ['healthcare'],
  target_industries: ['Healthcare'],
  target_locations: ['London'],
  remote_ok: false,
  excluded_companies: [],
  headline: 'Registered nurse (RN)',
  years_experience: 5,
  home_country: 'GB',
};

const remoteEngineer: ScoreProfile = {
  ...engineer,
  target_locations: ['Remote'],
  remote_ok: true,
};

const euMarketer: ScoreProfile = {
  ...basePrefs,
  skills: ['SEO', 'HubSpot', 'Content strategy'],
  target_roles: ['Growth Marketing Manager'],
  role_families: ['marketing'],
  target_industries: ['Consumer'],
  target_locations: ['Berlin'],
  remote_ok: false,
  willing_to_relocate: true,
  work_authorization: ['DE', 'FR', 'NL', 'ES'],
  excluded_companies: [],
  headline: 'Growth marketer',
  years_experience: 5,
  home_country: 'DE',
};

describe('personas', () => {
  it('Singapore finance analyst: local finance hiring ranks high, US-only and crypto companies are excluded', () => {
    const sgBank = company({ name: 'Harbour Bank', slug: 'harbour', industry: 'Financial services', tags: [], description: 'Digital bank', location: '', hq_city: 'Singapore', hq_country: 'SG' });
    const r = scoreCompany({
      profile: sgFinance,
      company: sgBank,
      signals: [],
      events: [event({ kind: 'expansion', location: 'Singapore', amount_usd: null, round: '', sources_count: 2 })],
      jobs: jobs({ open: 9, new14d: 6, roles: Array.from({ length: 6 }, () => ({ title: 'Senior Financial Analyst', department: 'Finance', isNew: true })) }),
      now: NOW,
    })!;
    expect(r.score).toBeGreaterThanOrEqual(70);
    const labels = r.reasons.map((x) => x.label);
    expect(labels).toContain('Posted 6 new Finance & accounting roles in 14 days');
    expect(labels).toContain('Based in Singapore, one of your target locations');
    expect(labels).toContain('Reported by 2 outlets');

    const usFintech = company({ industry: 'Fintech', location: 'New York, NY', hq_country: 'US' });
    expect(scoreCompany({ profile: sgFinance, company: usFintech, signals: [signal()], now: NOW })).toBeNull();

    const sgCrypto = company({ industry: 'Crypto', hq_country: 'SG', location: 'Singapore' });
    expect(scoreCompany({ profile: sgFinance, company: sgCrypto, signals: [signal()], now: NOW })).toBeNull();
  });

  it('Singapore finance analyst: a new CFO is a finance-team signal', () => {
    const c = company({ industry: 'Fintech', hq_country: 'SG', location: 'Singapore', tags: [], description: '' });
    const r = scoreCompany({
      profile: sgFinance,
      company: c,
      signals: [signal({ kind: 'leadership', amount_usd: null, title: 'Acme names Jane Tan as new CFO', metadata: { role: 'CFO' } })],
      now: NOW,
    })!;
    expect(r.reasons.find((x) => x.kind === 'role')?.label).toBe('A new CFO usually builds out the finance & accounting team');
  });

  it('London nurse: a London clinic opening beats a London devtools raise', () => {
    const clinic = company({ name: 'Northside Health', industry: 'Healthcare providers', tags: [], description: 'Primary care clinics', location: 'London, UK', hq_country: 'GB' });
    const devtools = company({ name: 'Buildkite', industry: 'Developer tools', location: 'London, UK', hq_country: 'GB' });
    const open = scoreCompany({ profile: londonNurse, company: clinic, signals: [], events: [event({ kind: 'expansion', location: 'London', amount_usd: null, round: '' })], now: NOW })!;
    const raise = scoreCompany({ profile: londonNurse, company: devtools, signals: [signal()], now: NOW })!;
    expect(open.score).toBeGreaterThan(raise.score + 20);
    expect(open.reasons.find((x) => x.kind === 'role')?.label).toBe('Opening an office in London, which usually means local healthcare & clinical hires');
    // A Manchester company is still in the UK, the nurse's home country.
    const manchester = company({ industry: 'Healthcare', location: 'Manchester', hq_country: 'GB' });
    expect(scoreCompany({ profile: londonNurse, company: manchester, signals: [signal()], now: NOW })?.reasons.find((x) => x.kind === 'location')?.label).toBe(
      'Based in United Kingdom, where you want to work',
    );
    // A Boston hospital is out.
    expect(scoreCompany({ profile: londonNurse, company: company({ industry: 'Healthcare', location: 'Boston, MA', hq_country: 'US' }), signals: [signal()], now: NOW })).toBeNull();
  });

  it('remote-only engineer: only remote-friendly companies pass when the location is known', () => {
    const office = company({ location: 'Paris, France', hq_country: 'FR', description: 'Database company' });
    expect(scoreCompany({ profile: remoteEngineer, company: office, signals: [signal()], now: NOW })).toBeNull();
    const remoteRoles = scoreCompany({ profile: remoteEngineer, company: office, signals: [signal()], jobs: jobs({ open: 3, remote: true, locations: ['Remote - Europe'] }), now: NOW })!;
    expect(remoteRoles.reasons.find((x) => x.kind === 'location')?.label).toBe("Has remote roles, and you're open to remote");
  });

  it('EU marketer willing to relocate: authorised EU countries pass, others are excluded', () => {
    const amsterdam = company({ industry: 'Consumer', location: 'Amsterdam', hq_country: 'NL', tags: [], description: 'Consumer app' });
    const london = company({ industry: 'Consumer', location: 'London', hq_country: 'GB', tags: [], description: 'Consumer app' });
    const berlin = company({ industry: 'Consumer', location: 'Berlin', hq_country: 'DE', tags: [], description: 'Consumer app' });
    const nl = scoreCompany({ profile: euMarketer, company: amsterdam, signals: [signal()], now: NOW })!;
    expect(nl.reasons.find((x) => x.kind === 'location')?.label).toBe('Based in Netherlands, where you can work and would relocate');
    expect(scoreCompany({ profile: euMarketer, company: london, signals: [signal()], now: NOW })).toBeNull();
    const de = scoreCompany({ profile: euMarketer, company: berlin, signals: [signal()], now: NOW })!;
    expect(de.score).toBeGreaterThan(nl.score);
    // Without a work-authorisation list, relocation is open everywhere.
    expect(scoreCompany({ profile: { ...euMarketer, work_authorization: [] }, company: london, signals: [signal()], now: NOW })).not.toBeNull();
  });
});

describe('hard filters', () => {
  it('excludes companies by name, slug or domain', () => {
    expect(scoreCompany({ profile: { ...engineer, excluded_companies: ['LanceDB'] }, company: company(), signals: [], now: NOW })).toBeNull();
    expect(scoreCompany({ profile: { ...engineer, excluded_companies: ['lancedb.com'] }, company: company(), signals: [], now: NOW })).toBeNull();
    expect(scoreCompany({ profile: { ...engineer, excluded_companies: ['Other Co'] }, company: company(), signals: [], now: NOW })).not.toBeNull();
  });

  it('excludes industries by canonical name or synonym', () => {
    expect(scoreCompany({ profile: { ...engineer, excluded_industries: ['devtools'] }, company: company(), signals: [signal()], now: NOW })).toBeNull();
    expect(scoreCompany({ profile: { ...engineer, excluded_industries: ['Gaming'] }, company: company(), signals: [signal()], now: NOW })).not.toBeNull();
    expect(scoreCompany({ profile: { ...engineer, excluded_industries: ['Gaming'] }, company: company({ industry: '' }), signals: [signal()], now: NOW })).not.toBeNull();
  });

  it('applies stage and size filters only when the company value is known', () => {
    const p = { ...engineer, company_stages: ['seed', 'series-a'], company_sizes: ['11-50'] };
    expect(scoreCompany({ profile: p, company: company({ stage: 'series-b' }), signals: [signal()], now: NOW })).toBeNull();
    expect(scoreCompany({ profile: p, company: company({ size_band: '1000+' }), signals: [signal()], now: NOW })).toBeNull();
    const ok = scoreCompany({ profile: p, company: company({ stage: 'seed' }), signals: [signal()], now: NOW })!;
    expect(ok.reasons.find((x) => x.kind === 'stage')?.label).toBe('Seed company, a stage you picked');
    expect(scoreCompany({ profile: p, company: company({ stage: '' }), signals: [signal()], now: NOW })).not.toBeNull();
  });

  it('keeps companies with unknown location, flagged and ranked below a known match', () => {
    const unknown = company({ location: '', hq_city: '', hq_country: '', description: 'Database company' });
    const r = scoreCompany({ profile: sgFinance, company: unknown, signals: [signal()], now: NOW })!;
    expect(r).not.toBeNull();
    expect(r.locationUnknown).toBe(true);
    const known = scoreCompany({ profile: sgFinance, company: { ...unknown, hq_country: 'SG' }, signals: [signal()], now: NOW })!;
    expect(known.locationUnknown).toBe(false);
    expect(known.score).toBeGreaterThan(r.score);
    expect(isLocationUnknown({ hq_city: '', hq_country: '', location: '' }, ['Singapore'])).toBe(false);
    expect(isLocationUnknown({ hq_city: '', hq_country: '', location: 'Somewhere nice' })).toBe(true);
  });

  it('uses open job locations to prove a local presence', () => {
    const usHq = company({ location: 'New York, NY', hq_country: 'US', industry: 'Financial services' });
    const r = scoreCompany({ profile: sgFinance, company: usHq, signals: [signal()], jobs: jobs({ open: 2, locations: ['Singapore'] }), now: NOW })!;
    expect(r.reasons.find((x) => x.kind === 'location')?.label).toBe('Has roles in Singapore, one of your target locations');
  });
});

describe('diversify', () => {
  const items = [
    { id: 'a1', score: 90, industry: 'AI', kind: 'funding' },
    { id: 'a2', score: 89, industry: 'AI', kind: 'funding' },
    { id: 'a3', score: 88, industry: 'AI', kind: 'funding' },
    { id: 'h1', score: 80, industry: 'Healthcare', kind: 'expansion' },
    { id: 'f1', score: 79, industry: 'Fintech', kind: 'hiring' },
  ];
  it('spreads the top picks across industries and event kinds', () => {
    const top = diversify(items, 3, (x) => x);
    expect(top.map((x) => x.id)).toEqual(['a1', 'h1', 'f1']);
  });
  it('keeps order when everything differs and handles k > length', () => {
    const distinct = items.filter((x) => x.id !== 'a2' && x.id !== 'a3');
    expect(diversify(distinct, 10, (x) => x).map((x) => x.id)).toEqual(['a1', 'h1', 'f1']);
  });
});

describe('describeSignal / formatAgo', () => {
  it('describes signals plainly', () => {
    expect(describeSignal(signal())).toBe('Raised $57.5M Series B');
    expect(describeSignal(signal({ kind: 'launch', amount_usd: null, metadata: { batch: 'YC W25' } }))).toBe('Launched on Hacker News (YC W25)');
    expect(describeSignal(signal({ kind: 'funding', source: 'sec', amount_usd: null, metadata: {} }))).toBe('Filed a Form D for a private funding round');
    expect(describeSignal(signal({ kind: 'engineering', amount_usd: null, metadata: { stars: 1234 } }))).toBe('Released a new GitHub repo with 1,234 stars');
  });
  it('formats relative time', () => {
    expect(formatAgo(daysAgo(0.2), NOW)).toBe('today');
    expect(formatAgo(daysAgo(1.2), NOW)).toBe('yesterday');
    expect(formatAgo(daysAgo(3), NOW)).toBe('3 days ago');
    expect(formatAgo(daysAgo(21), NOW)).toBe('3 weeks ago');
  });
});

describe('personas over one shared pool', () => {
  const role = (title: string, department: string) => ({ title, department, isNew: true });
  const pool: Array<{ company: CompanyRow; signals: SignalRow[]; events: EventRow[]; jobs: JobsSummary | null }> = [
    {
      company: company({ id: 'harbour', slug: 'harbour', name: 'Harbour Bank', industry: 'Financial services', tags: [], description: 'Digital bank', location: '', hq_city: 'Singapore', hq_country: 'SG' }),
      signals: [],
      events: [event({ id: 'e-harbour', kind: 'expansion', location: 'Singapore', amount_usd: null, round: '', sources_count: 2, confidence: 0.85 })],
      jobs: jobs({ open: 6, new14d: 4, locations: ['Singapore'], roles: [role('Financial Analyst', 'Finance'), role('Accountant', 'Finance')] }),
    },
    {
      company: company({ id: 'northside', slug: 'northside', name: 'Northside Health', industry: 'Healthcare providers', tags: [], description: 'Primary care clinics', location: 'London, UK', hq_country: 'GB' }),
      signals: [],
      events: [event({ id: 'e-northside', kind: 'expansion', location: 'London', amount_usd: null, round: '' })],
      jobs: null,
    },
    {
      company: company({ id: 'lancedb', hq_country: 'US', hq_city: 'San Francisco' }),
      signals: [signal()],
      events: [],
      jobs: jobs({ open: 5, new14d: 3, remote: true, locations: ['Remote - US', 'San Francisco'], roles: [role('Backend Engineer (Rust)', 'Engineering')] }),
    },
    {
      company: company({ id: 'brightcart', slug: 'brightcart', name: 'Brightcart', industry: 'Consumer', tags: [], description: 'Grocery delivery app', location: 'Amsterdam', hq_country: 'NL' }),
      signals: [signal({ id: 's-bright', title: 'Brightcart raises $30M Series A', amount_usd: 30_000_000, metadata: { round: 'Series A' } })],
      events: [],
      jobs: jobs({ open: 4, new14d: 2, locations: ['Amsterdam'], roles: [role('Growth Marketing Manager', 'Marketing')] }),
    },
    {
      company: company({ id: 'coinvault', slug: 'coinvault', name: 'CoinVault', industry: 'Crypto', tags: [], description: 'Crypto custody', location: 'Singapore', hq_country: 'SG' }),
      signals: [signal({ id: 's-coin', title: 'CoinVault raises $40M' })],
      events: [],
      jobs: null,
    },
    {
      company: company({ id: 'mystery', slug: 'mystery', name: 'Mystery Capital', industry: 'Financial services', tags: [], description: 'Asset manager', location: '', hq_country: '' }),
      signals: [signal({ id: 's-mystery', title: 'Mystery Capital raises $25M' })],
      events: [],
      jobs: null,
    },
    {
      company: company({ id: 'parisdb', slug: 'parisdb', name: 'Paris DB', location: 'Paris, France', hq_country: 'FR' }),
      signals: [signal({ id: 's-paris', title: 'Paris DB raises $20M' })],
      events: [],
      jobs: null,
    },
    {
      company: company({ id: 'berlinsnacks', slug: 'berlinsnacks', name: 'Berlin Snacks', industry: 'Consumer', tags: [], description: 'Snack subscription', location: 'Berlin', hq_country: 'DE' }),
      signals: [signal({ id: 's-berlin', kind: 'launch', title: 'Berlin Snacks launches nationwide', amount_usd: null, metadata: {} })],
      events: [],
      jobs: null,
    },
  ];

  const rank = (profile: ScoreProfile) =>
    pool
      .map((p) => ({ id: p.company.id, r: scoreCompany({ profile, ...p, now: NOW }) }))
      .filter((x): x is { id: string; r: NonNullable<typeof x.r> } => x.r !== null)
      .sort((a, b) => b.r.score - a.r.score)
      .map((x) => ({ id: x.id, score: x.r.score, locationUnknown: x.r.locationUnknown }));

  it('Singapore finance analyst', () => {
    const ranked = rank(sgFinance);
    expect(ranked[0].id).toBe('harbour');
    expect(ranked.map((x) => x.id)).not.toContain('coinvault');
    expect(ranked.map((x) => x.id)).not.toContain('lancedb');
    expect(ranked.find((x) => x.id === 'mystery')?.locationUnknown).toBe(true);
  });

  it('London nurse', () => {
    const ranked = rank(londonNurse);
    expect(ranked[0].id).toBe('northside');
    expect(ranked.map((x) => x.id).sort()).toEqual(['mystery', 'northside']);
  });

  it('remote-only engineer', () => {
    const ranked = rank(remoteEngineer);
    expect(ranked[0].id).toBe('lancedb');
    expect(ranked.map((x) => x.id)).not.toContain('parisdb');
  });

  it('relocating EU marketer with work authorisation', () => {
    const ranked = rank(euMarketer);
    expect(['brightcart', 'berlinsnacks']).toContain(ranked[0].id);
    expect(ranked.slice(0, 2).map((x) => x.id).sort()).toEqual(['berlinsnacks', 'brightcart']);
    expect(ranked.map((x) => x.id)).not.toContain('northside'); // GB is not in the authorised list
  });
});

describe('hiring posts that name their roles', () => {
  const post = signal({
    kind: 'hiring',
    source: 'hn_hiring',
    amount_usd: null,
    title: 'Opendoor is hiring: Software Engineer (all levels)',
    metadata: { roles: ['Software Engineer (all levels)'] },
  });
  const roleReason = (p: ScoreProfile) =>
    scoreCompany({ profile: p, company: company({ industry: '', location: '', hq_country: '', hq_city: '' }), signals: [post], now: NOW })?.reasons.find((r) => r.kind === 'role');

  it('counts for the kind of work they name', () => {
    expect(roleReason(remoteEngineer)).toBeDefined();
  });

  it('does not count for other kinds of work', () => {
    expect(roleReason({ ...sgFinance, remote_ok: true })).toBeUndefined();
  });

  it('treats a post with no named roles as weak evidence for non-technical work', () => {
    const generic = signal({ kind: 'hiring', source: 'hn_hiring', amount_usd: null, title: 'Quiet Computing is hiring', metadata: {} });
    const reasonFor = (p: ScoreProfile) =>
      scoreCompany({ profile: p, company: company({ industry: '', location: '', hq_country: '', hq_city: '' }), signals: [generic], now: NOW })?.reasons.find((r) => r.kind === 'role');
    expect(reasonFor(remoteEngineer)).toBeDefined();
    expect(reasonFor({ ...sgFinance, remote_ok: true })).toBeUndefined();
  });
});

describe('strict location preferences', () => {
  it('ranks unknown-location companies well below confirmed local ones when remote and relocation are off', () => {
    const strict = { ...sgFinance, remote_ok: false, willing_to_relocate: false };
    const local = scoreCompany({ profile: strict, company: company({ industry: 'Financial services', location: 'Singapore', hq_city: 'Singapore', hq_country: 'SG' }), signals: [signal()], now: NOW })!;
    const unknown = scoreCompany({ profile: strict, company: company({ industry: 'Financial services', location: '', hq_country: '', hq_city: '' }), signals: [signal()], now: NOW })!;
    expect(unknown.locationUnknown).toBe(true);
    expect(local.score - unknown.score).toBeGreaterThanOrEqual(15);
  });
});

describe('tidyReasons', () => {
  it('says an event once and rewrites the repeats', () => {
    const out = tidyReasons([
      { kind: 'role', label: 'Opening an office in Singapore, which usually means local operations hires', weight: 15 },
      { kind: 'hiring', label: 'Opening an office in Singapore', weight: 12 },
      { kind: 'location', label: 'Opening an office in Singapore, one of your target locations', weight: 10 },
      { kind: 'timing', label: 'Opening an office in Singapore today', weight: 9 },
      { kind: 'industry', label: 'Works in Fintech, one of your target industries', weight: 8 },
    ]);
    expect(out.map((r) => r.label)).toEqual([
      'Opening an office in Singapore, which usually means local operations hires',
      'In Singapore, one of your target locations',
      'Announced today',
      'Works in Fintech, one of your target industries',
    ]);
  });
});
