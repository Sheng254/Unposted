import { describe, expect, it } from 'vitest';
import { companyKey, planCompanyMerges, type CompanyForMerge } from './dedupe';

const c = (id: string, name: string, extra: Partial<CompanyForMerge> = {}): CompanyForMerge => ({
  id,
  name,
  slug: name.toLowerCase().replace(/[^a-z0-9]/g, ''),
  domain: null,
  signalCount: 1,
  createdAt: '2026-12-01T00:00:00.000Z',
  ...extra,
});

describe('companyKey', () => {
  it.each([
    ['Askel Healthcare', 'askel'],
    ['Askel', 'askel'],
    ['Method Security', 'method'],
    ['Oxide Computer', 'oxide'],
    ['Mistral AI', 'mistral'],
    ['Discovery Loop', 'discoveryloop'],
    ['Health Labs', 'health'],
    ['Box AI', 'boxai'],
    ['Anthropic, Inc.', 'anthropic'],
  ])('%s → %s', (name, key) => {
    expect(companyKey(name)).toBe(key);
  });
});

describe('planCompanyMerges', () => {
  it('merges a bare name with its descriptive variant, keeping the most-signalled row and the longer name', () => {
    const plans = planCompanyMerges([c('a', 'Askel', { signalCount: 1 }), c('b', 'Askel Healthcare', { signalCount: 2 })]);
    expect(plans).toEqual([{ keeperId: 'b', mergeIds: ['a'], name: 'Askel Healthcare', slug: 'askel' }]);
  });

  it('leaves two descriptive variants apart when the bare name is absent', () => {
    expect(planCompanyMerges([c('a', 'Scale AI'), c('b', 'Scale Computing')])).toEqual([]);
  });

  it('merges descriptive variants that share a domain', () => {
    const plans = planCompanyMerges([
      c('a', 'Scale AI', { domain: 'scale.com' }),
      c('b', 'Scale Labs', { domain: 'scale.com', createdAt: '2026-11-01T00:00:00.000Z' }),
    ]);
    expect(plans[0]).toMatchObject({ keeperId: 'b', mergeIds: ['a'] });
  });

  it('never merges companies with different domains', () => {
    expect(planCompanyMerges([c('a', 'Method', { domain: 'method.fi' }), c('b', 'Method Security', { domain: 'methodsecurity.com' })])).toEqual([]);
  });

  it('merges when only one side has a domain', () => {
    expect(planCompanyMerges([c('a', 'Method'), c('b', 'Method Security', { domain: 'methodsecurity.com' })])).toHaveLength(1);
  });

  it('ignores unrelated companies and singletons', () => {
    expect(planCompanyMerges([c('a', 'LanceDB'), c('b', 'Kepler'), c('c', 'Peat')])).toEqual([]);
  });

  it('breaks ties by age so the plan is stable', () => {
    const plans = planCompanyMerges([
      c('new', 'Oxide', { createdAt: '2026-12-02T00:00:00.000Z' }),
      c('old', 'Oxide Computer', { createdAt: '2026-11-01T00:00:00.000Z' }),
    ]);
    expect(plans[0].keeperId).toBe('old');
  });
});
