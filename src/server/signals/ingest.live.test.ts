import { describe, expect, it } from 'vitest';
import { openDatabase } from '@/server/db/client';
import { runIngest } from './ingest';

/** Real end-to-end ingest against live Hacker News into an in-memory database. Run with LIVE_INGEST=1. */
describe.skipIf(process.env.LIVE_INGEST !== '1')('live ingest', () => {
  it('stores real companies and signals from Hacker News', async () => {
    const db = await openDatabase();
    try {
      const { runs } = await runIngest({ triggeredBy: null, sources: ['hackernews'] }, db);
      const { rows } = await db.query<{ companies: number; signals: number; runs: number }>(
        `select (select count(*)::int from companies) as companies,
                (select count(*)::int from signals) as signals,
                (select count(*)::int from ingest_runs where status = 'ok' and finished_at is not null) as runs`,
      );
      console.log('[live ingest]', JSON.stringify({ summary: runs, ...rows[0] }));
      expect(runs).toHaveLength(1);
      expect(runs[0].status).toBe('ok');
      expect(rows[0].companies).toBeGreaterThan(0);
      expect(rows[0].signals).toBe(runs[0].inserted);
      expect(rows[0].runs).toBe(1);

      // A second run must not duplicate anything.
      const again = await runIngest({ triggeredBy: null, sources: ['hackernews'] }, db);
      const { rows: after } = await db.query<{ n: number }>('select count(*)::int as n from signals');
      console.log('[live ingest] second run', JSON.stringify(again.runs), 'signals now', after[0].n);
      expect(after[0].n).toBe(rows[0].signals + again.runs[0].inserted);
    } finally {
      await db.close();
    }
  }, 120_000);
});
