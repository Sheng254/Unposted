import { describe, expect, it } from 'vitest';
import { amountsCompatible, distinctReporters, eventKey, planEvents, type ClusterSignal } from './cluster';

const day = (d: number) => new Date(Date.UTC(2026, 11, 1) + d * 86_400_000).toISOString();

function sig(over: Partial<ClusterSignal> = {}): ClusterSignal {
  return { companyId: 'c1', kind: 'funding', publishedAt: day(0), amountUsd: 50_000_000, round: 'Series B', ...over };
}

describe('planEvents', () => {
  it('folds three outlets reporting the same raise into one event', () => {
    const plan = planEvents([sig(), sig({ publishedAt: day(1), amountUsd: 52_000_000 }), sig({ publishedAt: day(2), amountUsd: null })], []);
    expect(plan.created).toHaveLength(1);
    expect(plan.created[0].members).toEqual([0, 1, 2]);
    expect(plan.assignments.every((a) => a.event === 'new' && a.index === 0)).toBe(true);
  });

  it('keeps different amounts, rounds, kinds, companies and windows apart', () => {
    const plan = planEvents(
      [
        sig(),
        sig({ amountUsd: 80_000_000 }), // > 15% apart
        sig({ round: 'Series C', amountUsd: null }), // different round
        sig({ kind: 'launch', amountUsd: null, round: null }),
        sig({ companyId: 'c2' }),
        sig({ publishedAt: day(9) }), // outside 7 days
      ],
      [],
    );
    expect(plan.created).toHaveLength(6);
  });

  it('ignores amounts for non-funding kinds', () => {
    const plan = planEvents([sig({ kind: 'hiring', amountUsd: null }), sig({ kind: 'hiring', amountUsd: 1, publishedAt: day(3) })], []);
    expect(plan.created).toHaveLength(1);
  });

  it('attaches to an existing event within the window', () => {
    const plan = planEvents([sig({ publishedAt: day(3) }), sig({ publishedAt: day(20) })], [
      { id: 'e1', companyId: 'c1', kind: 'funding', firstSeenAt: day(0), lastSeenAt: day(0), amountUsd: 49_000_000, round: null },
    ]);
    expect(plan.assignments[0]).toEqual({ event: 'existing', id: 'e1' });
    expect(plan.assignments[1]).toEqual({ event: 'new', index: 0 });
  });

  it('handles out-of-order input by anchoring on the earliest report', () => {
    const plan = planEvents([sig({ publishedAt: day(6) }), sig({ publishedAt: day(0) }), sig({ publishedAt: day(3) })], []);
    expect(plan.created).toHaveLength(1);
    expect(plan.created[0].members[0]).toBe(1);
  });
});

describe('helpers', () => {
  it('compares amounts within ±15%', () => {
    expect(amountsCompatible(100, 114)).toBe(true);
    expect(amountsCompatible(100, 120)).toBe(false);
    expect(amountsCompatible(null, 5)).toBe(true);
  });
  it('counts distinct outlets, falling back to the source', () => {
    expect(
      distinctReporters([
        { source: 'news', outlet: 'TechCrunch' },
        { source: 'news', outlet: 'techcrunch' },
        { source: 'news', outlet: 'Reuters' },
        { source: 'hackernews', outlet: '' },
        { source: 'hackernews' },
      ]),
    ).toBe(3);
  });
  it('builds a stable event key', () => {
    expect(eventKey(sig())).toBe(eventKey(sig({ amountUsd: 50_500_000 })));
    expect(eventKey(sig())).not.toBe(eventKey(sig({ kind: 'launch' })));
  });
});
