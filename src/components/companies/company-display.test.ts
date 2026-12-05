import { describe, expect, it } from 'vitest';
import type { SignalRow } from '@/lib/database.types';
import { companyLocation, confidenceLevel, groupSignalsByEvent, linkedInPersonSearch, companyLocationLabel, sortJobsForUser, placeForUser, rolesForUser } from './company-display';

function signal(id: string, published_at: string, event_id: string | null, confidence = 0.5): SignalRow {
  return {
    id,
    company_id: 'c',
    source: 'news',
    kind: 'funding',
    title: id,
    url: `https://example.com/${id}`,
    summary: '',
    amount_usd: null,
    strength: 0.5,
    published_at,
    metadata: {},
    event_id,
    confidence,
    extraction: 'rules',
    country: '',
    outlet: '',
    created_at: published_at,
  };
}

const event = (id: string, sources_count: number, confidence: number) => ({
  id,
  kind: 'funding' as const,
  title: id,
  amount_usd: null,
  sources_count,
  confidence,
  first_seen_at: '2026-11-01T00:00:00.000Z',
});

describe('companyLocation', () => {
  it('prefers structured city and country, then the older text field', () => {
    expect(companyLocation({ hq_city: 'Berlin', hq_country: 'DE', location: '' })).toBe('Berlin, Germany');
    expect(companyLocation({ hq_city: 'Singapore', hq_country: 'SG', location: '' })).toBe('Singapore');
    expect(companyLocation({ hq_city: '', hq_country: 'SG', location: '' })).toBe('Singapore');
    expect(companyLocation({ hq_city: '', hq_country: '', location: 'Austin, TX' })).toBe('Austin, TX');
    expect(companyLocation({ hq_city: '', hq_country: '', location: '' })).toBe('');
  });
});

describe('confidenceLevel', () => {
  it('uses the High / Medium / Unconfirmed thresholds', () => {
    expect(confidenceLevel(0.75)).toBe('high');
    expect(confidenceLevel(0.74)).toBe('medium');
    expect(confidenceLevel(0.5)).toBe('medium');
    expect(confidenceLevel(0.49)).toBe('unconfirmed');
  });
});

describe('groupSignalsByEvent', () => {
  it('collapses signals of one event and keeps the rest separate, newest first', () => {
    const groups = groupSignalsByEvent(
      [
        signal('a', '2026-11-03T00:00:00.000Z', 'e1'),
        signal('b', '2026-11-02T00:00:00.000Z', 'e1'),
        signal('c', '2026-11-04T00:00:00.000Z', null, 0.4),
        signal('d', '2026-11-01T00:00:00.000Z', 'missing'),
      ],
      [event('e1', 3, 0.85)],
    );
    expect(groups.map((g) => g.signals.map((s) => s.id))).toEqual([['c'], ['a', 'b'], ['d']]);
    expect(groups[1]).toMatchObject({ sourcesCount: 3, confidence: 0.85 });
    expect(groups[0]).toMatchObject({ event: null, sourcesCount: 1, confidence: 0.4 });
  });

  it('never reports fewer sources than the signals shown', () => {
    const groups = groupSignalsByEvent(
      [signal('a', '2026-11-03T00:00:00.000Z', 'e1'), signal('b', '2026-11-02T00:00:00.000Z', 'e1')],
      [event('e1', 1, 0.5)],
    );
    expect(groups[0].sourcesCount).toBe(2);
  });
});

describe('linkedInPersonSearch', () => {
  it('encodes the name and company', () => {
    expect(linkedInPersonSearch('Ana Díaz', 'Acme & Co')).toBe(
      'https://www.linkedin.com/search/results/people/?keywords=Ana%20D%C3%ADaz%20Acme%20%26%20Co',
    );
  });
});

describe('companyLocationLabel', () => {
  const base = { hq_city: 'Austin', hq_country: 'US', location: '' };
  it('says where most roles are when the location came from a job board', () => {
    expect(companyLocationLabel({ ...base, location_source: 'ats' })).toBe('Most roles in Austin, United States');
  });
  it('shows a stated location as is', () => {
    expect(companyLocationLabel({ ...base, location_source: 'article' })).toBe('Austin, United States');
  });
});

describe('sortJobsForUser', () => {
  const jobs = [
    { id: 'a', location: 'Houston, TX', remote: false },
    { id: 'b', location: 'Remote, APAC', remote: true },
    { id: 'c', location: 'Singapore', remote: false },
  ];
  it('puts roles in the user’s places first, then remote when allowed', () => {
    expect(sortJobsForUser(jobs, ['Singapore'], true).map((j) => j.id)).toEqual(['c', 'b', 'a']);
    expect(sortJobsForUser(jobs, ['Singapore'], false).map((j) => j.id)).toEqual(['c', 'a', 'b']);
  });
});

describe('placeForUser', () => {
  it('prefers a new office in the user’s place, then roles there', () => {
    expect(placeForUser([{ kind: 'expansion', location: 'Singapore' }], [{ location: 'Houston, TX' }], ['Singapore'])).toBe('New office in Singapore');
    expect(placeForUser([], [{ location: 'Singapore, SG' }], ['Singapore'])).toBe('Roles in Singapore');
    expect(placeForUser([], [{ location: 'Houston, TX' }], ['Singapore'])).toBe('');
  });
});

describe('rolesForUser', () => {
  const jobs = [
    { id: 'a', location: 'Houston, TX', remote: false },
    { id: 'b', location: 'Singapore', remote: false },
  ];
  it('hides roles elsewhere for someone who will only work locally', () => {
    expect(rolesForUser(jobs, ['Singapore'], { remoteOk: false, strict: true })).toEqual({ shown: [jobs[1]], hidden: 1 });
  });
  it('keeps everything, local first, for someone flexible', () => {
    expect(rolesForUser(jobs, ['Singapore'], { remoteOk: true, strict: false }).shown.map((j) => j.id)).toEqual(['b', 'a']);
  });
});
