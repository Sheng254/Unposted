import { describe, expect, it } from 'vitest';
import {
  activityBand,
  clusterBootstrap,
  collapseOccurrences,
  controlAnchors,
  halfMonth,
  makeAnchor,
  mhRateRatio,
  mhRiskRatio,
  rng,
  toDay,
  treatedAnchors,
  verdict,
  type Anchor,
  type StudyCompany,
} from './lift';

const d = (iso: string) => toDay(`${iso}T00:00:00Z`);
const anchor = (companyId: string, treated: boolean, y: number, stratum = 's'): Anchor => ({ companyId, day: 0, treated, stratum, y });

describe('collapseOccurrences', () => {
  it('keeps the first of a same-kind run within 14 days and splits later ones', () => {
    const out = collapseOccurrences([
      { companyId: 'a', kind: 'funding', day: d('2026-04-10') },
      { companyId: 'a', kind: 'funding', day: d('2026-04-01') },
      { companyId: 'a', kind: 'funding', day: d('2026-04-20') },
      { companyId: 'a', kind: 'funding', day: d('2026-06-01') },
      { companyId: 'a', kind: 'launch', day: d('2026-04-02') },
    ]);
    expect(out.map((o) => `${o.kind}@${o.day - d('2026-04-01')}`)).toEqual(['funding@0', 'launch@1', 'funding@61']);
  });
});

describe('strata', () => {
  it('bands prior activity and splits months in halves', () => {
    expect([0, 1, 2, 3, 9, 10, 50].map(activityBand)).toEqual(['0', '1-2', '1-2', '3-9', '3-9', '10+', '10+']);
    expect(halfMonth(d('2026-03-15'))).toBe('2026-03a');
    expect(halfMonth(d('2026-03-16'))).toBe('2026-03b');
  });
});

describe('anchors', () => {
  const company: StudyCompany = {
    id: 'c',
    postings: [
      { day: d('2026-02-20') },
      { day: d('2026-04-05'), country: 'SG' },
      { day: d('2026-04-20'), country: 'US' },
      { day: d('2026-06-10') },
    ],
  };

  it('counts postings strictly after the anchor and within the window, and per country', () => {
    const a = makeAnchor(company, d('2026-04-01'), true, 60, 'SG');
    expect(a.y).toBe(2);
    expect(a.yCountry).toBe(1);
    expect(a.stratum).toBe('2026-04a|1-2');
    expect(makeAnchor(company, d('2026-04-05'), true, 60).y).toBe(1);
  });

  it('places controls on the 1st and 15th, skipping dates near a signal or past the fetch date', () => {
    const opts = { window: 60, start: d('2026-03-01'), fetchedDay: d('2026-07-01') };
    const days = controlAnchors(company, [d('2026-04-20')], opts).map((a) => a.day);
    // 60 days quiet before, and no signal inside the window, rules out 2026-03-01 to 2026-06-15 except where the
    // signal is more than 60 days back: none qualify before the fetch-date limit (anchor + 60 <= 2026-07-01).
    expect(days.every((x) => x + 60 <= opts.fetchedDay)).toBe(true);
    expect(days).toEqual([]);
    const free = controlAnchors(company, [], opts).map((a) => a.day);
    expect(free).toEqual([d('2026-03-01'), d('2026-03-15'), d('2026-04-01'), d('2026-04-15'), d('2026-05-01')]);
  });

  it('drops treated anchors whose window has not passed and shifts placebo anchors back', () => {
    const opts = { window: 60, start: d('2026-03-01'), fetchedDay: d('2026-07-01') };
    const occ = [
      { companyId: 'c', kind: 'funding', day: d('2026-04-01') },
      { companyId: 'c', kind: 'funding', day: d('2026-06-01') },
    ];
    expect(treatedAnchors(company, occ, opts).map((a) => a.day)).toEqual([d('2026-04-01')]);
    const placebo = treatedAnchors(company, occ.slice(0, 1), { ...opts, start: d('2025-12-01') }, 90);
    expect(placebo.map((a) => a.day)).toEqual([d('2026-04-01') - 90]);
  });
});

describe('Mantel-Haenszel', () => {
  it('returns 1 when both groups post at the same rate in every stratum', () => {
    const anchors = [anchor('a', true, 2, 'x'), anchor('b', false, 2, 'x'), anchor('c', true, 10, 'y'), anchor('d', false, 10, 'y')];
    expect(mhRateRatio(anchors)).toBeCloseTo(1);
    expect(mhRiskRatio(anchors)).toBeCloseTo(1);
  });

  it('removes confounding by stratum that a crude ratio would show', () => {
    // Treated anchors sit mostly in the busy stratum; within each stratum they post exactly as much as controls.
    const anchors = [
      ...Array.from({ length: 9 }, (_, i) => anchor(`t${i}`, true, 10, 'busy')),
      anchor('t9', true, 1, 'quiet'),
      anchor('c0', false, 10, 'busy'),
      ...Array.from({ length: 9 }, (_, i) => anchor(`c${i + 1}`, false, 1, 'quiet')),
    ];
    const crude = (91 / 10) / (19 / 10);
    expect(crude).toBeGreaterThan(4);
    expect(mhRateRatio(anchors)).toBeCloseTo(1);
  });

  it('measures a real difference and ignores strata with one group only', () => {
    const anchors = [anchor('a', true, 6, 'x'), anchor('b', false, 3, 'x'), anchor('c', true, 100, 'z')];
    expect(mhRateRatio(anchors)).toBeCloseTo(2);
    expect(mhRiskRatio([anchor('a', true, 1), anchor('b', false, 0), anchor('c', false, 1)])).toBeCloseTo(2);
  });

  it('is undefined when controls post nothing', () => {
    expect(mhRateRatio([anchor('a', true, 3), anchor('b', false, 0)])).toBeNull();
  });
});

describe('cluster bootstrap', () => {
  it('is reproducible and brackets the estimate', () => {
    const r = rng(7);
    const anchors: Anchor[] = [];
    for (let i = 0; i < 60; i++) anchors.push(anchor(`co${i}`, i % 2 === 0, Math.floor(r() * 6) + (i % 2 === 0 ? 2 : 0), `s${i % 3}`));
    const a = clusterBootstrap(anchors, { type: 'rate' }, 300);
    const b = clusterBootstrap(anchors, { type: 'rate' }, 300);
    expect(a).toEqual(b);
    expect(a.low!).toBeLessThan(a.estimate!);
    expect(a.high!).toBeGreaterThan(a.estimate!);
    expect(a.low!).toBeGreaterThan(1);
  });
});

describe('verdict', () => {
  const iv = (estimate: number, low: number, high: number) => ({ estimate, low, high });
  it('applies the protocol rules', () => {
    expect(verdict(10, iv(3, 2, 4), iv(1, 0.8, 1.2))).toBe('not_enough_data');
    expect(verdict(40, iv(1.6, 1.2, 2), iv(1, 0.8, 1.2))).toBe('supported');
    expect(verdict(40, iv(1.6, 1.2, 2), iv(1.8, 1.4, 2.2))).toBe('unclear');
    expect(verdict(40, iv(1.05, 0.8, 1.3), iv(1, 0.8, 1.2))).toBe('not_supported');
    expect(verdict(40, iv(1.3, 0.9, 1.7), iv(1, 0.8, 1.2))).toBe('unclear');
  });
});
