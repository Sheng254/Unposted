import 'server-only';
import type { Sql } from '../db/client';
import { UpstreamError } from '../action-result';
import type { CompanyRow, OutreachRow, OutreachStage, SignalRow } from '@/lib/database.types';

/** RLS reads for outreach. Pass `session.db`; userId filters are defence in depth on top of RLS. */

export type OutreachCompany = Pick<CompanyRow, 'id' | 'name' | 'slug' | 'website'>;
export type OutreachWithCompany = OutreachRow & { company: OutreachCompany | null };

const WITH_COMPANY = `
  select o.*,
         case when c.id is null then null
              else json_build_object('id', c.id, 'name', c.name, 'slug', c.slug, 'website', c.website)
         end as company
    from outreach o
    left join companies c on c.id = o.company_id`;
const DAY_MS = 24 * 3600_000;

function fail(what: string, err: unknown): never {
  console.error(`[outreach] ${what} failed`, err instanceof Error ? err.message : err);
  throw new UpstreamError('Could not load your outreach. Refresh the page to try again.');
}

async function guard<T>(what: string, run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (err) {
    fail(what, err);
  }
}

export async function listOutreach(db: Sql, userId: string, opts: { stage?: OutreachStage } = {}): Promise<OutreachWithCompany[]> {
  return guard('list', () =>
    opts.stage
      ? db.many<OutreachWithCompany>(
          `${WITH_COMPANY} where o.user_id = $1 and o.stage = $2 order by o.updated_at desc limit 500`,
          [userId, opts.stage],
        )
      : db.many<OutreachWithCompany>(`${WITH_COMPANY} where o.user_id = $1 order by o.updated_at desc limit 500`, [userId]),
  );
}

export async function getOutreach(
  db: Sql,
  userId: string,
  id: string,
): Promise<{ outreach: OutreachRow; company: CompanyRow; signal: SignalRow | null } | null> {
  const outreach = await guard('get', () =>
    db.one<OutreachRow>('select * from outreach where user_id = $1 and id = $2', [userId, id]),
  );
  if (!outreach) return null;

  const [company, signal] = await Promise.all([
    guard('get company', () => db.one<CompanyRow>('select * from companies where id = $1', [outreach.company_id])),
    outreach.signal_id
      ? guard('get signal', () => db.one<SignalRow>('select * from signals where id = $1', [outreach.signal_id]))
      : Promise.resolve(null),
  ]);
  if (!company) return null;
  return { outreach, company, signal };
}

export interface TodayQueue {
  /** Sent first notes whose follow-up date has passed and that have no follow-up draft waiting. */
  followUpsDue: OutreachWithCompany[];
  /** Follow-up drafts whose parent's follow-up date has passed. */
  followUpsReady: OutreachWithCompany[];
  drafts: OutreachWithCompany[];
  inDrafts: OutreachWithCompany[];
  sentLast7d: number;
  repliedTotal: number;
}

export async function getTodayQueue(db: Sql, userId: string): Promise<TodayQueue> {
  const now = new Date().toISOString();
  const weekAgo = new Date(Date.now() - 7 * DAY_MS).toISOString();
  return guard('today', async () => {
    const [followUpsDue, followUpsReady, drafts, inDrafts, sent, replied] = await Promise.all([
      db.many<OutreachWithCompany>(
        `${WITH_COMPANY} where o.user_id = $1 and o.stage = 'sent' and o.parent_id is null
            and o.follow_up_at is not null and o.follow_up_at <= $2
            and not exists (select 1 from outreach f where f.parent_id = o.id and f.stage in ('draft', 'in_drafts'))
          order by o.follow_up_at asc limit 20`,
        [userId, now],
      ),
      db.many<OutreachWithCompany>(
        `${WITH_COMPANY} join outreach p on p.id = o.parent_id
          where o.user_id = $1 and o.stage in ('draft', 'in_drafts') and p.stage = 'sent'
            and p.follow_up_at is not null and p.follow_up_at <= $2
          order by p.follow_up_at asc limit 20`,
        [userId, now],
      ),
      db.many<OutreachWithCompany>(
        `${WITH_COMPANY} where o.user_id = $1 and o.stage = 'draft' and o.parent_id is null order by o.updated_at desc limit 5`,
        [userId],
      ),
      db.many<OutreachWithCompany>(
        `${WITH_COMPANY} where o.user_id = $1 and o.stage = 'in_drafts' order by o.updated_at desc limit 5`,
        [userId],
      ),
      db.one<{ n: number }>('select count(*)::int as n from outreach where user_id = $1 and sent_at >= $2', [userId, weekAgo]),
      db.one<{ n: number }>(`select count(*)::int as n from outreach where user_id = $1 and stage = 'replied' and parent_id is null`, [userId]),
    ]);
    return {
      followUpsDue,
      followUpsReady,
      drafts,
      inDrafts,
      sentLast7d: sent?.n ?? 0,
      repliedTotal: replied?.n ?? 0,
    };
  });
}

/** The first note and its follow-ups, oldest first. `rootId` may be any message in the thread. */
export async function getOutreachThread(db: Sql, userId: string, id: string): Promise<OutreachRow[]> {
  return guard('thread', () =>
    db.many<OutreachRow>(
      `with root as (select coalesce(parent_id, id) as id from outreach where user_id = $1 and id = $2)
       select o.* from outreach o, root
        where o.user_id = $1 and (o.id = root.id or o.parent_id = root.id)
        order by o.sequence asc, o.created_at asc`,
      [userId, id],
    ),
  );
}

export interface SendAllowance {
  sentLast24h: number;
  limit: number;
  remaining: number;
}

export async function countSentSince(db: Sql, userId: string, sinceMs: number): Promise<number> {
  const row = await guard('count sent', () =>
    db.one<{ n: number }>('select count(*)::int as n from outreach where user_id = $1 and sent_at >= $2', [
      userId,
      new Date(sinceMs).toISOString(),
    ]),
  );
  return row?.n ?? 0;
}

export async function getSendAllowance(db: Sql, userId: string, limit: number): Promise<SendAllowance> {
  const sentLast24h = await countSentSince(db, userId, Date.now() - DAY_MS);
  return { sentLast24h, limit, remaining: Math.max(0, limit - sentLast24h) };
}

/**
 * How many other people may be writing to one company at a time (see migration 0006 for what counts).
 * Keeps a shared server from sending ten candidates' notes to the same company in the same month.
 */
export const COMPANY_OUTREACH_LIMIT = Math.max(1, Number(process.env.COMPANY_OUTREACH_LIMIT) || 3);

/** Other people currently writing to this company. A count only: RLS hides who they are. */
export async function countOthersWritingTo(db: Sql, companyId: string): Promise<number> {
  const row = await guard('count others', () =>
    db.one<{ n: number }>('select public.company_outreach_others($1) as n', [companyId]),
  );
  return row?.n ?? 0;
}

export async function isCompanyFull(db: Sql, companyId: string): Promise<boolean> {
  return (await countOthersWritingTo(db, companyId)) >= COMPANY_OUTREACH_LIMIT;
}
