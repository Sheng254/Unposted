'use server';

import { revalidatePath } from 'next/cache';
import { z, ZodError } from 'zod';
import { requireUser, type Session } from '../auth';
import { LimitError, UpstreamError, runAction, type ActionResult } from '../action-result';
import { withAdmin } from '../db/client';
import { draftPitch, type Pitch } from '../llm/prompts/pitch';
import { draftFollowUp } from '../llm/prompts/follow-up';
import { getProvider, type MailProvider, type OutgoingMessage } from '../mail';
import { checkRepliesForUser } from '../mail/replies';
import { PROVIDER_NAME } from '../mail/types';
import { replySubject } from '../mail/util';
import { countSentSince, isCompanyFull } from '../queries/outreach';
import { isValidEmail, runPreSendChecks } from '@/lib/checks';
import type { CompanyRow, MatchRow, OutreachRow, SignalRow } from '@/lib/database.types';

const DAY_MS = 24 * 3600_000;
const COOLDOWN_DAYS = 30;
const DEFAULT_FOLLOW_UP_DAYS = 5;
/** Day 5 after the first note, then day 12 (7 days after the first follow-up). */
const NEXT_FOLLOW_UP_DAYS = 7;
const MAX_FOLLOW_UPS = 2;

/**
 * One mail action per user at a time (in this process), so a double click or two tabs can't
 * send the same note twice or slip past the daily cap between the check and the send.
 */
const mailBusy = new Set<string>();

async function exclusiveMail<T>(userId: string, fn: () => Promise<T>): Promise<T> {
  if (mailBusy.has(userId)) {
    throw new LimitError('Another save or send is still in progress. Wait a moment, then refresh the page.');
  }
  mailBusy.add(userId);
  try {
    return await fn();
  } finally {
    mailBusy.delete(userId);
  }
}

const idSchema = z.string().uuid('That outreach item could not be found.');
const companyIdSchema = z.string().uuid('That company could not be found.');

function invalid(message: string): ZodError {
  return new ZodError([{ code: 'custom', path: [], message }]);
}

function refresh(id?: string) {
  revalidatePath('/outreach');
  if (id) revalidatePath(`/outreach/${id}`);
  revalidatePath('/today');
}

async function loadOwn(session: Session, id: string): Promise<OutreachRow> {
  const row = await session.db.one<OutreachRow>('select * from outreach where id = $1 and user_id = $2', [id, session.userId]);
  if (!row) throw invalid('That outreach item no longer exists.');
  return row;
}

async function generateForCompany(session: Session, companyId: string): Promise<{ pitch: Pitch; signalId: string }> {
  const db = session.db;
  const [company, signals, match] = await Promise.all([
    db.one<CompanyRow>('select * from companies where id = $1', [companyId]),
    db.many<SignalRow>('select * from signals where company_id = $1 order by published_at desc limit 5', [companyId]),
    db.one<MatchRow>('select * from matches where user_id = $1 and company_id = $2', [session.userId, companyId]),
  ]);
  if (!company) throw invalid('That company could not be found.');
  if (signals.length === 0) throw invalid(`There are no recent signals for ${company.name} to write about yet.`);
  if (!session.profile.full_name.trim()) throw invalid('Add your name in Profile first so the note can be signed.');

  const pitch = await draftPitch({
    userId: session.userId,
    profile: session.profile,
    company,
    signals,
    match,
  });
  return { pitch, signalId: signals[0].id };
}

/** How long a new draft holds its spot at a company. Matches migration 0006. */
const DRAFT_HOLD_DAYS = 7;

/** Blocks a new first note when enough other people are already writing to the company. Follow-ups are never blocked. */
async function enforceCompanyLimit(session: Session, companyId: string): Promise<void> {
  if (await isCompanyFull(session.db, companyId)) {
    throw new LimitError(
      'Other people using Unposted are already writing to this company, so it’s paused for now. Try another company, or check back in a couple of weeks.',
    );
  }
}

/**
 * A first note that has held its spot since it was drafted can always be saved or sent. Only a draft
 * left longer than the hold, and never saved to a mailbox, has to check again.
 */
async function enforceCompanyLimitOnSend(session: Session, row: OutreachRow): Promise<void> {
  if (row.parent_id || row.draft_id) return;
  if (Date.now() - Date.parse(row.created_at) < DRAFT_HOLD_DAYS * DAY_MS) return;
  await enforceCompanyLimit(session, row.company_id);
}

function notesFor(pitch: Pitch): string {
  return [
    pitch.angle ? `Angle: ${pitch.angle}` : '',
    !pitch.recipientName && pitch.suggestedRole ? `Who to contact: look for the ${pitch.suggestedRole}.` : '',
  ]
    .filter(Boolean)
    .join('\n');
}

export async function createDraft(companyId: string): Promise<ActionResult<{ id: string; suggestedRole: string }>> {
  return runAction(async () => {
    const id = companyIdSchema.parse(companyId);
    const session = await requireUser();
    // Checked before the AI call, so a paused company costs nothing.
    await enforceCompanyLimit(session, id);
    const { pitch, signalId } = await generateForCompany(session, id);
    // Inserted as the user so the RLS insert policy (own row, stage draft) applies.
    const row = await session.db.one<{ id: string }>(
      `insert into outreach (user_id, company_id, signal_id, subject, body, recipient_name, recipient_role, notes)
       values ($1, $2, $3, $4, $5, $6, $7, $8) returning id`,
      [session.userId, id, signalId, pitch.subject, pitch.body, pitch.recipientName, pitch.recipientRole, notesFor(pitch)],
    );
    if (!row) throw new Error('insert outreach: no row returned');
    refresh(row.id);
    return { id: row.id, suggestedRole: pitch.suggestedRole };
  });
}

const draftUpdateSchema = z.object({
  subject: z.string().max(200, 'Keep the subject under 200 characters.'),
  body: z.string().max(5000, 'Keep the message under 5,000 characters.'),
  recipient_name: z.string().trim().max(120, 'Recipient name is too long.'),
  recipient_email: z
    .string()
    .trim()
    .max(254)
    .refine((v) => v === '' || isValidEmail(v), 'Enter a valid recipient email address, or leave it blank for now.'),
  recipient_role: z.string().trim().max(120, 'Recipient role is too long.'),
  notes: z.string().max(2000, 'Keep notes under 2,000 characters.'),
});

export async function updateDraft(id: string, input: z.input<typeof draftUpdateSchema>): Promise<ActionResult> {
  return runAction(async () => {
    const outreachId = idSchema.parse(id);
    const fields = draftUpdateSchema.parse(input);
    const session = await requireUser();
    const row = await loadOwn(session, outreachId);
    if (row.stage !== 'draft' && row.stage !== 'in_drafts') {
      throw invalid('This message has already been sent, so it can no longer be edited. You can still edit notes from the tracker.');
    }
    await session.db.run(
      `update outreach
          set subject = $3, body = $4, recipient_name = $5, recipient_email = $6, recipient_role = $7, notes = $8
        where id = $1 and user_id = $2`,
      [outreachId, session.userId, fields.subject, fields.body, fields.recipient_name, fields.recipient_email, fields.recipient_role, fields.notes],
    );
    refresh(outreachId);
    return undefined;
  });
}

export async function regenerateDraft(id: string): Promise<ActionResult<{ suggestedRole: string }>> {
  return runAction(async () => {
    const outreachId = idSchema.parse(id);
    const session = await requireUser();
    const row = await loadOwn(session, outreachId);
    if (row.stage !== 'draft' && row.stage !== 'in_drafts') throw invalid('Only unsent drafts can be rewritten.');
    const { pitch } = await generateForCompany(session, row.company_id);
    await session.db.run(
      `update outreach set subject = $3, body = $4, recipient_name = $5, recipient_role = $6, notes = $7
        where id = $1 and user_id = $2`,
      [
        outreachId,
        session.userId,
        pitch.subject,
        pitch.body,
        // Keep anything the user typed about the recipient; fill gaps from the signal.
        row.recipient_name || pitch.recipientName,
        row.recipient_role || pitch.recipientRole,
        row.notes || notesFor(pitch),
      ],
    );
    refresh(outreachId);
    return { suggestedRole: pitch.suggestedRole };
  });
}

async function assertSendable(row: OutreachRow): Promise<string> {
  if (row.stage !== 'draft' && row.stage !== 'in_drafts') throw invalid('This message has already been sent.');
  const email = row.recipient_email.trim();
  if (!isValidEmail(email)) throw invalid('Add a valid recipient email address first.');
  const checks = runPreSendChecks({ subject: row.subject, body: row.body, recipientEmail: email });
  const blocking = checks.items.filter((i) => i.level === 'block');
  if (blocking.length) {
    throw invalid(`Fix this before continuing: ${blocking.map((b) => (b.detail ? `${b.label} (${b.detail})` : b.label)).join('; ')}.`);
  }
  return email;
}

/** "your Gmail Drafts", "your Outlook Drafts", or "your Drafts folder" for IMAP. */
function draftsPlace(provider: MailProvider): string {
  return provider.kind === 'imap' ? 'your Drafts folder' : `your ${PROVIDER_NAME[provider.kind]} Drafts`;
}

function sentFrom(provider: MailProvider): string {
  return provider.kind === 'imap' ? provider.email : `your ${PROVIDER_NAME[provider.kind]}`;
}

/** Threading hints for a follow-up: reply to the latest sent message in the thread, keep the root's thread id. */
async function threadHints(session: Session, row: OutreachRow): Promise<OutgoingMessage['replyTo']> {
  if (!row.parent_id) return undefined;
  const sent = await session.db.many<Pick<OutreachRow, 'id' | 'message_id' | 'thread_id' | 'sequence'>>(
    `select id, message_id, thread_id, sequence from outreach
      where user_id = $1 and (id = $2 or parent_id = $2) and sent_at is not null and sequence < $3
      order by sequence desc`,
    [session.userId, row.parent_id, row.sequence],
  );
  const root = sent.find((s) => s.id === row.parent_id);
  const latest = sent[0];
  if (!latest) return undefined;
  return { messageId: latest.message_id, threadId: root?.thread_id ?? latest.thread_id };
}

async function outgoing(session: Session, row: OutreachRow, to: string): Promise<OutgoingMessage> {
  return { to, toName: row.recipient_name, subject: row.subject, text: row.body, replyTo: await threadHints(session, row) };
}

export async function saveToDrafts(id: string): Promise<ActionResult<{ draftId: string; place: string }>> {
  return runAction(async () => {
    const outreachId = idSchema.parse(id);
    const session = await requireUser();
    return exclusiveMail(session.userId, async () => {
      const row = await loadOwn(session, outreachId);
      const to = await assertSendable(row);
      await enforceCompanyLimitOnSend(session, row);
      const provider = await getProvider(session.userId);

      // Always a fresh draft; if one existed, its id is replaced (the old copy stays in the mailbox untouched).
      const draft = await provider.saveDraft(await outgoing(session, row, to));
      try {
        // Confirmed mail transition: only the server may set in_drafts (the stage guard blocks users).
        await withAdmin((sql) =>
          sql.run(
            `update outreach set stage = 'in_drafts', draft_id = $3, message_id = $4, thread_id = $5, mail_provider = $6
              where id = $1 and user_id = $2`,
            [outreachId, session.userId, draft.draftId, draft.messageId ?? null, draft.threadId ?? null, provider.kind],
          ),
        );
      } catch (err) {
        console.error('[outreach] draft saved but status update failed', err instanceof Error ? err.message : err);
        throw new UpstreamError(`The draft is in ${draftsPlace(provider)}, but we could not update its status here. Refresh to try again.`);
      }
      refresh(outreachId);
      return { draftId: draft.draftId, place: draftsPlace(provider) };
    });
  });
}

async function enforceDailyCap(session: Session): Promise<void> {
  const limit = session.profile.daily_send_limit;
  const sent = await countSentSince(session.db, session.userId, Date.now() - DAY_MS);
  if (sent >= limit) {
    throw new LimitError(`You've sent ${sent} messages in the last 24 hours, your daily limit of ${limit}. Save this one to Drafts and send it tomorrow, or raise the limit in Settings.`);
  }
}

/** One email per person per 30 days, except follow-ups in the same thread. */
async function enforceCooldown(session: Session, row: OutreachRow, email: string): Promise<void> {
  const since = new Date(Date.now() - COOLDOWN_DAYS * DAY_MS).toISOString();
  const rootId = row.parent_id ?? row.id;
  const previous = await session.db.one<{ sent_at: string | null }>(
    `select sent_at from outreach
      where user_id = $1 and id <> $2 and id <> $3 and parent_id is distinct from $3
        and sent_at >= $4 and lower(btrim(recipient_email)) = $5
      order by sent_at desc limit 1`,
    [session.userId, row.id, rootId, since, email.toLowerCase()],
  );
  if (previous?.sent_at) {
    const sentOn = new Date(previous.sent_at);
    const allowedOn = new Date(sentOn.getTime() + COOLDOWN_DAYS * DAY_MS);
    const fmt = (d: Date) => d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
    throw new LimitError(`You already emailed ${email} on ${fmt(sentOn)}. To avoid looking like spam, you can email them again from ${fmt(allowedOn)}.`);
  }
}

export async function sendNow(id: string): Promise<ActionResult<{ sentAt: string; followUpAt: string | null }>> {
  return runAction(async () => {
    const outreachId = idSchema.parse(id);
    const session = await requireUser();
    return exclusiveMail(session.userId, async () => {
      const row = await loadOwn(session, outreachId);
      const to = await assertSendable(row);
      const provider = await getProvider(session.userId);
      await enforceDailyCap(session);
      await enforceCooldown(session, row, to);
      await enforceCompanyLimitOnSend(session, row);

      const sent = await provider.send(await outgoing(session, row, to));
      const sentAt = new Date().toISOString();
      const isFollowUp = row.parent_id !== null;
      const followUpAt = isFollowUp
        ? null
        : row.follow_up_at && Date.parse(row.follow_up_at) > Date.now()
          ? row.follow_up_at
          : new Date(Date.now() + DEFAULT_FOLLOW_UP_DAYS * DAY_MS).toISOString();
      const nextRootFollowUp = row.sequence < MAX_FOLLOW_UPS ? new Date(Date.now() + NEXT_FOLLOW_UP_DAYS * DAY_MS).toISOString() : null;
      try {
        // Confirmed mail transition: only the server may set sent (the stage guard blocks users).
        await withAdmin(async (sql) => {
          await sql.run(
            `update outreach set stage = 'sent', sent_at = $3, follow_up_at = $4, message_id = $5, thread_id = $6, mail_provider = $7
              where id = $1 and user_id = $2`,
            [outreachId, session.userId, sentAt, followUpAt, sent.messageId, sent.threadId ?? null, provider.kind],
          );
          // Follow-up reminders live on the first note: next one 7 days later, none after the last.
          if (isFollowUp) {
            await sql.run(`update outreach set follow_up_at = $3 where id = $1 and user_id = $2 and stage = 'sent'`, [
              row.parent_id,
              session.userId,
              nextRootFollowUp,
            ]);
          }
        });
      } catch (err) {
        console.error('[outreach] sent but status update failed', err instanceof Error ? err.message : err);
        throw new UpstreamError(`Your message was sent from ${sentFrom(provider)}, but we could not mark it as sent here. Refresh before sending again.`);
      }
      refresh(outreachId);
      if (row.parent_id) refresh(row.parent_id);
      return { sentAt, followUpAt: isFollowUp ? nextRootFollowUp : followUpAt };
    });
  });
}

/**
 * Drafts a short follow-up to a sent note, as a new outreach row in the same thread
 * (parent_id = the first note). It shows up on Today when the first note's follow-up date arrives.
 * Returns the existing follow-up draft instead of writing a second one.
 */
export async function createFollowUp(id: string): Promise<ActionResult<{ id: string; existing: boolean }>> {
  return runAction(async () => {
    const outreachId = idSchema.parse(id);
    const session = await requireUser();
    const row = await loadOwn(session, outreachId);
    const root = row.parent_id ? await loadOwn(session, row.parent_id) : row;
    if (root.stage === 'replied') throw invalid('They’ve already replied, so there’s no need for a follow-up.');
    if (root.stage === 'closed') throw invalid('This thread is closed. Reopen it as a draft first if you want to follow up.');
    if (root.stage !== 'sent' || !root.sent_at) throw invalid('Send the first note before drafting a follow-up.');
    if (!session.profile.full_name.trim()) throw invalid('Add your name in Profile first so the follow-up can be signed.');

    const followUps = await session.db.many<Pick<OutreachRow, 'id' | 'stage' | 'sequence'>>(
      'select id, stage, sequence from outreach where user_id = $1 and parent_id = $2 order by sequence asc',
      [session.userId, root.id],
    );
    const waiting = followUps.find((f) => f.stage === 'draft' || f.stage === 'in_drafts');
    if (waiting) return { id: waiting.id, existing: true };
    if (followUps.length >= MAX_FOLLOW_UPS) {
      throw invalid('You’ve already followed up twice. If they haven’t replied, it’s usually best to move on to the next company.');
    }

    const [company, signal] = await Promise.all([
      session.db.one<Pick<CompanyRow, 'name'>>('select name from companies where id = $1', [root.company_id]),
      root.signal_id
        ? session.db.one<Pick<SignalRow, 'kind' | 'title' | 'summary'>>('select kind, title, summary from signals where id = $1', [root.signal_id])
        : Promise.resolve(null),
    ]);
    if (!company) throw invalid('That company could not be found.');
    const sequence = Math.max(0, ...followUps.map((f) => f.sequence)) + 1;
    const body = await draftFollowUp({ userId: session.userId, profile: session.profile, company, signal, original: root, sequence });

    // Inserted as the user so the RLS insert policy (own row, stage draft) applies.
    const inserted = await session.db.one<{ id: string }>(
      `insert into outreach (user_id, company_id, signal_id, parent_id, sequence, subject, body,
                             recipient_name, recipient_email, recipient_role, notes)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, '') returning id`,
      [
        session.userId,
        root.company_id,
        root.signal_id,
        root.id,
        sequence,
        replySubject(root.subject),
        body,
        root.recipient_name,
        root.recipient_email,
        root.recipient_role,
      ],
    );
    if (!inserted) throw new Error('insert follow-up: no row returned');
    refresh(inserted.id);
    refresh(root.id);
    return { id: inserted.id, existing: false };
  });
}

/** Looks in the connected inbox for replies to sent notes and marks those threads Replied. */
export async function checkReplies(): Promise<ActionResult<{ supported: boolean; checked: number; replied: number }>> {
  return runAction(async () => {
    const session = await requireUser();
    const result = await checkRepliesForUser(session.userId);
    refresh();
    return result;
  });
}

const userStageSchema = z.enum(['draft', 'replied', 'closed'], { errorMap: () => ({ message: 'Choose Draft, Replied or Closed.' }) });

export async function setStage(id: string, stage: 'draft' | 'replied' | 'closed'): Promise<ActionResult> {
  return runAction(async () => {
    const outreachId = idSchema.parse(id);
    const next = userStageSchema.parse(stage);
    const session = await requireUser();
    await loadOwn(session, outreachId);
    // Replied or closed threads no longer need a reminder.
    await session.db.run(
      next === 'draft'
        ? 'update outreach set stage = $3 where id = $1 and user_id = $2'
        : 'update outreach set stage = $3, follow_up_at = null where id = $1 and user_id = $2',
      [outreachId, session.userId, next],
    );
    refresh(outreachId);
    return undefined;
  });
}

const followUpSchema = z.string().datetime({ offset: true, message: 'Pick a valid follow-up date.' }).nullable();

export async function setFollowUp(id: string, iso: string | null): Promise<ActionResult> {
  return runAction(async () => {
    const outreachId = idSchema.parse(id);
    const when = followUpSchema.parse(iso);
    const session = await requireUser();
    await loadOwn(session, outreachId);
    await session.db.run('update outreach set follow_up_at = $3 where id = $1 and user_id = $2', [
      outreachId,
      session.userId,
      when ? new Date(when).toISOString() : null,
    ]);
    refresh(outreachId);
    return undefined;
  });
}

/** Private notes stay editable at every stage, including after sending. */
export async function setNotes(id: string, notes: string): Promise<ActionResult> {
  return runAction(async () => {
    const outreachId = idSchema.parse(id);
    const text = z.string().max(4000, 'Notes can be at most 4,000 characters.').parse(notes);
    const session = await requireUser();
    await loadOwn(session, outreachId);
    await session.db.run('update outreach set notes = $3 where id = $1 and user_id = $2', [outreachId, session.userId, text]);
    refresh(outreachId);
    return undefined;
  });
}

export async function deleteOutreach(id: string): Promise<ActionResult> {
  return runAction(async () => {
    const outreachId = idSchema.parse(id);
    const session = await requireUser();
    await loadOwn(session, outreachId);
    await session.db.run('delete from outreach where id = $1 and user_id = $2', [outreachId, session.userId]);
    refresh(outreachId);
    return undefined;
  });
}
