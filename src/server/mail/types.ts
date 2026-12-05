import type { MailProvider as MailProviderKind } from '@/lib/database.types';

/**
 * One mailbox, whatever the provider (Gmail API, Microsoft Graph, IMAP/SMTP).
 * Credentials never leave the implementation; callers only see ids.
 */

export type { MailProviderKind };

export interface OutgoingMessage {
  to: string;
  toName?: string;
  subject: string;
  text: string;
  /** Threading hints for follow-ups. Each provider uses what it can. */
  replyTo?: {
    /** Provider message id stored on the parent outreach row. */
    messageId: string | null;
    /** Provider thread / conversation id stored on the parent outreach row. */
    threadId: string | null;
  };
}

export interface SavedDraft {
  draftId: string;
  messageId?: string;
  threadId?: string;
}

export interface SentMessage {
  messageId: string;
  threadId?: string;
}

export interface FoundReply {
  /** Lower-cased sender address. */
  from: string;
  messageId: string;
  threadId?: string;
  /** ISO timestamp the reply was received. */
  date: string;
}

export interface MailProvider {
  readonly kind: MailProviderKind;
  /** The connected address messages are sent from. */
  readonly email: string;
  /** False when the granted access can't read the inbox (e.g. Gmail compose-only). */
  readonly canReadReplies: boolean;
  saveDraft(msg: OutgoingMessage): Promise<SavedDraft>;
  send(msg: OutgoingMessage): Promise<SentMessage>;
  /** Messages received since `sinceIso` from any of `recipients` (lower-cased addresses). */
  findReplies(sinceIso: string, recipients: string[]): Promise<FoundReply[]>;
  /** Revokes remote access where the provider supports it (best effort). Does not delete the stored row. */
  disconnect(): Promise<void>;
}

/** Short provider names for UI copy, e.g. "Save to Outlook Drafts". */
export const PROVIDER_NAME: Record<MailProviderKind, string> = {
  gmail: 'Gmail',
  microsoft: 'Outlook',
  imap: 'Email',
};

export const REPLY_TIMEOUT_MS = 15_000;
