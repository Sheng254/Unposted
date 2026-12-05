import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { PGlite } from '@electric-sql/pglite';
import { openDatabase } from '@/server/db/client';
import type { CompanyRow, SignalRow } from '@/lib/database.types';
import type { RawSignal } from './types';
import { canRefresh, minutesUntilRefresh, persistSignals } from './ingest';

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
    source: 'hackernews',
    kind: 'funding',
    title: `${over.companyName} raises a round`,
    summary: '',
    amountUsd: null,
    publishedAt: hoursAgo(5),
    metadata: {},
    ...over,
  };
}

async function company(slug: string): Promise<CompanyRow> {
  const { rows } = await db.query<CompanyRow>('select * from companies where slug = $1', [slug]);
  expect(rows).toHaveLength(1);
  return rows[0];
}

describe('persistSignals', () => {
  it('creates companies and signals, typed as the app expects', async () => {
    const res = await persistSignals(
      [
        raw({
          companyName: 'Acme Robotics',
          url: 'https://example.com/acme-1',
          amountUsd: 12_000_000,
          companyWebsite: 'https://acme.example.com',
          companyDomain: 'acme.example.com',
          companyDescription: 'Warehouse robots',
          tags: ['robotics', 'hardware'],
          metadata: { points: 42, round: 'Series A' },
        }),
        raw({ companyName: 'Acme Robotics', url: 'https://example.com/acme-2', kind: 'launch', publishedAt: hoursAgo(2) }),
        raw({ companyName: 'Acme Robotics', url: 'https://example.com/acme-2', kind: 'launch' }),
      ],
      db,
    );
    expect(res.inserted).toBe(2);
    expect(res.createdIds).toHaveLength(1);

    const acme = await company('acmerobotics');
    expect(res.createdIds[0]).toBe(acme.id);
    expect(acme.name).toBe('Acme Robotics');
    expect(acme.tags).toEqual(['robotics', 'hardware']);
    expect(acme.description).toBe('Warehouse robots');

    const { rows } = await db.query<SignalRow>('select * from signals where company_id = $1 order by published_at', [acme.id]);
    expect(rows.map((s) => s.url)).toEqual(['https://example.com/acme-1', 'https://example.com/acme-2']);
    expect(rows[0].amount_usd).toBe(12_000_000);
    expect(rows[0].metadata).toMatchObject({ points: 42, round: 'Series A' });
    // reliability × extraction is kept for event re-scoring; one report gets no corroboration bonus.
    expect(typeof rows[0].metadata.base_confidence).toBe('number');
    expect(rows[0].confidence).toBeCloseTo(Number(rows[0].metadata.base_confidence) * 0.8, 2);
    expect(rows[0].event_id).not.toBeNull();
    expect(rows[1].amount_usd).toBeNull();
    // last_signal_at is the newest of the batch.
    expect(new Date(acme.last_signal_at!).getTime()).toBe(new Date(rows[1].published_at).getTime());
  });

  it('never overwrites good company data with empty values, only fills gaps and appends tags', async () => {
    const before = await company('acmerobotics');
    const newer = hoursAgo(1);
    const res = await persistSignals(
      [
        raw({
          companyName: 'Acme Robotics',
          url: 'https://example.com/acme-3',
          publishedAt: newer,
          companyWebsite: 'https://other.example.com',
          companyDescription: '',
          companyLocation: 'Berlin',
          tags: ['hardware', 'ai'],
        }),
      ],
      db,
    );
    expect(res).toMatchObject({ inserted: 1, createdIds: [] });

    const after = await company('acmerobotics');
    expect(after.id).toBe(before.id);
    expect(after.website).toBe('https://acme.example.com');
    expect(after.domain).toBe('acme.example.com');
    expect(after.description).toBe('Warehouse robots');
    expect(after.location).toBe('Berlin');
    expect(after.tags).toEqual(['robotics', 'hardware', 'ai']);
    expect(new Date(after.last_signal_at!).getTime()).toBe(new Date(newer).getTime());
  });

  it('never moves last_signal_at backwards and leaves an unchanged company untouched', async () => {
    const before = await company('acmerobotics');
    await persistSignals([raw({ companyName: 'Acme Robotics', url: 'https://example.com/acme-old', publishedAt: hoursAgo(500) })], db);
    const after = await company('acmerobotics');
    // Compared as instants: an in-memory PGlite returns Date objects (see client.ts note in the report).
    expect(new Date(after.last_signal_at!).getTime()).toBe(new Date(before.last_signal_at!).getTime());
    expect(new Date(after.updated_at).getTime()).toBe(new Date(before.updated_at).getTime());
  });

  it('ignores duplicate URLs already stored', async () => {
    const res = await persistSignals(
      [
        raw({ companyName: 'Acme Robotics', url: 'https://example.com/acme-1' }),
        raw({ companyName: 'Acme Robotics', url: 'https://example.com/acme-2' }),
      ],
      db,
    );
    expect(res).toMatchObject({ inserted: 0, createdIds: [] });
    const { rows } = await db.query<{ n: number }>(`select count(*)::int as n from signals where url like 'https://example.com/acme-%'`);
    expect(rows[0].n).toBe(4);
  });

  it('caps tags at 20 and skips names that do not slugify', async () => {
    const tags = Array.from({ length: 25 }, (_, i) => `tag${i}`);
    const res = await persistSignals(
      [raw({ companyName: 'Tagged Co', url: 'https://example.com/tagged', tags }), raw({ companyName: '!!!', url: 'https://example.com/none' })],
      db,
    );
    expect(res.inserted).toBe(1);
    expect((await company('tagged')).tags).toHaveLength(20);
  });
});

describe('refresh throttle', () => {
  it('allows a refresh until a run starts, then waits 15 minutes', async () => {
    expect(await canRefresh(db)).toBe(true);
    expect(await minutesUntilRefresh(db)).toBe(0);
    await db.query(`insert into ingest_runs (source, status) values ('hackernews', 'running')`);
    expect(await canRefresh(db)).toBe(false);
    expect(await minutesUntilRefresh(db)).toBe(15);
  });
});
