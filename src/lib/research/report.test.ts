import { describe, expect, it } from 'vitest';
import { rng, toDay, type StudyCompany, type StudyOccurrence } from './lift';
import { POOLED, runStudy } from './report';

const d = (iso: string) => toDay(`${iso}T00:00:00Z`);
const START = d('2026-03-01');
const FETCHED = d('2026-12-04');

/** Companies post at a steady base rate; after a funding headline they post `boost` times as often for 60 days. */
function world(boost: number, seed = 1) {
  const rand = rng(seed);
  const companies: StudyCompany[] = [];
  const occurrences: StudyOccurrence[] = [];
  for (let i = 0; i < 160; i++) {
    const id = `co${i}`;
    const base = 0.02 + rand() * 0.1; // postings per day
    const funded = i < 80 ? START + 10 + Math.floor(rand() * 180) : null;
    if (funded !== null) occurrences.push({ companyId: id, kind: 'funding', day: funded });
    const postings = [];
    for (let day = START - 200; day < FETCHED; day++) {
      const rate = funded !== null && day > funded && day <= funded + 60 ? base * boost : base;
      if (rand() < rate) postings.push({ day });
    }
    companies.push({ id, postings });
  }
  return { companies, occurrences, fetchedDay: FETCHED, startDay: START, resamples: 300 };
}

describe('runStudy', () => {
  it('recovers a real lift and calls it supported', () => {
    const report = runStudy(world(2));
    const funding = report.kinds.find((k) => k.kind === 'funding')!;
    expect(funding.treated_anchors).toBeGreaterThanOrEqual(30);
    expect(funding.rate_60.estimate!).toBeGreaterThan(1.5);
    expect(funding.rate_60.estimate!).toBeLessThan(2.6);
    expect(funding.rate_60.low!).toBeGreaterThan(1);
    expect(funding.placebo_rate_60.low!).toBeLessThanOrEqual(1.2);
    expect(funding.verdict).toBe('supported');
    expect(report.kinds.find((k) => k.kind === POOLED)!.treated_anchors).toBe(funding.treated_anchors);
  });

  it('finds no lift when there is none', () => {
    const funding = runStudy(world(1, 2)).kinds.find((k) => k.kind === 'funding')!;
    expect(funding.rate_60.low!).toBeLessThan(1);
    expect(funding.rate_60.high!).toBeGreaterThan(1);
    expect(funding.verdict).not.toBe('supported');
  });

  it('measures country-specific growth after an expansion headline', () => {
    const companies: StudyCompany[] = [];
    const occurrences: StudyOccurrence[] = [];
    for (let i = 0; i < 80; i++) {
      const id = `x${i}`;
      const opened = i < 40 ? START + 30 + i : null;
      if (opened !== null) occurrences.push({ companyId: id, kind: 'expansion', day: opened, country: 'SG' });
      const postings = [];
      for (let day = START - 100; day < FETCHED; day += 5) postings.push({ day, country: 'US' });
      if (opened !== null) for (let day = opened + 3; day <= opened + 60; day += 10) postings.push({ day, country: 'SG' });
      for (let day = START; day < FETCHED; day += 60) postings.push({ day: day + 1, country: 'SG' });
      companies.push({ id, postings });
    }
    const report = runStudy({ companies, occurrences, fetchedDay: FETCHED, startDay: START, resamples: 200 });
    expect(report.expansion_country.treated_anchors).toBe(40);
    expect(report.expansion_country.rate_60.estimate!).toBeGreaterThan(2);
    expect(report.expansion_country.rate_60.low!).toBeGreaterThan(1);
    expect(report.expansion_country.countries).toEqual(['SG']);
  });
});
