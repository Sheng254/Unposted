import { describe, expect, it } from 'vitest';
import {
  corroborationBonus,
  eventConfidence,
  extractionConfidence,
  isReputableOutlet,
  signalConfidence,
  sourceReliability,
} from './confidence';

describe('source reliability', () => {
  it('uses per-source defaults', () => {
    expect(sourceReliability('sec')).toBe(0.95);
    expect(sourceReliability('ats')).toBe(0.95);
    expect(sourceReliability('hn_hiring')).toBe(0.9);
    expect(sourceReliability('news')).toBe(0.7);
    expect(sourceReliability('hackernews')).toBe(0.7);
    expect(sourceReliability('github')).toBe(0.6);
  });
  it('raises news from reputable outlets and honours an explicit value', () => {
    expect(sourceReliability('news', 'TechCrunch')).toBe(0.85);
    expect(sourceReliability('news', 'The Straits Times')).toBe(0.85);
    expect(sourceReliability('news', 'Some Blog')).toBe(0.7);
    expect(sourceReliability('news', 'TechCrunch', 0.5)).toBe(0.5);
  });
  it('matches outlets on word boundaries', () => {
    expect(isReputableOutlet('Reuters UK')).toBe(true);
    expect(isReputableOutlet('Statesman Journal')).toBe(false);
    expect(isReputableOutlet('')).toBe(false);
  });
});

describe('confidence', () => {
  it('scales corroboration from 0.8 to 1.0', () => {
    expect(corroborationBonus(1)).toBe(0.8);
    expect(corroborationBonus(2)).toBeCloseTo(0.9);
    expect(corroborationBonus(3)).toBe(1);
    expect(corroborationBonus(10)).toBe(1);
    expect(corroborationBonus(0)).toBe(0.8);
  });
  it('defaults extraction confidence by method', () => {
    expect(extractionConfidence('structured')).toBe(1);
    expect(extractionConfidence('rules')).toBe(0.85);
    expect(extractionConfidence('llm')).toBe(0.75);
    expect(extractionConfidence('llm', 0.4)).toBe(0.4);
    expect(extractionConfidence('rules', 3)).toBe(1);
  });
  it('multiplies the three factors', () => {
    expect(signalConfidence({ reliability: 0.7, extraction: 0.9, distinctSources: 1 })).toBe(0.5);
    expect(signalConfidence({ reliability: 0.95, extraction: 1, distinctSources: 3 })).toBe(0.95);
  });
  it('rises with corroboration for events', () => {
    const members = [{ reliability: 0.7, extraction: 0.9 }, { reliability: 0.85, extraction: 0.9 }];
    expect(eventConfidence(members, 1)).toBeLessThan(eventConfidence(members, 3));
    expect(eventConfidence([], 3)).toBe(0);
  });
});
