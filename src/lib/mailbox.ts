import type { MailProvider } from './database.types';

/**
 * Client-safe view of the user's mailbox connection (no credentials, no I/O),
 * plus the provider-neutral wording the UI uses for it.
 */

export interface ConnectedMailbox {
  provider: MailProvider;
  email: string;
  /** "Gmail", "Outlook", "iCloud"… or '' for an IMAP provider we don't recognise. */
  name: string;
  /** IMAP server host, shown in Settings. Null for OAuth providers. */
  host: string | null;
  canReadReplies: boolean;
  /** False when the server no longer has this provider configured (e.g. Google keys removed). */
  usable: boolean;
}

export interface MailboxStatus {
  /** Providers this server can connect: OAuth ones only when their keys are set; IMAP always. */
  configured: MailProvider[];
  connected: ConnectedMailbox | null;
}

/** The three choices in Settings. */
export const PROVIDER_CHOICE_LABEL: Record<MailProvider, string> = {
  gmail: 'Google (Gmail)',
  microsoft: 'Microsoft (Outlook / Microsoft 365)',
  imap: 'Other email',
};

/** True when drafts can be saved and mail sent right now. */
export function mailboxReady(status: MailboxStatus | null): status is MailboxStatus & { connected: ConnectedMailbox } {
  return !!status?.connected && status.connected.usable;
}

/** "Gmail Drafts", "Outlook Drafts", "iCloud Drafts", or just "Drafts". */
export function draftsName(mailbox: Pick<ConnectedMailbox, 'name'> | null): string {
  const name = mailbox?.name.trim();
  return name ? `${name} Drafts` : 'Drafts';
}

/** Button label: "Save to Gmail Drafts", "Save to Drafts"… */
export function saveToDraftsLabel(mailbox: Pick<ConnectedMailbox, 'name'> | null): string {
  return `Save to ${draftsName(mailbox)}`;
}

/** "your Gmail", "your Outlook", or the address itself for unnamed IMAP providers. */
export function mailboxPlace(mailbox: Pick<ConnectedMailbox, 'name' | 'email'> | null): string {
  if (!mailbox) return 'your mailbox';
  return mailbox.name ? `your ${mailbox.name}` : mailbox.email;
}
