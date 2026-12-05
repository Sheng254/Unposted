import { describe, expect, it } from 'vitest';
import { formatLift, formatShare, readBacktest, readCoverage, weeksOfHistoryNeeded } from './report';

const group = (n: number, hiring_rate: number | null, lift: number | null, insufficient_data: boolean) => ({
  n,
  hiring_rate,
  avg_new_roles: null,
  lift,
  insufficient_data,
});

describe('readBacktest', () => {
  it('reads per-kind stats from the preferred window with the matching control rate', () => {
    const report = {
      insufficient_data: false,
      coverage: { companies_with_snapshots: 42 },
      control: { d30: group(50, 0.1, null, false), d60: group(40, 0.2, null, false), d90: group(0, null, null, true) },
      by_kind: {
        funding: { d30: group(12, 0.3, 3, false), d60: group(10, 0.5, 2.5, false), d90: group(0, null, null, true) },
        launch: { d30: group(2, 0.5, null, true), d60: group(1, 1, null, true), d90: group(0, null, null, true) },
      },
    };
    const bt = readBacktest(report);
    expect(bt.insufficient).toBe(false);
    expect(bt.companiesWithSnapshots).toBe(42);
    expect(bt.kinds[0]).toEqual({
      kind: 'funding',
      windowDays: 60,
      n: 10,
      hiringRate: 0.5,
      controlRate: 0.2,
      lift: 2.5,
      insufficient: false,
    });
    expect(bt.kinds[1]).toMatchObject({ kind: 'launch', windowDays: 30, insufficient: true });
  });

  it('reads feedback precision per source, skipping unrated sources', () => {
    const bt = readBacktest({
      feedback_precision: [
        { source: 'news', positive: 2, negative: 1, precision: 0.667 },
        { source: 'sec', positive: 0, negative: 0, precision: null },
      ],
    });
    expect(bt.feedback).toEqual([{ source: 'news', positive: 2, negative: 1, precision: 0.667 }]);
  });

  it('treats an empty or malformed report as insufficient', () => {
    expect(readBacktest(null)).toEqual({ insufficient: true, companiesWithSnapshots: null, kinds: [], feedback: [] });
    expect(readBacktest({ by_kind: 'nope' }).insufficient).toBe(true);
  });
});

describe('readCoverage', () => {
  it('accepts fractions or percentages and never invents missing values', () => {
    const c = readCoverage({
      location_known: 0.62,
      industry_known_pct: 91,
      sources: [{ source: 'news', ok: true, found: 10, inserted: 3 }],
      by_country: { US: { companies: 5 }, SG: { companies: 9 } },
    });
    expect(c.locationKnown).toBeCloseTo(0.62);
    expect(c.industryKnown).toBeCloseTo(0.91);
    expect(c.nonUs).toBeNull();
    expect(c.sources).toEqual([{ source: 'news', ok: true, lastRunAt: null, found: 10, inserted: 3, error: null }]);
    expect(c.byCountry.map((x) => x.country)).toEqual(['SG', 'US']);
  });
});

describe('weeksOfHistoryNeeded', () => {
  const now = new Date('2026-12-04T12:00:00Z');
  it('counts the weeks left until a 30-day window exists', () => {
    expect(weeksOfHistoryNeeded(null, now)).toBe(5);
    expect(weeksOfHistoryNeeded('2026-12-01', now)).toBe(4);
    expect(weeksOfHistoryNeeded('2026-10-01', now)).toBe(0);
  });
});

describe('formatting', () => {
  it('formats shares and lift plainly', () => {
    expect(formatShare(0.25)).toBe('25%');
    expect(formatShare(0.004)).toBe('0.4%');
    expect(formatShare(null)).toBe('Not measured');
    expect(formatLift(2.345)).toBe('2.3×');
  });
});
