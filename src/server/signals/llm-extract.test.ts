import { describe, expect, it } from 'vitest';
import { supportedKind, validateLlmItem } from './llm-extract';

const headline = { id: '1', title: 'Singapore-based Rho Capital raises $20M Series A; CEO Mei Tan says it will hire', source: 'news' as const };

describe('validateLlmItem', () => {
  it('keeps only what the text supports', () => {
    const r = validateLlmItem(
      {
        id: '1', company: 'Rho Capital', is_operating_company: true, kind: 'funding', amount_usd: 99, round: 'Seed',
        hq_city: 'Singapore', hq_country: 'SG', industry: 'fintech',
        people: [{ name: 'Mei Tan', title: 'CEO' }, { name: 'John Invented', title: 'CTO' }, { name: 'Mei', title: '' }], confidence: 90,
      },
      headline,
    );
    expect(r).toMatchObject({
      company: 'Rho Capital', isOperatingCompany: true, kind: 'funding', amountUsd: 20_000_000, round: 'Series A',
      hqCountry: 'SG', hqCity: 'Singapore', industry: 'Fintech', people: [{ name: 'Mei Tan', title: 'CEO' }], confidence: 0.9,
    });
  });

  it('drops an invented company, location or kind', () => {
    const r = validateLlmItem(
      { id: '1', company: 'Acme', is_operating_company: true, kind: 'party', amount_usd: null, round: '', hq_city: 'Paris', hq_country: 'FR', industry: 'Other', people: [], confidence: null },
      headline,
    );
    expect(r).toMatchObject({ company: '', isOperatingCompany: false, kind: null, hqCountry: '', hqCity: '', industry: '', confidence: 0.7 });
  });
});

describe('supportedKind', () => {
  // False alarms from the hand-labelled headline check (research/headline-eval).
  it('needs a place for an expansion', () => {
    expect(supportedKind('expansion', 'Censys Expands Its Internet Map to Include DNS Intelligence')).toBeNull();
    expect(supportedKind('expansion', 'Blackbird Health Opens Pennsylvania Location')).toBe('expansion');
  });

  it('needs a hiring verb for a leadership change', () => {
    expect(supportedKind('leadership', 'Fran Loftus, Chief Experience Officer, EliseAI – Interview Series')).toBeNull();
    expect(supportedKind('leadership', 'Ketan Khatri Joins Baseten as Head of Compute Supply Operations')).toBe('leadership');
  });

  it('leaves other kinds alone', () => {
    expect(supportedKind('funding', 'Grafana Labs in Talk to Raise at $9 Billion Valuation')).toBe('funding');
  });
});
