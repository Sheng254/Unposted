import 'server-only';
import type { PGlite } from '@electric-sql/pglite';
import { runBacktest, type BacktestReport } from './backtest';
import { computeCoverageReport, saveCoverageReport } from './coverage';

export { runBacktest, feedbackPrecision, latestBacktest, computeBacktest, learnPriors, type BacktestReport, type FeedbackPrecision } from './backtest';

export interface QualityJobsResult {
  backtest: BacktestReport;
  /** The coverage report, or null when it failed. */
  coverage: Awaited<ReturnType<typeof computeCoverageReport>> | null;
  /** Set when the coverage report failed; the backtest still ran. */
  coverageError: string | null;
}

/**
 * Recompute the signal-quality reports (run after ingest / on a schedule): the outcome backtest,
 * and the coverage report. One failing does not stop the other.
 */
export async function runQualityJobs(db?: PGlite): Promise<QualityJobsResult> {
  let coverage: QualityJobsResult['coverage'] = null;
  let coverageError: string | null = null;
  try {
    coverage = await computeCoverageReport(db);
    await saveCoverageReport(coverage, db);
  } catch (err) {
    coverageError = err instanceof Error ? err.message : String(err);
    console.error('[quality] coverage report failed:', coverageError);
  }
  const backtest = await runBacktest(db);
  return { backtest, coverage, coverageError };
}
