import { createHash, timingSafeEqual } from 'node:crypto';
import { NextResponse, type NextRequest } from 'next/server';
import { env, ConfigError } from '@/server/env';
import { runIngest } from '@/server/signals/ingest';
import { syncJobBoards } from '@/server/jobs/sync';
import { recomputeMatchesForAllUsers } from '@/server/matching/recompute';
import { runQualityJobs } from '@/server/quality';
import { withAdmin } from '@/server/db/client';

export const maxDuration = 60;
/** Time kept back for match recomputation and the response after the job-board sync. */
const RESERVED_MS = 12_000;
/** Each board request can still run up to 8 s after the sync stops taking new work. */
const REQUEST_TAIL_MS = 8_000;
export const dynamic = 'force-dynamic';

/** Constant-time comparison of the Bearer token against CRON_SECRET (hashed so lengths always match). */
function isAuthorised(req: NextRequest, secret: string): boolean {
  const header = req.headers.get('authorization') ?? '';
  const match = header.match(/^Bearer\s+(.+)$/);
  if (!match) return false;
  const given = createHash('sha256').update(match[1]).digest();
  const expected = createHash('sha256').update(secret).digest();
  return timingSafeEqual(given, expected);
}

async function handle(req: NextRequest): Promise<NextResponse> {
  let secret: string;
  try {
    secret = env.cronSecret();
  } catch (err) {
    if (err instanceof ConfigError) return NextResponse.json({ error: 'Cron is not configured.' }, { status: 503 });
    throw err;
  }
  if (!isAuthorised(req, secret)) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  const started = Date.now();
  try {
    const ingest = await runIngest({ triggeredBy: null });
    const budget = maxDuration * 1000 - (Date.now() - started) - RESERVED_MS - REQUEST_TAIL_MS;
    let jobs: Awaited<ReturnType<typeof syncJobBoards>> | { skipped: string } = { skipped: 'no time left' };
    if (budget >= 3_000) {
      const syncStarted = new Date().toISOString();
      try {
        const result = await syncJobBoards({ timeBudgetMs: budget });
        jobs = result;
        await logJobBoardRun(syncStarted, result.errors > 0 ? 'error' : 'ok', result.synced, result.hiringSignals,
          result.errors > 0 ? `${result.errors} job board(s) failed` : null);
      } catch (err) {
        console.error('[cron/ingest] job-board sync failed', err);
        jobs = { skipped: 'job-board sync failed' };
        await logJobBoardRun(syncStarted, 'error', 0, 0, err instanceof Error ? err.message : String(err));
      }
    }
    const matching = await recomputeMatchesForAllUsers();
    // Backtest + coverage reports feed the quality page and the learned event priors. Never fail the run on them.
    const quality = await runQualityJobs().then(
      (r) => ({ ok: true as const, backtest: !!r.backtest, coverage: !!r.coverage }),
      (err: unknown) => ({ ok: false as const, error: err instanceof Error ? err.message : String(err) }),
    );
    return NextResponse.json({ ok: true, durationMs: Date.now() - started, runs: ingest.runs, jobs, matching, quality });
  } catch (err) {
    console.error('[cron/ingest] failed', err);
    return NextResponse.json({ ok: false, error: 'Ingest failed. Check the server logs and ingest_runs.' }, { status: 500 });
  }
}

export const GET = handle;
export const POST = handle;

/** Record the job-board sync in ingest_runs so the quality page shows its health next to the other sources. */
async function logJobBoardRun(startedAt: string, status: 'ok' | 'error', found: number, inserted: number, error: string | null) {
  try {
    await withAdmin((sql) =>
      sql.run(
        `insert into ingest_runs (source, status, found, inserted, error, started_at, finished_at)
         values ('ats', $1, $2, $3, $4, $5, now())`,
        [status, found, inserted, error, startedAt],
      ),
    );
  } catch (err) {
    console.error('[cron/ingest] could not log the job-board run', err);
  }
}
