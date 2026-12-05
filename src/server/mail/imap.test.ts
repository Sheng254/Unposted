import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { encrypt } from '@/lib/crypto';
import type { MailAccountRow } from '@/lib/database.types';

/**
 * IMAP/SMTP provider without a network: imapflow and nodemailer are replaced by in-memory fakes,
 * so these tests prove what we would APPEND and send, and that nothing real goes out.
 */

interface FakeMailbox {
  path: string;
  specialUse?: string;
  flags: Set<string>;
}

const state = vi.hoisted(() => ({
  imapOptions: [] as Record<string, unknown>[],
  smtpOptions: [] as Record<string, unknown>[],
  mailboxes: [] as { path: string; specialUse?: string; flags: Set<string> }[],
  appended: [] as { path: string; raw: string; flags: string[] }[],
  sent: [] as { envelope: { from: string; to: string[] }; raw: string }[],
  searchHits: [] as number[],
  fetched: [] as { uid: number; envelope: Record<string, unknown>; internalDate?: Date }[],
  connectError: null as unknown,
}));

vi.mock('imapflow', () => {
  class ImapFlow {
    constructor(options: Record<string, unknown>) {
      state.imapOptions.push(options);
    }
    on() {
      return this;
    }
    async connect() {
      if (state.connectError) throw state.connectError;
    }
    async list() {
      return state.mailboxes;
    }
    async append(path: string, raw: string, flags: string[]) {
      state.appended.push({ path, raw, flags });
      return { destination: path, uid: 42 };
    }
    async getMailboxLock() {
      return { release() {} };
    }
    async search() {
      return state.searchHits;
    }
    async fetchAll() {
      return state.fetched;
    }
    async logout() {}
    close() {}
  }
  return { ImapFlow };
});

vi.mock('nodemailer', () => ({
  default: {
    createTransport(options: Record<string, unknown>) {
      state.smtpOptions.push(options);
      return {
        async verify() {
          return true;
        },
        async sendMail(msg: { envelope: { from: string; to: string[] }; raw: string }) {
          state.sent.push(msg);
          return { messageId: 'smtp-id' };
        },
        close() {},
      };
    },
  },
}));

const KEY = 'a'.repeat(64);

const imap = await import('./imap');
const presets = await import('./presets');

function mailbox(path: string, specialUse?: string): FakeMailbox {
  return { path, specialUse, flags: new Set(specialUse ? [specialUse] : []) };
}

function row(overrides: Partial<MailAccountRow> = {}): MailAccountRow {
  return {
    user_id: '00000000-0000-0000-0000-000000000001',
    provider: 'imap',
    email: 'me@example.com',
    access_token_enc: null,
    // Public documentation address (TEST-NET-3): no DNS lookup, passes the private-network check.
    imap_host: '203.0.113.10',
    imap_port: 993,
    smtp_host: '203.0.113.11',
    smtp_port: 465,
    username: 'me@example.com',
    secret_enc: encrypt('app-password-123', KEY),
    drafts_mailbox: null,
    refresh_token_enc: null,
    token_expires_at: null,
    scopes: '',
    connected_at: new Date().toISOString(),
    ...overrides,
  };
}

beforeAll(() => {
  process.env.ENCRYPTION_KEY = KEY;
});

beforeEach(() => {
  state.imapOptions = [];
  state.smtpOptions = [];
  state.mailboxes = [mailbox('INBOX'), mailbox('Entwürfe', '\\Drafts'), mailbox('Sent', '\\Sent')];
  state.appended = [];
  state.sent = [];
  state.searchHits = [];
  state.fetched = [];
  state.connectError = null;
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('resolveSpecialMailbox', () => {
  it('prefers the SPECIAL-USE \\Drafts attribute over the folder name', () => {
    const list = [mailbox('Drafts'), mailbox('Brouillons', '\\Drafts')];
    expect(imap.resolveSpecialMailbox(list, '\\Drafts')).toBe('Brouillons');
  });

  it('reads the attribute from flags when specialUse is missing', () => {
    expect(imap.resolveSpecialMailbox([{ path: 'Concepts', flags: new Set(['\\Drafts']) }], '\\Drafts')).toBe('Concepts');
  });

  it('falls back to well-known names, case-insensitively', () => {
    expect(imap.resolveSpecialMailbox([mailbox('INBOX'), mailbox('inbox.drafts')], '\\Drafts')).toBe('inbox.drafts');
    expect(imap.resolveSpecialMailbox([mailbox('INBOX'), mailbox('[Gmail]/Drafts')], '\\Drafts')).toBe('[Gmail]/Drafts');
    expect(imap.resolveSpecialMailbox([mailbox('Sent Items')], '\\Sent')).toBe('Sent Items');
  });

  it('returns null when there is no Drafts folder', () => {
    expect(imap.resolveSpecialMailbox([mailbox('INBOX'), mailbox('Archive')], '\\Drafts')).toBeNull();
  });
});

describe('buildImapMessage', () => {
  const fixed = { messageId: '<abc123@example.com>', date: new Date('2026-12-04T10:00:00Z'), boundary: 'b1' };

  it('builds a message with our own Message-ID and no threading headers for a first note', () => {
    const { raw, messageId } = imap.buildImapMessage('me@example.com', { to: 'jo@corp.example', toName: 'Jo', subject: 'Hello', text: 'Hi Jo' }, fixed);
    expect(messageId).toBe('<abc123@example.com>');
    expect(raw).toContain('From: me@example.com\r\n');
    expect(raw).toContain('To: "Jo" <jo@corp.example>\r\n');
    expect(raw).toContain('Message-ID: <abc123@example.com>\r\n');
    expect(raw).toContain('Date: Fri, 04 Dec 2026 10:00:00 +0000\r\n');
    expect(raw).not.toContain('In-Reply-To');
    expect(raw).not.toContain('References');
  });

  it('threads a follow-up with In-Reply-To and References', () => {
    const { raw } = imap.buildImapMessage(
      'me@example.com',
      { to: 'jo@corp.example', subject: 'Re: Hello', text: 'Following up', replyTo: { messageId: '<second@example.com>', threadId: '<first@example.com>' } },
      fixed,
    );
    expect(raw).toContain('In-Reply-To: <second@example.com>\r\n');
    expect(raw).toContain('References: <first@example.com> <second@example.com>\r\n');
  });

  it('drops ids that are not RFC 5322 message ids (e.g. Gmail API ids) and cannot inject headers', () => {
    const { raw } = imap.buildImapMessage(
      'me@example.com',
      { to: 'jo@corp.example', subject: 'Hi\r\nBcc: evil@example.com', text: 'x', replyTo: { messageId: '18c2f0a1b2', threadId: '<a@b.example>\r\nBcc: x@y.example' } },
      fixed,
    );
    expect(raw).not.toContain('In-Reply-To');
    expect(raw).not.toMatch(/^Bcc:/m);
    expect(raw).toContain('Subject: Hi Bcc: evil@example.com\r\n');
  });

  it('generates a unique Message-ID on the sender domain by default', () => {
    const a = imap.buildImapMessage('me@example.com', { to: 'jo@corp.example', subject: 's', text: 't' });
    const b = imap.buildImapMessage('me@example.com', { to: 'jo@corp.example', subject: 's', text: 't' });
    expect(a.messageId).toMatch(/^<[0-9a-f]{32}\.unposted@example\.com>$/);
    expect(a.messageId).not.toBe(b.messageId);
  });
});

describe('network safety helpers', () => {
  it('flags private, loopback, link-local and CGNAT addresses', () => {
    for (const ip of ['10.0.0.1', '127.0.0.1', '192.168.1.5', '172.16.0.1', '172.31.255.255', '169.254.169.254', '100.64.0.1', '0.0.0.0', '::1', '::', 'fd00::1', 'fe80::1', '::ffff:10.1.2.3']) {
      expect(imap.isPrivateAddress(ip), ip).toBe(true);
    }
    for (const ip of ['17.57.152.5', '203.0.113.10', '172.32.0.1', '100.128.0.1', '2a01:111:f400::1']) {
      expect(imap.isPrivateAddress(ip), ip).toBe(false);
    }
  });

  it('recognises loopback only for 127/8 and ::1', () => {
    expect(imap.isLoopbackAddress('127.0.0.1')).toBe(true);
    expect(imap.isLoopbackAddress('::ffff:127.0.0.1')).toBe(true);
    expect(imap.isLoopbackAddress('::1')).toBe(true);
    expect(imap.isLoopbackAddress('10.0.0.1')).toBe(false);
  });
});

describe('describeMailError', () => {
  const where = { service: 'IMAP' as const, host: 'imap.example.com', port: 993 };

  it('explains rejected app passwords without echoing the server text', () => {
    const msg = imap.describeMailError(Object.assign(new Error('Command failed'), { authenticationFailed: true, responseText: 'secret-ish detail' }), where);
    expect(msg).toMatch(/rejected the app password/);
    expect(msg).not.toContain('secret-ish');
    expect(imap.describeMailError(Object.assign(new Error('Invalid login: 535 5.7.8'), { code: 'EAUTH' }), { ...where, service: 'SMTP' })).toMatch(/for sending \(SMTP\)/);
  });

  it('explains DNS, TLS and timeout failures with the next step', () => {
    expect(imap.describeMailError(Object.assign(new Error('x'), { code: 'ENOTFOUND' }), where)).toBe('Couldn’t find imap.example.com. Check the server name.');
    expect(imap.describeMailError(Object.assign(new Error('wrong version number'), { code: 'ERR_SSL_WRONG_VERSION_NUMBER' }), where)).toMatch(/secure connection.*993/);
    expect(imap.describeMailError(Object.assign(new Error('x'), { code: 'ETIMEDOUT' }), where)).toMatch(/Couldn’t reach imap\.example\.com:993/);
    expect(imap.describeMailError(new Error('odd'), where)).toMatch(/didn’t accept the connection/);
  });
});

describe('presets', () => {
  it('covers the providers people use, each with unique ids and standard ports', () => {
    const ids = presets.IMAP_PRESETS.map((p) => p.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ['outlook', 'office365', 'icloud', 'yahoo', 'fastmail', 'zoho', 'aol', 'gmx', 'proton-bridge', 'other'] as const) {
      expect(ids).toContain(id);
    }
    for (const p of presets.IMAP_PRESETS) {
      expect(presets.IMAP_PORTS as readonly number[], p.id).toContain(p.imapPort);
      expect(presets.SMTP_PORTS as readonly number[], p.id).toContain(p.smtpPort);
      expect(p.help.length, p.id).toBeGreaterThan(20);
      if (p.helpUrl) expect(p.helpUrl.startsWith('https://'), p.id).toBe(true);
    }
  });

  it('uses the documented iCloud and Yahoo servers', () => {
    expect(presets.getPreset('icloud')).toMatchObject({ imapHost: 'imap.mail.me.com', imapPort: 993, smtpHost: 'smtp.mail.me.com', smtpPort: 587 });
    expect(presets.getPreset('yahoo')).toMatchObject({ imapHost: 'imap.mail.yahoo.com', smtpHost: 'smtp.mail.yahoo.com', smtpPort: 465 });
  });

  it('only the Proton Bridge preset is local', () => {
    expect(presets.IMAP_PRESETS.filter((p) => p.local).map((p) => p.id)).toEqual(['proton-bridge']);
  });

  it('maps a stored host back to a provider name and falls back to Other', () => {
    expect(presets.presetForHost('IMAP.MAIL.ME.COM')?.shortName).toBe('iCloud');
    expect(presets.presetForHost('mail.unknown.example')).toBeNull();
    expect(presets.presetForHost(null)).toBeNull();
    expect(presets.getPreset('nope').id).toBe('other');
  });

  it('uses implicit TLS only on 993 and 465', () => {
    expect([993, 465].every(presets.isImplicitTls)).toBe(true);
    expect([143, 587, 1143, 1025].some(presets.isImplicitTls)).toBe(false);
  });
});

describe('createImapProvider', () => {
  it('refuses an incomplete stored connection', () => {
    expect(() => imap.createImapProvider(row({ secret_enc: null }))).toThrow(/Reconnect your email/);
  });

  it('APPENDs a draft to the SPECIAL-USE Drafts folder with the \\Draft flag', async () => {
    const provider = imap.createImapProvider(row());
    const draft = await provider.saveDraft({ to: 'jo@corp.example', toName: 'Jo', subject: 'Hello', text: 'Hi Jo,\nThanks.' });

    expect(state.appended).toHaveLength(1);
    const [append] = state.appended;
    expect(append.path).toBe('Entwürfe');
    expect(append.flags).toEqual(['\\Draft', '\\Seen']);
    expect(append.raw).toContain('To: "Jo" <jo@corp.example>\r\n');
    expect(append.raw).toContain('Subject: Hello\r\n');
    expect(append.raw).toContain(`Message-ID: ${draft.messageId}\r\n`);
    expect(draft).toEqual({ draftId: '42', messageId: draft.messageId, threadId: draft.messageId });
    expect(state.sent).toHaveLength(0);

    const opts = state.imapOptions[0];
    expect(opts).toMatchObject({ host: '203.0.113.10', port: 993, secure: true, auth: { user: 'me@example.com', pass: 'app-password-123' } });
    expect(opts.tls).toMatchObject({ rejectUnauthorized: true });
    expect(opts.connectionTimeout).toBe(15_000);
  });

  it('uses the stored Drafts folder when known and keeps the thread root for follow-ups', async () => {
    const provider = imap.createImapProvider(row({ drafts_mailbox: 'INBOX.Drafts' }));
    const draft = await provider.saveDraft({
      to: 'jo@corp.example',
      subject: 'Re: Hello',
      text: 'Following up',
      replyTo: { messageId: '<first@example.com>', threadId: '<first@example.com>' },
    });
    expect(state.appended[0].path).toBe('INBOX.Drafts');
    expect(state.appended[0].raw).toContain('In-Reply-To: <first@example.com>\r\n');
    expect(draft.threadId).toBe('<first@example.com>');
  });

  it('says what to do when there is no Drafts folder', async () => {
    state.mailboxes = [mailbox('INBOX')];
    await expect(imap.createImapProvider(row()).saveDraft({ to: 'jo@corp.example', subject: 's', text: 't' })).rejects.toThrow(
      /Create a folder named Drafts/,
    );
  });

  it('turns a failed sign-in into a plain message', async () => {
    state.connectError = Object.assign(new Error('Command failed'), { authenticationFailed: true });
    await expect(imap.createImapProvider(row()).saveDraft({ to: 'jo@corp.example', subject: 's', text: 't' })).rejects.toThrow(
      /rejected the app password/,
    );
  });

  it('sends over SMTP (to the fake transport) and files a copy in Sent', async () => {
    const provider = imap.createImapProvider(row());
    const sent = await provider.send({ to: 'jo@corp.example', subject: 'Hello', text: 'Hi' });

    expect(state.sent).toHaveLength(1);
    expect(state.sent[0].envelope).toEqual({ from: 'me@example.com', to: ['jo@corp.example'] });
    expect(state.sent[0].raw).toContain(`Message-ID: ${sent.messageId}\r\n`);
    expect(state.smtpOptions[0]).toMatchObject({ host: '203.0.113.11', port: 465, secure: true, requireTLS: false });
    expect(state.appended).toEqual([{ path: 'Sent', raw: state.sent[0].raw, flags: ['\\Seen'] }]);
  });

  it('requires STARTTLS on port 587', async () => {
    await imap.createImapProvider(row({ smtp_port: 587 })).send({ to: 'jo@corp.example', subject: 's', text: 't' });
    expect(state.smtpOptions[0]).toMatchObject({ port: 587, secure: false, requireTLS: true });
  });

  it('finds replies only from the people you emailed', async () => {
    state.searchHits = [5, 7];
    state.fetched = [
      { uid: 5, envelope: { from: [{ address: 'Jo@Corp.example' }], messageId: '<r1@corp.example>', inReplyTo: '<first@example.com>' }, internalDate: new Date('2026-12-03T09:00:00Z') },
      { uid: 7, envelope: { from: [{ address: 'someone@else.example' }], messageId: '<r2@else.example>' }, internalDate: new Date('2026-12-03T10:00:00Z') },
    ];
    const replies = await imap.createImapProvider(row()).findReplies('2026-12-01T00:00:00Z', ['jo@corp.example']);
    expect(replies).toEqual([{ from: 'jo@corp.example', messageId: '<r1@corp.example>', threadId: '<first@example.com>', date: '2026-12-03T09:00:00.000Z' }]);
  });
});

describe('verifyImapSettings', () => {
  const settings = {
    email: 'me@example.com',
    username: 'me@example.com',
    password: 'pw',
    imapHost: '203.0.113.10',
    imapPort: 993,
    smtpHost: '203.0.113.11',
    smtpPort: 465,
  };

  it('signs in to IMAP and SMTP and returns the Drafts folder, sending nothing', async () => {
    await expect(imap.verifyImapSettings(settings)).resolves.toEqual({ draftsMailbox: 'Entwürfe' });
    expect(state.sent).toHaveLength(0);
    expect(state.appended).toHaveLength(0);
  });

  it('refuses private network hosts in production unless allowed', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('MAIL_ALLOW_PRIVATE_HOSTS', '');
    try {
      await expect(imap.verifyImapSettings({ ...settings, imapHost: '10.0.0.5' })).rejects.toThrow(/private network address/);
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
