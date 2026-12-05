import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { PGlite } from '@electric-sql/pglite';
import { openDatabase, userSql } from '@/server/db/client';
import type { MatchRow } from '@/lib/database.types';
import {
  countNewMatchesSince,
  getCompanyDetail,
  getCompanyEvents,
  getCompanyJobs,
  getCompanyPeople,
  listMatchedCompanies,
  listTopMoves,
} from '@/server/queries/companies';
import { recomputeMatchesForAllUsers, recomputeMatchesForUser } from './recompute';

let db: PGlite;
let alice: string;
let bob: string;
const companyIds: Record<string, string> = {};

const daysAgo = (d: number) => new Date(Date.now() - d * 86_400_000).toISOString();

async function createUser(email: string): Promise<string> {
  const { rows } = await db.query<{ id: string }>(`insert into auth.users (email, password_hash) values ($1, 'x') returning id`, [email]);
  const id = rows[0].id;
  await db.query(
    `update profiles set onboarded_at = now(), skills = '{typescript,postgres}', target_roles = '{Backend Engineer}' where id = $1`,
    [id],
  );
  return id;
}

async function createCompany(slug: string, name: string, tags: string[], signals: { kind: string; daysAgo: number }[]): Promise<string> {
  const last = signals.length ? daysAgo(Math.min(...signals.map((s) => s.daysAgo))) : null;
  const { rows } = await db.query<{ id: string }>(
    `insert into companies (slug, name, description, industry, tags, last_signal_at) values ($1, $2, $3, 'developer tools', $4, $5) returning id`,
    [slug, name, `${name} builds TypeScript tooling`, tags, last],
  );
  const id = rows[0].id;
  for (const [i, s] of signals.entries()) {
    await db.query(
      `insert into signals (company_id, source, kind, title, url, published_at, strength) values ($1, 'hackernews', $2, $3, $4, $5, 70)`,
      [id, s.kind, `${name} ${s.kind}`, `https://example.com/${slug}/${i}`, daysAgo(s.daysAgo)],
    );
  }
  companyIds[slug] = id;
  return id;
}

async function matchesOf(userId: string): Promise<Map<string, MatchRow>> {
  const { rows } = await db.query<MatchRow>('select * from matches where user_id = $1', [userId]);
  return new Map(rows.map((m) => [m.company_id, m]));
}

beforeAll(async () => {
  db = await openDatabase();
  alice = await createUser('alice@example.test');
  bob = await createUser('bob@example.test');
  await createCompany('alpha', 'Alpha', ['typescript', 'devtools'], [
    { kind: 'funding', daysAgo: 3 },
    { kind: 'hiring', daysAgo: 1 },
  ]);
  await createCompany('beta', 'Beta', ['postgres'], [{ kind: 'launch', daysAgo: 10 }]);
  await createCompany('gamma', 'Gamma', ['rust'], [{ kind: 'hiring', daysAgo: 20 }]);
  await createCompany('stale', 'Stale Corp', ['typescript'], [{ kind: 'funding', daysAgo: 200 }]);
  await createCompany('outreached', 'Outreached Inc', ['typescript'], [{ kind: 'funding', daysAgo: 200 }]);
});
afterAll(async () => {
  await db.close();
});

describe('recomputeMatchesForUser', () => {
  it('upserts a match for each recently active company', async () => {
    const { count } = await recomputeMatchesForUser(alice, db);
    const m = await matchesOf(alice);
    expect(count).toBe(3);
    expect([...m.keys()].sort()).toEqual([companyIds.alpha, companyIds.beta, companyIds.gamma].sort());
    for (const row of m.values()) {
      expect(row.score).toBeGreaterThan(0);
      expect(Array.isArray(row.reasons)).toBe(true);
      expect(row.dismissed).toBe(false);
    }
  });

  it('preserves dismissed and a cached fit summary when the score barely moves', async () => {
    await db.query(
      `update matches set dismissed = true, fit_summary = 'cached', fit_summary_at = now() where user_id = $1 and company_id = $2`,
      [alice, companyIds.alpha],
    );
    await recomputeMatchesForUser(alice, db);
    const row = (await matchesOf(alice)).get(companyIds.alpha)!;
    expect(row.dismissed).toBe(true);
    expect(row.fit_summary).toBe('cached');
    expect(row.fit_summary_at).not.toBeNull();
  });

  it('clears the fit summary (but keeps dismissed) when the score moves by more than 10', async () => {
    const before = (await matchesOf(alice)).get(companyIds.alpha)!;
    await db.query(`update matches set score = $3 where user_id = $1 and company_id = $2`, [
      alice,
      companyIds.alpha,
      before.score > 50 ? before.score - 30 : before.score + 30,
    ]);
    await recomputeMatchesForUser(alice, db);
    const row = (await matchesOf(alice)).get(companyIds.alpha)!;
    expect(row.score).toBe(before.score);
    expect(row.fit_summary).toBeNull();
    expect(row.fit_summary_at).toBeNull();
    expect(row.dismissed).toBe(true);
  });

  it('deletes stale matches unless the user has outreach for that company', async () => {
    await db.query(`insert into matches (user_id, company_id, score) values ($1, $2, 40), ($1, $3, 40)`, [
      alice,
      companyIds.stale,
      companyIds.outreached,
    ]);
    await db.query(`insert into outreach (user_id, company_id) values ($1, $2)`, [alice, companyIds.outreached]);
    await recomputeMatchesForUser(alice, db);
    const m = await matchesOf(alice);
    expect(m.has(companyIds.stale)).toBe(false);
    expect(m.has(companyIds.outreached)).toBe(true);
  });

  it('recomputes every onboarded user', async () => {
    const res = await recomputeMatchesForAllUsers(db);
    expect(res).toEqual({ users: 2, matches: 6, failed: 0 });
    expect((await matchesOf(bob)).size).toBe(3);
  });
});

describe('company queries under RLS', () => {
  it('listMatchedCompanies only returns the caller’s own rows', async () => {
    const asAlice = userSql(alice, db);
    // Asking for Bob's matches with Alice's handle returns nothing: RLS hides them.
    expect(await listMatchedCompanies(asAlice, bob)).toEqual([]);

    const rows = await listMatchedCompanies(asAlice, alice, { includeDismissed: true });
    expect(rows.every((r) => r.match.user_id === alice)).toBe(true);
    expect(rows.map((r) => r.company.slug).sort()).toEqual(['alpha', 'beta', 'gamma', 'outreached']);
    const scores = rows.map((r) => r.match.score);
    expect(scores).toEqual([...scores].sort((a, b) => b - a));

    const alpha = rows.find((r) => r.company.slug === 'alpha')!;
    expect(alpha.signalCount).toBe(2);
    expect(alpha.latestSignal?.kind).toBe('hiring');
    expect(rows.find((r) => r.company.slug === 'beta')!.latestSignal?.kind).toBe('launch');
  });

  it('applies dismissed, kind, text and limit filters', async () => {
    const asAlice = userSql(alice, db);
    const visible = await listMatchedCompanies(asAlice, alice);
    expect(visible.map((r) => r.company.slug)).not.toContain('alpha');

    const hiring = await listMatchedCompanies(asAlice, alice, { includeDismissed: true, kind: 'hiring' });
    expect(hiring.map((r) => r.company.slug).sort()).toEqual(['alpha', 'gamma']);

    const byTag = await listMatchedCompanies(asAlice, alice, { includeDismissed: true, q: '  RUST ' });
    expect(byTag.map((r) => r.company.slug)).toEqual(['gamma']);

    expect(await listMatchedCompanies(asAlice, alice, { includeDismissed: true, limit: 1 })).toHaveLength(1);
  });

  it('getCompanyDetail returns the caller’s match only', async () => {
    const asBob = userSql(bob, db);
    const own = await getCompanyDetail(asBob, bob, companyIds.alpha);
    expect(own?.match?.user_id).toBe(bob);
    expect(own?.signals.map((s) => s.kind)).toEqual(['hiring', 'funding']);
    const other = await getCompanyDetail(asBob, alice, companyIds.alpha);
    expect(other?.company.slug).toBe('alpha');
    expect(other?.match).toBeNull();
  });

  it('countNewMatchesSince counts non-dismissed matches with recent signals', async () => {
    expect(await countNewMatchesSince(userSql(alice, db), alice, daysAgo(15))).toBe(1); // beta (alpha is dismissed)
    expect(await countNewMatchesSince(userSql(bob, db), bob, daysAgo(15))).toBe(2);
  });

  it('dismiss updates are limited to the owner', async () => {
    const sql = `update matches set dismissed = $2 where company_id = $1`;
    expect(await userSql(bob, db).run(sql, [companyIds.beta, true])).toBe(1);
    expect((await matchesOf(alice)).get(companyIds.beta)?.dismissed).toBe(false);
    // Only `dismissed` is writable by users.
    await expect(userSql(bob, db).run(`update matches set score = 100 where company_id = $1`, [companyIds.beta])).rejects.toThrow();
  });
});

// ---------------------------------------------------------------------------
// Signals v2: location hard filters, events, open roles, filters and top moves (separate database)
// ---------------------------------------------------------------------------

describe('signals v2 matching end to end', () => {
  let db2: PGlite;
  let analyst: string;
  const ids: Record<string, string> = {};

  async function v2Company(
    slug: string,
    opts: { industry: string; country?: string; city?: string; kind: string; daysAgo: number; outlets?: number; confidence?: number },
  ): Promise<string> {
    const { rows } = await db2.query<{ id: string }>(
      `insert into companies (slug, name, industry, hq_country, hq_city, last_signal_at) values ($1, $2, $3, $4, $5, $6) returning id`,
      [slug, slug.toUpperCase(), opts.industry, opts.country ?? '', opts.city ?? '', daysAgo(opts.daysAgo)],
    );
    const id = rows[0].id;
    const outlets = opts.outlets ?? 1;
    const ev = await db2.query<{ id: string }>(
      `insert into events (company_id, kind, title, sources_count, confidence, first_seen_at, last_seen_at)
       values ($1, $2, $3, $4, $5, $6, $6) returning id`,
      [id, opts.kind, `${slug} ${opts.kind}`, outlets, opts.confidence ?? 0.7, daysAgo(opts.daysAgo)],
    );
    for (let i = 0; i < outlets; i++) {
      await db2.query(
        `insert into signals (company_id, source, kind, title, url, published_at, event_id, confidence)
         values ($1, 'news', $2, $3, $4, $5, $6, $7)`,
        [id, opts.kind, `${slug} ${opts.kind} story ${i}`, `https://news.example.test/${slug}/${i}`, daysAgo(opts.daysAgo), ev.rows[0].id, opts.confidence ?? 0.7],
      );
    }
    ids[slug] = id;
    return id;
  }

  beforeAll(async () => {
    db2 = await openDatabase();
    const { rows } = await db2.query<{ id: string }>(`insert into auth.users (email, password_hash) values ('sg@example.test', 'x') returning id`);
    analyst = rows[0].id;
    await db2.query(
      `update profiles set onboarded_at = now(), headline = 'Financial analyst', target_roles = '{Financial Analyst}',
         target_industries = '{Financial services}', excluded_industries = '{Crypto}', role_families = '{finance}',
         home_country = 'SG', skills = '{Excel,Financial modelling}' where id = $1`,
      [analyst],
    );

    const bank = await v2Company('sgbank', { industry: 'Financial services', country: 'SG', city: 'Singapore', kind: 'funding', daysAgo: 2, outlets: 3, confidence: 0.9 });
    await v2Company('usfin', { industry: 'Financial services', country: 'US', city: 'New York', kind: 'funding', daysAgo: 2 });
    await v2Company('sgcrypto', { industry: 'Crypto', country: 'SG', kind: 'funding', daysAgo: 2 });
    await v2Company('mystery', { industry: 'Financial services', kind: 'funding', daysAgo: 3 });
    await v2Company('sgretail', { industry: 'Retail & E-commerce', country: 'SG', kind: 'expansion', daysAgo: 5 });
    await v2Company('sgold', { industry: 'Insurance', country: 'SG', kind: 'leadership', daysAgo: 30 });

    const jobs: Array<[string, string, number]> = [
      ['Financial Analyst', 'Finance', 3],
      ['Senior Accountant', 'Finance', 5],
      ['Office Manager', 'Operations', 40],
    ];
    for (const [i, [title, department, age]] of jobs.entries()) {
      await db2.query(
        `insert into jobs (company_id, provider, external_id, title, department, location, url, first_seen_at)
         values ($1, 'greenhouse', $2, $3, $4, 'Singapore', $5, $6)`,
        [bank, `sgbank-${i}`, title, department, `https://boards.example.test/sgbank/${i}`, daysAgo(age)],
      );
    }
    await db2.query(`insert into company_people (company_id, name, title) values ($1, 'Mei Tan', 'CFO')`, [bank]);
    await recomputeMatchesForUser(analyst, db2);
  });

  afterAll(async () => {
    await db2.close();
  });

  it('applies hard filters: other countries and excluded industries are left out, unknown locations stay', async () => {
    const { rows } = await db2.query<{ company_id: string; score: number }>('select company_id, score from matches where user_id = $1', [analyst]);
    const byId = new Map(rows.map((r) => [r.company_id, r.score]));
    expect(byId.has(ids.usfin)).toBe(false);
    expect(byId.has(ids.sgcrypto)).toBe(false);
    expect(byId.has(ids.sgbank)).toBe(true);
    expect(byId.has(ids.mystery)).toBe(true);
    expect(byId.get(ids.sgbank)!).toBeGreaterThan(byId.get(ids.mystery)!);
  });

  it('decorates rows with the event, open roles and location certainty', async () => {
    const rows = await listMatchedCompanies(userSql(analyst, db2), analyst);
    const bank = rows.find((r) => r.company.slug === 'sgbank')!;
    expect(rows[0].company.slug).toBe('sgbank');
    expect(bank.event).toMatchObject({ kind: 'funding', sources_count: 3 });
    expect(bank.event?.confidence).toBeCloseTo(0.9, 5);
    expect(bank.openRoles).toEqual({ open: 3, new14d: 2 });
    expect(bank.locationUnknown).toBe(false);
    expect(bank.match.reasons.map((r) => r.kind)).toEqual(expect.arrayContaining(['industry', 'role', 'location']));
    const mystery = rows.find((r) => r.company.slug === 'mystery')!;
    expect(mystery.locationUnknown).toBe(true);
    expect(mystery.openRoles).toEqual({ open: 0, new14d: 0 });
  });

  it('filters by country (code or name) and industry (canonical or synonym)', async () => {
    const asUser = userSql(analyst, db2);
    const slugs = async (f: Parameters<typeof listMatchedCompanies>[2]) =>
      (await listMatchedCompanies(asUser, analyst, f)).map((r) => r.company.slug).sort();
    expect(await slugs({ country: 'SG' })).toEqual(['sgbank', 'sgold', 'sgretail']);
    expect(await slugs({ country: 'Singapore' })).toEqual(['sgbank', 'sgold', 'sgretail']);
    expect(await slugs({ industry: 'Financial services' })).toEqual(['mystery', 'sgbank']);
    expect(await slugs({ industry: 'banking' })).toEqual(['mystery', 'sgbank']);
    expect(await slugs({ country: 'SG', industry: 'Insurance' })).toEqual(['sgold']);
  });

  it('listTopMoves picks fresh, likely-to-hire companies with a reason, skipping old, dismissed and contacted ones', async () => {
    const asUser = userSql(analyst, db2);
    const moves = await listTopMoves(asUser, analyst, 3);
    expect(moves.length).toBeGreaterThan(0);
    expect(moves.length).toBeLessThanOrEqual(3);
    expect(moves[0].company.slug).toBe('sgbank');
    // Two new roles is not enough to lead with; the busy board is the better reason.
    expect(moves[0].whyNow).toBe('3 open roles on its job board');
    expect(moves.map((m) => m.company.slug)).not.toContain('sgold'); // signal is 30 days old
    for (const m of moves) expect(m.hiringLikelihood).toBeGreaterThan(0);

    await db2.query(`insert into outreach (user_id, company_id) values ($1, $2)`, [analyst, ids.sgbank]);
    await db2.query(`update matches set dismissed = true where user_id = $1 and company_id = $2`, [analyst, ids.sgretail]);
    const after = (await listTopMoves(asUser, analyst, 3)).map((m) => m.company.slug);
    expect(after).not.toContain('sgbank');
    expect(after).not.toContain('sgretail');
    expect(after).toContain('mystery');
  });

  it('getCompanyJobs / People / Events return the company’s open roles, named people and events', async () => {
    const asUser = userSql(analyst, db2);
    const jobs = await getCompanyJobs(asUser, ids.sgbank);
    expect(jobs.map((j) => j.title)).toEqual(['Financial Analyst', 'Senior Accountant', 'Office Manager']);
    const people = await getCompanyPeople(asUser, ids.sgbank);
    expect(people.map((p) => [p.name, p.title])).toEqual([['Mei Tan', 'CFO']]);
    const events = await getCompanyEvents(asUser, ids.sgbank);
    expect(events).toHaveLength(1);
    expect(events[0].sources_count).toBe(3);
  });

  it('uses learned priors from the latest backtest report', async () => {
    const before = (await db2.query<{ score: number }>('select score from matches where user_id = $1 and company_id = $2', [analyst, ids.mystery])).rows[0].score;
    await db2.query(`insert into quality_reports (kind, report) values ('backtest', $1::jsonb)`, [JSON.stringify({ event_priors: { funding: 0.05 } })]);
    await recomputeMatchesForUser(analyst, db2);
    const after = (await db2.query<{ score: number }>('select score from matches where user_id = $1 and company_id = $2', [analyst, ids.mystery])).rows[0].score;
    expect(after).toBeLessThan(before);
  });
});
