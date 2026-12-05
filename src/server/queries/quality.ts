import 'server-only';
import type { FeedbackKind, QualityReportRow } from '@/lib/database.types';
import type { Sql } from '@/server/db/client';

/** Latest report of each kind shown on the Signal quality page. Called with `session.db` (RLS: readable when signed in). */
export async function getLatestQualityReports(db: Sql): Promise<{ coverage: QualityReportRow | null; backtest: QualityReportRow | null }> {
  const [coverage, backtest] = await Promise.all([
    db.one<QualityReportRow>(`select * from quality_reports where kind = 'coverage' order by created_at desc limit 1`),
    db.one<QualityReportRow>(`select * from quality_reports where kind = 'backtest' order by created_at desc limit 1`),
  ]);
  return { coverage, backtest };
}

/** First day of job-board history, which bounds how soon the outcome backtest can say anything. */
export async function getFirstSnapshotDay(db: Sql): Promise<string | null> {
  const row = await db.one<{ day: string | null }>('select min(captured_on)::text as day from job_snapshots');
  return row?.day ?? null;
}

/** How many times the user gave each kind of feedback. RLS limits this to their own rows. */
export async function getMyFeedbackCounts(db: Sql, userId: string): Promise<Partial<Record<FeedbackKind, number>>> {
  const rows = await db.many<{ kind: FeedbackKind; n: number }>(
    'select kind, count(*)::int as n from feedback where user_id = $1 group by kind',
    [userId],
  );
  return Object.fromEntries(rows.map((r) => [r.kind, r.n]));
}

/** Feedback kinds the user has given for one company. */
export async function getMyCompanyFeedback(db: Sql, userId: string, companyId: string): Promise<FeedbackKind[]> {
  const rows = await db.many<{ kind: FeedbackKind }>('select kind from feedback where user_id = $1 and company_id = $2', [
    userId,
    companyId,
  ]);
  return rows.map((r) => r.kind);
}
