import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { PGlite } from '@electric-sql/pglite';
import { openDatabase } from '@/server/db/client';
import type { RawSignal } from './types';
import { persistSignals } from './ingest';
import { mergeDuplicateCompanies } from './merge';

let db: PGlite;
let userId: string;

beforeAll(async () => {
  db = await openDatabase();
  const { rows } = await db.query<{ id: string }>(
    `insert into auth.users (email, password_hash) values ('merge@example.test', 'x') returning id`,
  );
  userId = rows[0].id;
});
afterAll(async () => {
  await db.close();
});

const hoursAgo = (h: number) => new Date(Date.now() - h * 3600_000).toISOString();

function raw(companyName: string, url: string, over: Partial<RawSignal> = {}): RawSignal {
  return {
    source: 'news',
    kind: 'funding',
    companyName,
    title: `${companyName} raises a round`,
    url,
    summary: '',
    amountUsd: null,
    publishedAt: hoursAgo(3),
    metadata: {},
    ...over,
  };
}

async function companies() {
  return (await db.query<{ id: string; name: string; slug: string; domain: string | null; tags: string[] }>(
    'select id, name, slug, domain, tags from companies order by slug',
  )).rows;
}

describe('company de-duplication', () => {
  it('stores a descriptive variant under an existing bare company at ingest', async () => {
    await persistSignals([raw('Askel', 'https://example.com/askel-1')], db);
    await persistSignals([raw('Askel Healthcare', 'https://example.com/askel-2', { tags: ['medtech'] })], db);
    const rows = (await companies()).filter((c) => c.slug.startsWith('askel'));
    expect(rows).toHaveLength(1);
    const { rows: signals } = await db.query('select 1 from signals where company_id = $1', [rows[0].id]);
    expect(signals).toHaveLength(2);
  });

  it('folds a later bare name into an earlier descriptive one, moving signals, matches and outreach', async () => {
    await persistSignals([raw('Method Security', 'https://example.com/method-1', { companyDomain: 'methodsecurity.com', tags: ['security'] })], db);
    await persistSignals([raw('Method', 'https://example.com/method-2', { tags: ['ai'] })], db);
    const before = (await companies()).filter((c) => c.slug.startsWith('method'));
    expect(before).toHaveLength(2);
    const bare = before.find((c) => c.slug === 'method')!;
    const full = before.find((c) => c.slug === 'methodsecurity')!;

    // The user has a match on both rows and outreach on the bare one.
    await db.query(`insert into matches (user_id, company_id, score, dismissed) values ($1, $2, 70, true), ($1, $3, 55, false)`, [
      userId, full.id, bare.id,
    ]);
    const { rows: [draft] } = await db.query<{ id: string }>(
      `insert into outreach (user_id, company_id, subject) values ($1, $2, 'hello') returning id`,
      [userId, bare.id],
    );

    expect(await mergeDuplicateCompanies(db)).toEqual({ groups: 1, removed: 1 });

    const after = (await companies()).filter((c) => c.slug.startsWith('method'));
    expect(after).toHaveLength(1);
    const keeper = after[0];
    expect(keeper).toMatchObject({ name: 'Method Security', slug: 'method', domain: 'methodsecurity.com' });
    expect(keeper.tags.sort()).toEqual(['ai', 'security']);

    const { rows: signals } = await db.query('select 1 from signals where company_id = $1', [keeper.id]);
    expect(signals).toHaveLength(2);
    const { rows: matches } = await db.query<{ score: number; dismissed: boolean }>(
      'select score, dismissed from matches where user_id = $1 and company_id = $2',
      [userId, keeper.id],
    );
    expect(matches).toEqual([{ score: 70, dismissed: true }]);
    const { rows: moved } = await db.query<{ company_id: string }>('select company_id from outreach where id = $1', [draft.id]);
    expect(moved[0].company_id).toBe(keeper.id);
  });

  it('keeps companies apart when only the descriptors differ or the domains conflict', async () => {
    await persistSignals(
      [
        raw('Scale AI', 'https://example.com/scale-1'),
        raw('Scale Computing', 'https://example.com/scale-2'),
        raw('Vector', 'https://example.com/vector-1', { companyDomain: 'vector.dev' }),
        raw('Vector Space', 'https://example.com/vector-2', { companyDomain: 'vectorspace.ai' }),
      ],
      db,
    );
    expect(await mergeDuplicateCompanies(db)).toEqual({ groups: 0, removed: 0 });
    const slugs = (await companies()).map((c) => c.slug);
    expect(slugs).toEqual(expect.arrayContaining(['scaleai', 'scalecomputing', 'vector', 'vectorspace']));
  });

  it('is idempotent', async () => {
    expect(await mergeDuplicateCompanies(db)).toEqual({ groups: 0, removed: 0 });
  });
});
