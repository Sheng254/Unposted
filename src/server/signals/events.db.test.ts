import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { PGlite } from '@electric-sql/pglite';
import { openDatabase } from '@/server/db/client';
import type { CompanyRow, EventRow, SignalRow } from '@/lib/database.types';
import type { RawSignal } from './types';
import type { LlmExtraction, LlmHeadline } from './llm-extract';
import type { SourceDefinition } from './registry';
import { persistSignals, refineSignals, runIngest } from './ingest';
import { mergeDuplicateCompanies } from './merge';

let db: PGlite;

beforeAll(async () => {
  db = await openDatabase();
});
afterAll(async () => {
  await db.close();
});

const hoursAgo = (h: number) => new Date(Date.now() - h * 3600_000).toISOString();

function raw(over: Partial<RawSignal> & Pick<RawSignal, 'companyName' | 'url'>): RawSignal {
  return {
    source: 'news',
    kind: 'funding',
    title: `${over.companyName} raises $20M Series A`,
    summary: '',
    amountUsd: 20_000_000,
    publishedAt: hoursAgo(10),
    metadata: {},
    extraction: 'rules',
    ...over,
  };
}

async function company(slug: string): Promise<CompanyRow> {
  const { rows } = await db.query<CompanyRow>('select * from companies where slug = $1', [slug]);
  expect(rows).toHaveLength(1);
  return rows[0];
}

async function eventsOf(companyId: string): Promise<EventRow[]> {
  return (await db.query<EventRow>('select * from events where company_id = $1 order by first_seen_at', [companyId])).rows;
}

async function signalsOf(companyId: string): Promise<SignalRow[]> {
  return (await db.query<SignalRow>('select * from signals where company_id = $1 order by published_at', [companyId])).rows;
}

describe('events', () => {
  it('folds one raise reported by three outlets into one corroborated event', async () => {
    await persistSignals(
      [
        raw({ companyName: 'Northwind Health', url: 'https://tc.example/northwind', outlet: 'TechCrunch', publishedAt: hoursAgo(50) }),
        raw({ companyName: 'Northwind Health', url: 'https://reuters.example/northwind', outlet: 'Reuters', amountUsd: 21_000_000, publishedAt: hoursAgo(30) }),
        raw({ companyName: 'Northwind Health', url: 'https://st.example/northwind', outlet: 'The Straits Times', publishedAt: hoursAgo(5) }),
        raw({ companyName: 'Solo Robotics', url: 'https://tc.example/solo', outlet: 'TechCrunch' }),
      ],
      db,
    );
    const northwind = await company('northwindhealth');
    const [event, ...rest] = await eventsOf(northwind.id);
    expect(rest).toHaveLength(0);
    expect(event.kind).toBe('funding');
    expect(event.sources_count).toBe(3);
    expect(Number(event.amount_usd)).toBe(20_000_000);
    const spanHours = (new Date(event.last_seen_at).getTime() - new Date(event.first_seen_at).getTime()) / 3600_000;
    expect(spanHours).toBeCloseTo(45, 0);

    const signals = await signalsOf(northwind.id);
    expect(signals.every((s) => s.event_id === event.id)).toBe(true);

    const [solo] = await eventsOf((await company('solorobotics')).id);
    expect(solo.sources_count).toBe(1);
    // Same outlet reliability, but corroboration raises both the event and each report.
    expect(event.confidence).toBeGreaterThan(solo.confidence);
    const [soloSignal] = await signalsOf((await company('solorobotics')).id);
    expect(signals[0].confidence).toBeGreaterThan(soloSignal.confidence);
  });

  it('attaches a later report to the existing event, but not a different round or an old one', async () => {
    const northwind = await company('northwindhealth');
    await persistSignals(
      [
        raw({ companyName: 'Northwind Health', url: 'https://bloomberg.example/northwind', outlet: 'Bloomberg', publishedAt: hoursAgo(2) }),
        // Same outlet as an earlier report: no extra corroboration.
        raw({ companyName: 'Northwind Health', url: 'https://tc.example/northwind-2', outlet: 'TechCrunch', publishedAt: hoursAgo(1) }),
        // A much bigger amount in the same week is a different raise.
        raw({ companyName: 'Northwind Health', url: 'https://ft.example/northwind-b', outlet: 'FT', amountUsd: 90_000_000, title: 'Northwind Health raises $90M Series B' }),
        // A launch is a different kind of event.
        raw({ companyName: 'Northwind Health', url: 'https://hn.example/northwind', kind: 'launch', amountUsd: null, source: 'hackernews', outlet: 'Hacker News' }),
        // A raise 40 days earlier is its own event.
        raw({ companyName: 'Northwind Health', url: 'https://old.example/northwind', outlet: 'Axios', publishedAt: hoursAgo(24 * 40) }),
      ],
      db,
    );
    const events = await eventsOf(northwind.id);
    expect(events).toHaveLength(4);
    const main = events.find((e) => e.kind === 'funding' && Number(e.amount_usd) === 20_000_000 && e.sources_count > 1);
    expect(main?.sources_count).toBe(4);
    const members = (await signalsOf(northwind.id)).filter((s) => s.event_id === main?.id);
    expect(members).toHaveLength(5);
  });

  it('folds duplicate events when duplicate companies are merged', async () => {
    await persistSignals([raw({ companyName: 'Zentra Healthcare', url: 'https://a.example/zentra', outlet: 'Fierce Healthcare', amountUsd: 12_000_000 })], db);
    await persistSignals([raw({ companyName: 'Zentra', url: 'https://b.example/zentra', outlet: 'MedTech Dive', amountUsd: 12_000_000 })], db);
    const before = await db.query<{ n: number }>(`select count(*)::int as n from companies where slug in ('zentra', 'zentrahealthcare')`);
    expect(before.rows[0].n).toBe(2);

    await mergeDuplicateCompanies(db);
    const { rows } = await db.query<{ id: string }>(`select id from companies where slug in ('zentra', 'zentrahealthcare')`);
    expect(rows).toHaveLength(1);
    const events = await eventsOf(rows[0].id);
    expect(events).toHaveLength(1);
    expect(events[0].sources_count).toBe(2);
  });
});

describe('company location trust order', () => {
  it('only replaces a location with a more trusted source, and never from an office opening', async () => {
    const step = async (url: string, over: Partial<RawSignal>) => persistSignals([raw({ companyName: 'Trust Order Labs', url, ...over })], db);
    await step('https://loc.example/1', { companyCountry: 'DE', companyCity: 'Berlin', locationSource: 'llm' });
    let c = await company('trustorderlabs');
    expect([c.hq_country, c.hq_city, c.location_source]).toEqual(['DE', 'Berlin', 'llm']);
    expect(c.location).toBe('Berlin, Germany');

    await step('https://loc.example/2', { companyCountry: 'GB', companyCity: 'London', locationSource: 'article' });
    c = await company('trustorderlabs');
    expect([c.hq_country, c.location_source]).toEqual(['GB', 'article']);

    await step('https://loc.example/3', { companyCountry: 'FR', locationSource: 'website' });
    await step('https://loc.example/4', { companyCountry: 'SG', companyCity: 'Singapore', locationSource: 'ats', kind: 'expansion', amountUsd: null });
    c = await company('trustorderlabs');
    expect([c.hq_country, c.location_source]).toEqual(['GB', 'article']);

    await step('https://loc.example/5', { companyCountry: 'US', companyCity: 'Austin', locationSource: 'sec', extraction: 'structured', source: 'sec' });
    c = await company('trustorderlabs');
    expect([c.hq_country, c.hq_city, c.location_source]).toEqual(['US', 'Austin', 'sec']);

    // The office opening still records where the hiring happens, on the signal and the event.
    const expansion = (await signalsOf(c.id)).find((s) => s.kind === 'expansion');
    expect(expansion?.country).toBe('SG');
    const event = (await eventsOf(c.id)).find((e) => e.kind === 'expansion');
    expect(event?.location).toBe('Singapore');
  });

  it('fills industry from the source but never overwrites it', async () => {
    await persistSignals([raw({ companyName: 'Industria Health', url: 'https://ind.example/1', companyIndustry: 'hospitals' })], db);
    await persistSignals([raw({ companyName: 'Industria Health', url: 'https://ind.example/2', companyIndustry: 'Fintech' })], db);
    expect((await company('industriahealth')).industry).toBe('Healthcare providers');
  });
});

describe('people named in signals', () => {
  it('stores name and title from rules and keeps a known title', async () => {
    const { signals } = await refineSignals(
      [raw({ companyName: 'Lattice', url: 'https://people.example/1', kind: 'leadership', title: 'Lattice names Jane Smith as CTO', amountUsd: null })],
      null,
    );
    expect(signals[0].people).toEqual([{ name: 'Jane Smith', title: 'CTO' }]);
    const res = await persistSignals(signals, db);
    expect(res.people).toBe(1);

    await persistSignals(
      [raw({ companyName: 'Lattice', url: 'https://people.example/2', kind: 'leadership', amountUsd: null, people: [{ name: 'Jane Smith', title: 'CEO' }, { name: 'Omar Haddad', title: 'Founder' }] })],
      db,
    );
    const lattice = await company('lattice');
    const { rows } = await db.query<{ name: string; title: string; signal_id: string | null }>(
      'select name, title, signal_id from company_people where company_id = $1 order by name',
      [lattice.id],
    );
    expect(rows.map((r) => [r.name, r.title])).toEqual([['Jane Smith', 'CTO'], ['Omar Haddad', 'Founder']]);
    expect(rows.every((r) => r.signal_id)).toBe(true);
  });
});

describe('LLM fallback (injected)', () => {
  const headlines = [
    // Rules: no company (the source could not parse it).
    raw({ companyName: '', url: 'https://llm.example/1', title: 'Sequoia China backs browser agent maker Fellou in seed round', amountUsd: null }),
    // Rules: a Show HN side project, low confidence → the LLM says it is not a company.
    raw({ companyName: 'Tiny Lisp', url: 'https://llm.example/2', title: 'Show HN: Tiny Lisp – a toy interpreter', kind: 'launch', amountUsd: null, source: 'hackernews', outlet: 'Hacker News' }),
    // Rules: a capital-named firm (low confidence) that is really an operating company in Singapore.
    raw({ companyName: 'Rho Capital', url: 'https://llm.example/3', title: 'Singapore-based Rho Capital raises $20M Series A for its expense app', extractionConfidence: 0.55 }),
    // Rules: confident → never sent.
    raw({ companyName: 'Clearco', url: 'https://llm.example/4', title: 'Clearco raises $20M Series A', extractionConfidence: 0.95 }),
  ];
  const seen: string[][] = [];
  const reader = async (items: LlmHeadline[]): Promise<LlmExtraction[]> => {
    seen.push(items.map((i) => i.title));
    return items.flatMap((i): LlmExtraction[] => {
      const base = { id: i.id, amountUsd: null, round: '', hqCity: '', hqCountry: '', industry: '' as const, people: [], confidence: 0.85 };
      if (i.title.includes('Fellou')) return [{ ...base, company: 'Fellou', isOperatingCompany: true, kind: 'funding', round: 'Seed', industry: 'AI / Machine Learning', people: [] }];
      if (i.title.startsWith('Show HN')) return [{ ...base, company: 'Tiny Lisp', isOperatingCompany: false, kind: 'launch' }];
      if (i.title.includes('Rho')) return [{ ...base, company: 'Rho', isOperatingCompany: true, kind: 'funding', hqCity: 'Singapore', hqCountry: 'SG', industry: 'Fintech' }];
      return [];
    });
  };
  const source = (raws: RawSignal[]): SourceDefinition => ({
    id: 'news', label: 'Test news', tier: 'primary', sinceHours: 24, enabled: () => true, fetch: async () => raws,
  });

  it('resolves, corrects and rejects only the doubtful headlines; stores a coverage report', async () => {
    const res = await runIngest({ triggeredBy: null }, db, { sources: [source(headlines)], extract: reader, enrich: null });
    expect(seen).toHaveLength(1);
    expect(seen[0]).not.toContain('Clearco raises $20M Series A');
    expect(res.llm).toEqual({ reviewed: 3, corrected: 2, rejected: 1 });
    expect(res.runs).toEqual([{ source: 'news', found: 4, inserted: 3, status: 'ok' }]);

    const fellou = await company('fellou');
    expect(fellou.industry).toBe('AI / Machine Learning');
    const [fellouSignal] = await signalsOf(fellou.id);
    expect(fellouSignal.extraction).toBe('llm');
    expect(fellouSignal.metadata.round).toBe('Seed');

    const rho = await company('rho');
    expect([rho.hq_country, rho.location_source]).toEqual(['SG', 'article']);
    expect(rho.industry).toBe('Fintech');
    const none = await db.query('select 1 from companies where slug in ($1, $2)', ['tinylisp', 'rhocapital']);
    expect(none.rows).toHaveLength(0);

    expect(res.coverage?.signals).toBeGreaterThan(0);
    expect(res.coverage?.llm_extracted_pct).toBeGreaterThan(0);
    const stored = await db.query<{ n: number }>(`select count(*)::int as n from quality_reports where kind = 'coverage'`);
    expect(stored.rows[0].n).toBe(1);
  });

  it('drops a headline the rules could not read when the model finds no signal in it', async () => {
    const earnings = raw({ companyName: '', url: 'https://llm.example/7', title: 'BillionToOne Reports First Quarter 2026 Results and Raises 2026 Revenue Guidance', amountUsd: null });
    const noSignal = async (items: LlmHeadline[]): Promise<LlmExtraction[]> =>
      items.map((i) => ({ id: i.id, company: 'BillionToOne', isOperatingCompany: true, kind: null, amountUsd: null, round: '', hqCity: '', hqCountry: '', industry: '', people: [], confidence: 0.9 }));
    const { signals, rejected } = await refineSignals([earnings], noSignal);
    expect(signals).toHaveLength(0);
    expect(rejected).toBe(1);
  });

  it('never creates a company from a description or a person the model returns as the name', async () => {
    // Seen in a live ingest, December 2026.
    const unnamed = [
      'A San Francisco startup has raised $93.5 million to develop headphones',
      'AI Startup Raises $7 Million in Seed Round',
      'Unacademy cofounder Gaurav Munjal in talks to raise $11 million for new startup Magic Inc',
    ].map((title, n) => raw({ companyName: '', url: `https://llm.example/u${n}`, title, amountUsd: null }));
    const answers: Record<string, [string, LlmExtraction['people']]> = {
      'A San Francisco': ['A San Francisco startup', []],
      'AI Startup': ['AI Startup', []],
      Unacademy: ['Gaurav Munjal', [{ name: 'Gaurav Munjal', title: 'cofounder' }]],
    };
    const reader = async (items: LlmHeadline[]): Promise<LlmExtraction[]> =>
      items.map((i) => {
        const [company, people] = Object.entries(answers).find(([k]) => i.title.startsWith(k))![1];
        return { id: i.id, company, isOperatingCompany: true, kind: 'funding', amountUsd: null, round: '', hqCity: '', hqCountry: '', industry: '', people, confidence: 0.8 };
      });
    const { signals } = await refineSignals(unnamed, reader);
    expect(signals).toHaveLength(0);
  });

  it('keeps the rules reading when the LLM fails, and still succeeds', async () => {
    const broken = async (): Promise<LlmExtraction[]> => {
      throw new Error('model unavailable');
    };
    const res = await runIngest(
      { triggeredBy: null },
      db,
      {
        sources: [source([raw({ companyName: 'Fallback Labs Inc', url: 'https://llm.example/5', extractionConfidence: 0.5 }), raw({ companyName: '', url: 'https://llm.example/6', title: 'Unparsed headline' })])],
        extract: broken,
        enrich: null,
        coverage: false,
      },
    );
    expect(res.runs[0]).toMatchObject({ status: 'ok', found: 2, inserted: 1 });
    expect(res.llm.reviewed).toBe(0);
    const [s] = await signalsOf((await company('fallbacklabs')).id);
    expect(s.extraction).toBe('rules');
  });

  it('enriches with injected homepage and classifier, location from the website', async () => {
    await runIngest({ triggeredBy: null }, db, {
      sources: [source([raw({ companyName: 'Harbor Clinics', url: 'https://enrich.example/1', companyDomain: 'harborclinics.example.org', title: 'Harbor Clinics raises $8M' })])],
      extract: null,
      enrich: {
        fetchHomepage: async () =>
          `<html><head><title>Harbor Clinics</title><meta name="description" content="Primary care clinics across Victoria.">
           <script type="application/ld+json">{"@type":"MedicalOrganization","address":{"addressLocality":"Melbourne","addressCountry":"AU"}}</script></head></html>`,
        classify: async (items) => items.map((i) => ({ id: i.id, industry: 'hospitals', description: '', stage: '', sizeBand: '', hqCity: '', hqCountry: '' })),
      },
      coverage: false,
    });
    const c = await company('harborclinics');
    expect([c.hq_country, c.hq_city, c.location_source]).toEqual(['AU', 'Melbourne', 'website']);
    expect(c.description).toBe('Primary care clinics across Victoria.');
    expect(c.industry).toBe('Healthcare providers');
  });
});
