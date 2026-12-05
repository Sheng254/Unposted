import 'server-only';
import { withAdmin } from '../db/client';
import type { OutreachRow } from '@/lib/database.types';
import { getProvider } from './index';
import type { FoundReply } from './types';

/**
 * Reply detection: looks in the connected inbox for mail from people the user emailed,
 * and marks those threads Replied. Uses only what the provider's granted access allows.
 */

const LOOKBACK_MAX_DAYS = 90;
const DAY_MS = 24 * 3600_000;

export type SentRow = Pick<OutreachRow, 'id' | 'parent_id' | 'recipient_email' | 'sent_at' | 'message_id' | 'thread_id'>;

export interface ReplyCheckResult {
  /** False when the connected mailbox can't read the inbox (e.g. Gmail without read access). */
  supported: boolean;
  /** Sent notes we looked for replies to. */
  checked: number;
  /** Threads newly marked Replied. */
  replied: number;
}

/**
 * Matches replies to sent notes. A reply counts when it comes from the note's recipient after the
 * note was sent, or sits in the same provider thread. Returns root outreach id → earliest reply time.
 */
export function matchReplies(rows: SentRow[], replies: FoundReply[]): Map<string, string> {
  const out = new Map<string, string>();
  for (const row of rows) {
    if (!row.sent_at) continue;
    const sentAt = Date.parse(row.sent_at);
    const to = row.recipient_email.trim().toLowerCase();
    const ids = new Set([row.thread_id, row.message_id].filter((v): v is string => !!v));
    for (const reply of replies) {
      const at = Date.parse(reply.date);
      if (!Number.isFinite(at) || at <= sentAt) continue;
      const sameSender = reply.from === to;
      const sameThread = !!reply.threadId && ids.has(reply.threadId);
      if (!sameSender && !sameThread) continue;
      const root = row.parent_id ?? row.id;
      const prev = out.get(root);
      if (!prev || at < Date.parse(prev)) out.set(root, new Date(at).toISOString());
    }
  }
  return out;
}

export async function checkRepliesForUser(userId: string): Promise<ReplyCheckResult> {
  const provider = await getProvider(userId);
  if (!provider.canReadReplies) return { supported: false, checked: 0, replied: 0 };

  const floor = new Date(Date.now() - LOOKBACK_MAX_DAYS * DAY_MS).toISOString();
  const rows = await withAdmin((sql) =>
    sql.many<SentRow>(
      `select id, parent_id, recipient_email, sent_at, message_id, thread_id
         from outreach
        where user_id = $1 and stage = 'sent' and sent_at is not null and sent_at >= $2 and btrim(recipient_email) <> ''
        order by sent_at asc`,
      [userId, floor],
    ),
  );
  if (rows.length === 0) return { supported: true, checked: 0, replied: 0 };

  const since = rows[0].sent_at ?? floor;
  const replies = await provider.findReplies(since, rows.map((r) => r.recipient_email));
  const matched = matchReplies(rows, replies);
  let replied = 0;
  for (const [rootId, at] of matched) {
    // Server-confirmed transition, scoped to this user; replied threads no longer need reminders.
    const n = await withAdmin((sql) =>
      sql.run(
        `update outreach set stage = 'replied', replied_at = $3, follow_up_at = null
          where user_id = $1 and (id = $2 or parent_id = $2) and stage = 'sent'`,
        [userId, rootId, at],
      ),
    );
    if (n > 0) replied++;
  }
  return { supported: true, checked: rows.length, replied };
}

/** For cron: every user with a connected mailbox and recent sent notes. One failure never stops the rest. */
export async function checkRepliesForAllUsers(): Promise<{ users: number; replied: number; failed: number }> {
  const floor = new Date(Date.now() - LOOKBACK_MAX_DAYS * DAY_MS).toISOString();
  const users = await withAdmin((sql) =>
    sql.many<{ user_id: string }>(
      `select distinct m.user_id
         from mail_accounts m
         join outreach o on o.user_id = m.user_id
        where o.stage = 'sent' and o.sent_at >= $1`,
      [floor],
    ),
  );
  let replied = 0;
  let failed = 0;
  for (const { user_id: userId } of users) {
    try {
      replied += (await checkRepliesForUser(userId)).replied;
    } catch (err) {
      failed++;
      console.error('[replies] check failed for a user', err instanceof Error ? err.message : err);
    }
  }
  return { users: users.length, replied, failed };
}
