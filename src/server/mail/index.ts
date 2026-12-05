import 'server-only';
import { ConfigError, env } from '../env';
import { withAdmin } from '../db/client';
import { UpstreamError } from '../action-result';
import type { MailAccountRow } from '@/lib/database.types';
import type { ConnectedMailbox, MailboxStatus } from '@/lib/mailbox';
import { canReadGmail, createGmailProvider } from './gmail';
import { createImapProvider } from './imap';
import { createMicrosoftProvider, hasMicrosoftMailScopes } from './microsoft';
import { presetForHost } from './presets';
import { PROVIDER_NAME, type MailProvider, type MailProviderKind } from './types';

export type { MailProvider, MailProviderKind, OutgoingMessage } from './types';
export type { ConnectedMailbox, MailboxStatus } from '@/lib/mailbox';

type StatusRow = Pick<MailAccountRow, 'provider' | 'email' | 'scopes' | 'imap_host'>;

export function configuredProviders(): MailProviderKind[] {
  return [...(env.google() ? (['gmail'] as const) : []), ...(env.microsoft() ? (['microsoft'] as const) : []), 'imap'];
}

export function describeConnection(row: StatusRow, configured: MailProviderKind[]): ConnectedMailbox {
  const scopes = row.scopes.split(/\s+/).filter(Boolean);
  const name = row.provider === 'imap' ? (presetForHost(row.imap_host)?.shortName ?? '') : PROVIDER_NAME[row.provider];
  return {
    provider: row.provider,
    email: row.email,
    name,
    host: row.provider === 'imap' ? row.imap_host : null,
    canReadReplies: row.provider === 'imap' ? true : row.provider === 'gmail' ? canReadGmail(scopes) : hasMicrosoftMailScopes(row.scopes),
    usable: configured.includes(row.provider),
  };
}

/** Connection status only; never returns tokens or passwords. */
export async function getMailbox(userId: string): Promise<MailboxStatus> {
  const configured = configuredProviders();
  let row: StatusRow | null;
  try {
    row = await withAdmin((sql) =>
      sql.one<StatusRow>('select provider, email, scopes, imap_host from mail_accounts where user_id = $1', [userId]),
    );
  } catch {
    throw new UpstreamError('Could not check your mailbox connection. Try again shortly.');
  }
  return { configured, connected: row ? describeConnection(row, configured) : null };
}

export function mailboxNotConnectedError(): ConfigError {
  return new ConfigError('Mailbox', 'no connected account', 'Connect your email in Settings first, or copy the message and send it from your mail app.');
}

async function loadAccount(userId: string): Promise<MailAccountRow | null> {
  try {
    return await withAdmin((sql) => sql.one<MailAccountRow>('select * from mail_accounts where user_id = $1', [userId]));
  } catch {
    throw new UpstreamError('Could not load your mailbox connection. Try again shortly.');
  }
}

function providerFor(userId: string, row: MailAccountRow): MailProvider {
  switch (row.provider) {
    case 'gmail':
      return createGmailProvider(userId, row);
    case 'microsoft':
      return createMicrosoftProvider(userId, row);
    case 'imap':
      return createImapProvider(row);
  }
}

/** The user's connected mailbox. Throws a ConfigError with a user-facing message when there is none. */
export async function getProvider(userId: string): Promise<MailProvider> {
  const row = await loadAccount(userId);
  if (!row) throw mailboxNotConnectedError();
  return providerFor(userId, row);
}

/** Revokes remote access where possible (best effort) and deletes the stored connection. */
export async function disconnectMailboxFor(userId: string): Promise<void> {
  const row = await loadAccount(userId).catch(() => null);
  if (row) {
    try {
      await providerFor(userId, row).disconnect();
    } catch (err) {
      // Provider no longer configured, or revoke failed: still delete locally.
      console.error('[mail] remote disconnect failed', err instanceof Error ? err.message : err);
    }
  }
  try {
    await withAdmin((sql) => sql.run('delete from mail_accounts where user_id = $1', [userId]));
  } catch {
    throw new UpstreamError('Could not disconnect your mailbox. Try again shortly.');
  }
}
