import { describe, expect, it } from 'vitest';
import { openDatabase } from '@/server/db/client';
import { runIngest } from '@/server/signals/ingest';
import { syncJobBoards } from './sync';

/**
 * Real end-to-end: ingest live signals (sources that need no database besides the in-memory one), then discover and
 * sync the companies' public job boards. Run with LIVE=1.
 */
describe.skipIf(process.env.LIVE !== '1')('live job boards', () => {
  it('discovers real boards and syncs their jobs', async () => {
    const db = await openDatabase();
    try {
      const { runs } = await runIngest({ triggeredBy: null, sources: ['hackernews', 'hn_hiring', 'rss'] }, db);
      console.log('[live ats] ingest', JSON.stringify(runs));

      const started = Date.now();
      const res = await syncJobBoards({ db, timeBudgetMs: 60_000 });
      console.log('[live ats] sync', JSON.stringify(res), 'in', Date.now() - started, 'ms');

      const { rows } = await db.query<Record<string, number>>(
        `select (select count(*)::int from companies) as companies,
                (select count(*)::int from companies where ats_provider in ('greenhouse','lever','ashby')) as with_board,
                (select count(*)::int from companies where ats_provider = 'none') as no_board,
                (select count(*)::int from companies where ats_provider = 'greenhouse') as greenhouse,
                (select count(*)::int from companies where ats_provider = 'lever') as lever,
                (select count(*)::int from companies where ats_provider = 'ashby') as ashby,
                (select count(*)::int from jobs) as jobs,
                (select count(*)::int from job_snapshots) as snapshots,
                (select count(*)::int from companies where location_source = 'ats') as located_by_ats,
                (select count(*)::int from signals where source = 'ats') as ats_signals`,
      );
      console.log('[live ats] db', JSON.stringify(rows[0]));
      const boards = await db.query<{ name: string; ats_provider: string; ats_token: string; hq_city: string; hq_country: string; open: number }>(
        `select c.name, c.ats_provider, c.ats_token, c.hq_city, c.hq_country,
                (select count(*)::int from jobs j where j.company_id = c.id and j.closed_at is null) as open
           from companies c where ats_provider in ('greenhouse','lever','ashby') order by open desc`,
      );
      for (const b of boards.rows) console.log('[live ats] board', JSON.stringify(b));
      const sig = await db.query<{ title: string }>(`select title from signals where source = 'ats'`);
      for (const s of sig.rows) console.log('[live ats] signal', s.title);
      expect(res.probed).toBeGreaterThan(0);
    } finally {
      await db.close();
    }
  }, 180_000);
});
