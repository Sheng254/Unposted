import { describe, expect, it, vi } from 'vitest';

// Pure matching only; make sure nothing here can reach a real database.
vi.mock('../db/client', () => ({
  withAdmin: async () => {
    throw new Error('no database in unit tests');
  },
}));

const { matchReplies } = await import('./replies');
const { chunk, extractAddress, normaliseRecipients, replySubject } = await import('./util');
const { draftsName, mailboxPlace, mailboxReady, saveToDraftsLabel } = await import('@/lib/mailbox');

const root = { id: 'root', parent_id: null, recipient_email: 'Jo@Corp.example ', sent_at: '2026-12-01T10:00:00Z', message_id: '<m1@me.example>', thread_id: 't1' };
const follow = { id: 'f1', parent_id: 'root', recipient_email: 'jo@corp.example', sent_at: '2026-12-06T10:00:00Z', message_id: '<m2@me.example>', thread_id: 't1' };

describe('matchReplies', () => {
  it('matches a reply from the recipient after the note was sent, keyed by the first note', () => {
    const out = matchReplies([root], [{ from: 'jo@corp.example', messageId: 'r1', date: '2026-12-02T08:00:00Z' }]);
    expect([...out]).toEqual([['root', '2026-12-02T08:00:00.000Z']]);
  });

  it('ignores mail from the recipient sent before the note', () => {
    expect(matchReplies([root], [{ from: 'jo@corp.example', messageId: 'r0', date: '2026-11-30T08:00:00Z' }]).size).toBe(0);
  });

  it('matches a reply in the same thread from a different address (e.g. a colleague)', () => {
    const out = matchReplies([root], [{ from: 'sam@corp.example', messageId: 'r1', threadId: 't1', date: '2026-12-03T08:00:00Z' }]);
    expect(out.get('root')).toBe('2026-12-03T08:00:00.000Z');
  });

  it('rolls follow-up replies up to the first note and keeps the earliest time', () => {
    const out = matchReplies(
      [root, follow],
      [
        { from: 'jo@corp.example', messageId: 'r2', date: '2026-12-07T08:00:00Z' },
        { from: 'jo@corp.example', messageId: 'r1', date: '2026-12-02T08:00:00Z' },
      ],
    );
    expect([...out]).toEqual([['root', '2026-12-02T08:00:00.000Z']]);
  });

  it('ignores strangers and unsent rows', () => {
    expect(matchReplies([root, { ...follow, sent_at: null }], [{ from: 'x@else.example', messageId: 'r', date: '2026-12-09T00:00:00Z' }]).size).toBe(0);
  });
});

describe('mail utils', () => {
  it('extracts bare lower-cased addresses', () => {
    expect(extractAddress('"Jo Smith" <Jo@Corp.Example>')).toBe('jo@corp.example');
    expect(extractAddress('jo@corp.example')).toBe('jo@corp.example');
    expect(extractAddress(null)).toBe('');
  });

  it('does not stack Re: prefixes and strips line breaks', () => {
    expect(replySubject('Hello')).toBe('Re: Hello');
    expect(replySubject('RE: Hello')).toBe('RE: Hello');
    expect(replySubject('Hi\r\nBcc: x')).toBe('Re: Hi Bcc: x');
  });

  it('chunks and normalises recipient lists', () => {
    expect(chunk([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]]);
    expect(normaliseRecipients([' A@x.example', 'a@x.example', 'nope', ''])).toEqual(['a@x.example']);
  });
});

describe('mailbox wording', () => {
  const icloud = { provider: 'imap' as const, email: 'me@icloud.example', name: 'iCloud', host: 'imap.mail.me.com', canReadReplies: true, usable: true };

  it('names the Drafts folder after the provider when known', () => {
    expect(saveToDraftsLabel(icloud)).toBe('Save to iCloud Drafts');
    expect(saveToDraftsLabel({ name: 'Gmail' })).toBe('Save to Gmail Drafts');
    expect(saveToDraftsLabel({ name: '' })).toBe('Save to Drafts');
    expect(draftsName(null)).toBe('Drafts');
    expect(mailboxPlace({ name: '', email: 'me@custom.example' })).toBe('me@custom.example');
    expect(mailboxPlace({ name: 'Outlook', email: 'me@outlook.example' })).toBe('your Outlook');
  });

  it('is ready only with a usable connected mailbox', () => {
    expect(mailboxReady(null)).toBe(false);
    expect(mailboxReady({ configured: ['imap'], connected: null })).toBe(false);
    expect(mailboxReady({ configured: ['imap'], connected: { ...icloud, usable: false } })).toBe(false);
    expect(mailboxReady({ configured: ['imap'], connected: icloud })).toBe(true);
  });
});
