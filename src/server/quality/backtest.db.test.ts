import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { PGlite } from '@electric-sql/pglite';
import { openDatabase } from '@/server/db/client';
import { DEFAULT_EVENT_PRIORS } from '@/lib/matching/priors';
import { loadEventPriors } from '@/server/matching/recompute';
import { withAdmin } from '@/server/db/client';
import { computeBacktest, feedbackPrecision, latestBacktest, learnPriors, runBacktest, SHRINK_N, type BacktestReport } from './backtest';
import { runQualityJobs } from './index';

/**
 * Synthetic job-board history, built here and only here:
 * - 8 "treated" companies raise money 150 days ago (one event, reported by 2 news outlets) and then add 2 roles a week.
 * - 2 companies launch 150 days ago and add roles too (too few to report).
 * - 8 "control" companies have no signal; 2 of them add one role every 4 weeks, the rest stay flat.
 * Snapshots are weekly for 250 days.
 */

let db: PGlite;
const now = new Date();
const DAY = 86_400_000;
const dayIso = (daysAgo: number) => new Date(now.getTime() - daysAgo * DAY).toISOString();
const SIGNAL_DAYS_AGO = 150;
const HISTORY_DAYS = 250;
const treated: string[] = [];

async function company(slug: string): Promise<string> {
  const { rows } = await db.query<{ id: string }>(
    `insert into companies (slug, name, ats_provider, ats_token, last_signal_at) values ($1, $1, 'greenhouse', $1, $2) returning id`,
    [slug, dayIso(SIGNAL_DAYS_AGO)],
  );
  return rows[0].id;
}

async function snapshots(companyId: string, openOn: (daysAgo: number) => number): Promise<void> {
  let prev: number | null = null;
  for (let d = HISTORY_DAYS; d >= 0; d -= 7) {
    const open = openOn(d);
    const added = prev === null ? 0 : Math.max(0, open - prev);
    prev = open;
    await db.query(`insert into job_snapshots (company_id, captured_on, open_roles, new_roles) values ($1, $2::date, $3, $4)`, [
      companyId,
      dayIso(d).slice(0, 10),
      open,
      added,
    ]);
  }
}

async function event(companyId: string, kind: string, slug: string, outlets: number): Promise<void> {
  const { rows } = await db.query<{ id: string }>(
    `insert into events (company_id, kind, title, sources_count, confidence, first_seen_at, last_seen_at)
     values ($1, $2, $3, $4, 0.8, $5, $5) returning id`,
    [companyId, kind, `${slug} ${kind}`, outlets, dayIso(SIGNAL_DAYS_AGO)],
  );
  for (let i = 0; i < outlets; i++) {
    await db.query(
      `insert into signals (company_id, source, kind, title, url, published_at, event_id) values ($1, 'news', $2, $3, $4, $5, $6)`,
      [companyId, kind, `${slug} ${kind} ${i}`, `https://news.example.test/${slug}/${i}`, dayIso(SIGNAL_DAYS_AGO - i), rows[0].id],
    );
  }
}

/** Grows by `perWeek` roles a week once the signal has happened. */
const growsAfterSignal = (perWeek: number) => (daysAgo: number) =>
  daysAgo >= SIGNAL_DAYS_AGO ? 5 : 5 + perWeek * Math.floor((SIGNAL_DAYS_AGO - daysAgo) / 7);

beforeAll(async () => {
  db = await openDatabase();
  for (let i = 0; i < 8; i++) {
    const id = await company(`treated-${i}`);
    treated.push(id);
    await event(id, 'funding', `treated-${i}`, 2);
    await snapshots(id, growsAfterSignal(2));
  }
  for (let i = 0; i < 2; i++) {
    const id = await company(`launch-${i}`);
    await event(id, 'launch', `launch-${i}`, 1);
    await snapshots(id, growsAfterSignal(1));
  }
  for (let i = 0; i < 8; i++) {
    const id = await company(`control-${i}`);
    await db.query('update companies set last_signal_at = null where id = $1', [id]);
    await snapshots(id, i < 2 ? (d) => 5 + Math.floor((HISTORY_DAYS - d) / 28) : () => 5);
  }

  // Feedback from one user: relevant on one funded company, not hiring on another.
  const { rows } = await db.query<{ id: string }>(`insert into auth.users (email, password_hash) values ('fb@example.test', 'x') returning id`);
  const user = rows[0].id;
  await db.query(`insert into feedback (user_id, company_id, kind) values ($1, $2, 'relevant'), ($1, $3, 'not_hiring'), ($1, $3, 'relevant')`, [
    user,
    treated[0],
    treated[1],
  ]);
});

afterAll(async () => {
  await db.close();
});

describe('runBacktest', () => {
  let report: BacktestReport;

  beforeAll(async () => {
    report = await runBacktest(db, now);
  });

  it('finds that funded companies hire more than the control group', () => {
    expect(report.insufficient_data).toBe(false);
    const funding = report.by_kind.funding;
    expect(funding).toBeDefined();
    // One observation per company: the two outlets collapse into one event.
    expect(funding?.d30.n).toBe(8);
    expect(funding?.d30.hiring_rate).toBe(1);
    expect(funding?.d30.insufficient_data).toBe(false);
    expect(report.control.d30.insufficient_data).toBe(false);
    expect(report.control.d30.hiring_rate).toBeGreaterThan(0);
    expect(report.control.d30.hiring_rate).toBeLessThan(0.5);
    expect(funding?.d30.lift).toBeGreaterThan(2);
    for (const w of ['d30', 'd60', 'd90'] as const) expect(funding?.[w].n).toBe(8);
  });

  it('reports per source and marks small groups as insufficient instead of guessing', () => {
    expect(report.by_source.news?.d30.n).toBe(10);
    const launch = report.by_kind.launch;
    expect(launch?.d30.n).toBe(2);
    expect(launch?.d30.insufficient_data).toBe(true);
    expect(launch?.d30.lift).toBeNull();
    expect(report.event_priors.launch).toBeUndefined();
  });

  it('learns priors for kinds with enough data, shrunk toward the default for small n', () => {
    const prior = report.event_priors.funding;
    expect(prior).toBeDefined();
    // Funding is the best-performing kind (normalised to 1); with n=8 < 20 it is pulled toward the 0.7 default.
    const w = 8 / SHRINK_N;
    expect(prior).toBeCloseTo(w * 1 + (1 - w) * DEFAULT_EVENT_PRIORS.funding, 3);
  });

  it('measures feedback precision per source', () => {
    expect(report.feedback_precision).toEqual([{ source: 'news', positive: 2, negative: 1, precision: 0.667 }]);
  });

  it('stores the report, and matching reads its priors', async () => {
    const latest = await latestBacktest(db);
    expect(latest).not.toBeNull();
    const priors = await withAdmin((sql) => loadEventPriors(sql), db);
    expect(priors.funding).toBe(report.event_priors.funding);
    expect(await feedbackPrecision(db)).toEqual(report.feedback_precision);
  });
});

describe('runQualityJobs', () => {
  it('runs the backtest even when the coverage report is not installed', async () => {
    const result = await runQualityJobs(db);
    expect(result.backtest.by_kind.funding?.d30.n).toBe(8);
    expect(result.coverageError).toBeNull();
  });
});

describe('computeBacktest (pure)', () => {
  it('says insufficient data honestly when there is no history', () => {
    const core = computeBacktest({ snapshots: [], occurrences: [], now });
    expect(core.insufficient_data).toBe(true);
    expect(core.event_priors).toEqual({});
    expect(core.control.d30).toEqual({ n: 0, hiring_rate: null, avg_new_roles: null, lift: null, insufficient_data: true });
  });

  it('skips windows that have not elapsed yet', () => {
    const snaps = [0, 7, 14].map((d) => ({ company_id: 'c', day: dayIso(14 - d).slice(0, 10), open_roles: 5 + d, new_roles: d ? 7 : 0 }));
    const core = computeBacktest({ snapshots: snaps, occurrences: [{ company_id: 'c', kind: 'funding', source: 'news', at: dayIso(14) }], now });
    expect(core.by_kind.funding?.d30.n).toBe(0);
    expect(core.insufficient_data).toBe(true);
  });

  it('learnPriors ignores insufficient groups and keeps values within 0–1', () => {
    const g = (n: number, rate: number, insufficient = false) => ({ n, hiring_rate: rate, avg_new_roles: 1, lift: null, insufficient_data: insufficient });
    const priors = learnPriors({
      hiring: { d30: g(40, 0.8), d60: g(40, 0.8), d90: g(40, 0.8) },
      launch: { d30: g(40, 0.2), d60: g(40, 0.2), d90: g(40, 0.2) },
      growth: { d30: g(3, 0.9, true), d60: g(3, 0.9, true), d90: g(3, 0.9, true) },
    });
    expect(priors.hiring).toBe(1);
    expect(priors.launch).toBe(0.25);
    expect(priors.growth).toBeUndefined();
  });
});
