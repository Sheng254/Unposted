import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { PGlite } from '@electric-sql/pglite';
import { openDatabase } from '@/server/db/client';
import type { CompanyRow, JobRow, JobSnapshotRow, SignalRow } from '@/lib/database.types';
import {
  boardMatchesCompany,
  candidateTokens,
  computeVelocity,
  dominantLocation,
  normalizeAshby,
  normalizeLever,
  velocityTitle,
  type AtsBoard,
} from './ats';
import { syncJobBoards } from './sync';

/** Job-board payloads below are written for these tests in each provider's response shape; nothing is fetched. */

const NOW = Date.now();
const daysAgo = (d: number) => new Date(NOW - d * 86_400_000).toISOString();

let db: PGlite;
beforeAll(async () => {
  db = await openDatabase();
});
afterAll(async () => {
  await db.close();
});
afterEach(() => {
  vi.restoreAllMocks();
});

type Route = { status?: number; json: unknown };
function stubFetch(routes: (url: string) => Route | undefined) {
  const calls: string[] = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input: string | URL | Request) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    calls.push(url);
    const r = routes(url);
    if (!r) return new Response('{"error":"not found"}', { status: 404 });
    return new Response(JSON.stringify(r.json), { status: r.status ?? 200, headers: { 'content-type': 'application/json' } });
  });
  return calls;
}

async function addCompany(slug: string, name: string, domain: string | null, extra: Record<string, unknown> = {}): Promise<string> {
  const cols = ['slug', 'name', 'domain', 'last_signal_at', ...Object.keys(extra)];
  const vals = [slug, name, domain, daysAgo(1), ...Object.values(extra)];
  const { rows } = await db.query<{ id: string }>(
    `insert into companies (${cols.join(', ')}) values (${cols.map((_, i) => `$${i + 1}`).join(', ')}) returning id`,
    vals,
  );
  return rows[0].id;
}

async function company(id: string): Promise<CompanyRow> {
  return (await db.query<CompanyRow>('select * from companies where id = $1', [id])).rows[0];
}

function ghJobs(company: string, n: number, opts: { host?: string; postedDaysAgo?: number; location?: string } = {}) {
  return {
    jobs: Array.from({ length: n }, (_, i) => ({
      id: 1000 + i,
      title: `Engineer ${i}`,
      absolute_url: `https://${opts.host ?? 'job-boards.greenhouse.io'}/jobs/${1000 + i}`,
      location: { name: opts.location ?? 'Singapore' },
      company_name: company,
      first_published: daysAgo(opts.postedDaysAgo ?? 3),
      updated_at: daysAgo(1),
    })),
    meta: { total: n },
  };
}

describe('pure helpers', () => {
  it('derives candidate tokens from domain and name', () => {
    expect(candidateTokens({ name: 'Acme Robotics', slug: 'acmerobotics', domain: 'getacme.com' }).map((c) => c.token)).toEqual([
      'getacme', 'acme', 'acmerobotics',
    ]);
    expect(candidateTokens({ name: 'Data', slug: 'data', domain: null })).toEqual([]);
  });

  it('rejects boards that look like a different company', () => {
    const board = (over: Partial<AtsBoard>): AtsBoard => ({
      provider: 'greenhouse', token: 'acme', careersUrl: '', jobs: [{ externalId: '1', title: 'x', department: '', location: '', remote: false, url: 'https://job-boards.greenhouse.io/acme/jobs/1', postedAt: null }], ...over,
    });
    const acme = { name: 'Acme Robotics', slug: 'acmerobotics', domain: 'acme.com' };
    expect(boardMatchesCompany(board({ companyName: 'Acme Robotics Inc.' }), acme, { token: 'acme', basis: 'domain' }).ok).toBe(true);
    expect(boardMatchesCompany(board({ companyName: 'ACME Insurance Group' }), acme, { token: 'acme', basis: 'domain' }).ok).toBe(false);
    expect(boardMatchesCompany(board({ companyName: 'Acme Robotics', jobs: [] }), acme, { token: 'acme', basis: 'domain' }).ok).toBe(false);
    const elsewhere = board({ companyName: 'Acme Robotics', jobs: [{ externalId: '1', title: 'x', department: '', location: '', remote: false, url: 'https://other.com/jobs/1', postedAt: null }] });
    expect(boardMatchesCompany(elsewhere, acme, { token: 'acme', basis: 'domain' }).ok).toBe(false);
    // Lever/Ashby state no company name: only a domain label or the full name is enough.
    expect(boardMatchesCompany(board({ provider: 'lever' }), { name: 'Acme Robotics', slug: 'acmerobotics', domain: null }, { token: 'acme', basis: 'name' }).ok).toBe(false);
    expect(boardMatchesCompany(board({ provider: 'lever' }), { name: 'Acme Robotics', slug: 'acmerobotics', domain: null }, { token: 'acmerobotics', basis: 'name' }).ok).toBe(true);
    expect(boardMatchesCompany(board({ provider: 'ashby' }), { name: 'Acme Robotics', slug: 'acmerobotics', domain: 'acmeml.com' }, { token: 'acmerobotics', basis: 'name' }).ok).toBe(false);
  });

  it('normalises Lever and Ashby postings', () => {
    const lever = normalizeLever([
      { id: 'a', text: 'Analyst', hostedUrl: 'https://jobs.lever.co/x/a', createdAt: NOW - 86_400_000, country: 'SG', workplaceType: 'hybrid', categories: { location: 'Singapore', team: 'Finance' } },
    ]);
    expect(lever[0]).toMatchObject({ externalId: 'a', department: 'Finance', country: 'SG', remote: false });
    const ashby = normalizeAshby({
      jobs: [
        { id: 'b', title: 'Nurse', jobUrl: 'https://jobs.ashbyhq.com/x/b', department: 'Clinical', location: 'London', isRemote: false, isListed: true, publishedAt: daysAgo(2), address: { postalAddress: { addressLocality: 'London', addressCountry: 'United Kingdom' } } },
        { id: 'c', title: 'Hidden', jobUrl: 'https://jobs.ashbyhq.com/x/c', isListed: false },
        { id: 'd', title: 'Rep', jobUrl: 'https://jobs.ashbyhq.com/x/d', address: { postalAddress: { addressLocality: 'United States', addressCountry: 'USA' } } },
        { id: 'e', title: 'PM', jobUrl: 'https://jobs.ashbyhq.com/x/e', address: { postalAddress: { addressLocality: 'New York City', addressCountry: 'USA' } } },
      ],
    });
    expect(ashby).toHaveLength(3);
    expect(ashby[0]).toMatchObject({ country: 'GB', city: 'London', department: 'Clinical' });
    expect(ashby[1].country).toBe('US');
    expect(ashby[1].city).toBeUndefined();
    expect(ashby[2]).toMatchObject({ country: 'US', city: 'New York' });
  });

  it('finds the dominant location', () => {
    const jobs = [
      { location: 'Berlin, Germany' }, { location: 'Berlin' }, { location: 'Munich' }, { location: 'Remote (US)' }, { location: '' },
    ];
    expect(dominantLocation(jobs)).toEqual({ country: 'DE', city: 'Berlin' });
    expect(dominantLocation([{ location: 'London' }, { location: 'New York, NY' }])).toBeNull();
  });

  it('computes velocity from new roles or growth', () => {
    const open = (n: number, age: number, dept = 'Engineering') => Array.from({ length: n }, () => ({ department: dept, firstSeenAt: daysAgo(age) }));
    const v = computeVelocity([...open(4, 3), ...open(2, 5, 'Sales'), ...open(10, 60)], null, NOW);
    expect(v).toMatchObject({ openRoles: 16, newRoles14d: 6, triggered: true, reason: 'new_roles', departments: ['Engineering', 'Sales'] });
    expect(velocityTitle(v)).toBe('Posted 6 new roles in the last 14 days (Engineering, Sales)');
    const g = computeVelocity(open(13, 60), 10, NOW);
    expect(g).toMatchObject({ triggered: true, reason: 'growth' });
    expect(velocityTitle(g)).toBe('Open roles grew 30% to 13 in the last 14 days (Engineering)');
    expect(computeVelocity(open(2, 60), 1, NOW).triggered).toBe(false);
  });
});

describe('syncJobBoards', () => {
  it('discovers, syncs, snapshots, sets location and records velocity', async () => {
    const nimbus = await addCompany('nimbus', 'Nimbus', 'nimbus.sg');
    const ledgerly = await addCompany('ledgerly', 'Ledgerly', 'ledgerly.com');
    const impostor = await addCompany('orbit', 'Orbit', 'orbit.io');
    const quiet = await addCompany('quietco', 'Quietco', 'quietco.com');
    const secLocated = await addCompany('secco', 'Secco', 'secco.com', { hq_city: 'Austin', hq_country: 'US', location_source: 'sec' });

    const calls = stubFetch((url) => {
      if (url.startsWith('https://boards-api.greenhouse.io/v1/boards/nimbus/jobs')) return { json: ghJobs('Nimbus', 5) };
      if (url === 'https://boards-api.greenhouse.io/v1/boards/nimbus/departments') {
        return { json: { departments: [{ id: 1, name: 'Engineering', jobs: [{ id: 1000 }, { id: 1001 }, { id: 1002 }] }, { id: 2, name: 'Sales', jobs: [{ id: 1003 }] }] } };
      }
      // A Greenhouse board under "orbit" that belongs to another company.
      if (url.startsWith('https://boards-api.greenhouse.io/v1/boards/orbit/jobs')) return { json: ghJobs('Orbital Insurance Brokers', 4) };
      if (url === 'https://api.lever.co/v0/postings/ledgerly?mode=json') {
        return {
          json: [
            { id: 'l1', text: 'Accountant', hostedUrl: 'https://jobs.lever.co/ledgerly/l1', createdAt: NOW - 40 * 86_400_000, country: 'GB', categories: { location: 'London', team: 'Finance' } },
            { id: 'l2', text: 'Engineer', hostedUrl: 'https://jobs.lever.co/ledgerly/l2', createdAt: NOW - 50 * 86_400_000, country: 'GB', categories: { location: 'London', team: 'Engineering' } },
          ],
        };
      }
      if (url === 'https://api.ashbyhq.com/posting-api/job-board/secco') {
        return { json: { jobs: [1, 2, 3].map((i) => ({ id: `s${i}`, title: `Role ${i}`, jobUrl: `https://jobs.ashbyhq.com/secco/s${i}`, location: 'Berlin', publishedAt: daysAgo(2), isListed: true })) } };
      }
      return undefined;
    });

    const res = await syncJobBoards({ db, timeBudgetMs: 20_000 });
    expect(res).toMatchObject({ discovered: 3, synced: 3, jobsUpserted: 10, hiringSignals: 2, errors: 0, partial: false });
    expect(calls.every((u) => /greenhouse\.io|lever\.co|ashbyhq\.com/.test(u))).toBe(true);

    const n = await company(nimbus);
    expect(n).toMatchObject({ ats_provider: 'greenhouse', ats_token: 'nimbus', careers_url: 'https://job-boards.greenhouse.io/nimbus', hq_country: 'SG', hq_city: 'Singapore', location_source: 'ats' });
    expect((await company(ledgerly))).toMatchObject({ ats_provider: 'lever', hq_country: 'GB', hq_city: 'London' });
    expect((await company(impostor)).ats_provider).toBe('none');
    expect((await company(quiet)).ats_provider).toBe('none');
    // SEC location is not replaced by job locations.
    expect(await company(secLocated)).toMatchObject({ ats_provider: 'ashby', hq_country: 'US', hq_city: 'Austin', location_source: 'sec' });

    const jobs = (await db.query<JobRow>('select * from jobs where company_id = $1 order by external_id', [nimbus])).rows;
    expect(jobs).toHaveLength(5);
    expect(jobs[0]).toMatchObject({ provider: 'greenhouse', department: 'Engineering', closed_at: null });

    const snaps = (await db.query<JobSnapshotRow>('select * from job_snapshots where company_id = $1', [nimbus])).rows;
    expect(snaps).toHaveLength(1);
    expect(snaps[0]).toMatchObject({ open_roles: 5, new_roles: 5 });

    const signals = (await db.query<SignalRow & { confidence: number; extraction: string; country: string; outlet: string }>(
      `select * from signals where source = 'ats' order by title`,
    )).rows;
    expect(signals).toHaveLength(2);
    const ns = signals.find((s) => s.company_id === nimbus);
    expect(ns).toMatchObject({
      kind: 'hiring',
      title: 'Posted 5 new roles in the last 14 days (Engineering, Sales)',
      extraction: 'structured',
      country: 'SG',
      outlet: 'Greenhouse',
    });
    expect(ns?.confidence).toBeCloseTo(0.95);
    expect(ns?.url).toBe(`https://job-boards.greenhouse.io/nimbus#roles-${new Date(NOW).toISOString().slice(0, 10)}`);
    expect(ns?.metadata).toMatchObject({ open_roles: 5, new_roles_14d: 5, departments: ['Engineering', 'Sales'] });
    // Ledgerly's roles are old: no velocity signal.
    expect(signals.some((s) => s.company_id === ledgerly)).toBe(false);
  });

  it('closes roles that disappeared and does not repeat the signal within a week', async () => {
    const nimbus = (await db.query<{ id: string }>(`select id from companies where slug = 'nimbus'`)).rows[0].id;
    await db.query(`update companies set ats_checked_at = now() - interval '2 days' where ats_provider in ('greenhouse', 'lever', 'ashby')`);
    stubFetch((url) => {
      if (url.startsWith('https://boards-api.greenhouse.io/v1/boards/nimbus/jobs')) return { json: ghJobs('Nimbus', 3) };
      if (url.startsWith('https://api.lever.co/v0/postings/ledgerly')) return { status: 500, json: {} };
      if (url.startsWith('https://api.ashbyhq.com/posting-api/job-board/secco')) return undefined; // board removed → 404
      return undefined;
    });
    const res = await syncJobBoards({ db, timeBudgetMs: 20_000 });
    expect(res).toMatchObject({ synced: 1, jobsClosed: 2, hiringSignals: 0, errors: 1 });
    const open = (await db.query<{ n: number }>('select count(*)::int as n from jobs where company_id = $1 and closed_at is null', [nimbus])).rows[0];
    expect(open.n).toBe(3);
    const secco = (await db.query<CompanyRow>(`select * from companies where slug = 'secco'`)).rows[0];
    expect(secco.ats_provider).toBe('none');
    const seccoOpen = (await db.query<{ n: number }>('select count(*)::int as n from jobs where company_id = $1 and closed_at is null', [secco.id])).rows[0];
    expect(seccoOpen.n).toBe(0);
  });

  it('stops taking new work when the time budget is spent', async () => {
    await addCompany('latecomer', 'Latecomer', 'latecomer.com');
    stubFetch(() => undefined);
    let t = NOW;
    const res = await syncJobBoards({ db, timeBudgetMs: 1, now: () => (t += 10) });
    expect(res.partial).toBe(true);
    expect(res.probed).toBe(0);
  });
});
