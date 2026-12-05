import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { encrypt } from '@/lib/crypto';
import { pkceChallenge, signCookieValue } from '@/lib/signed-cookie';
import {
  MICROSOFT_SCOPES,
  createMicrosoftProvider,
  graphMessagePayload,
  graphRepliesUrl,
  hasMicrosoftMailScopes,
  microsoftAuthUrl,
  startMicrosoftOAuth,
} from './microsoft';
import { verifyPkce } from './oauth';

/** Microsoft Graph without a network: fetch is replaced and every request is recorded. */

// Never touch a real database from these tests: token persistence goes to a recorder instead.
const persisted = vi.hoisted(() => [] as { text: string; params: unknown[] }[]);
vi.mock('../db/client', () => ({
  withAdmin: async <R>(fn: (sql: { run: (text: string, params?: unknown[]) => Promise<number> }) => Promise<R>) =>
    fn({
      run: async (text: string, params: unknown[] = []) => {
        persisted.push({ text, params });
        return 1;
      },
    }),
}));

const KEY = 'b'.repeat(64);
const USER = '00000000-0000-0000-0000-0000000000aa';
const cfg = { clientId: 'client-123', clientSecret: 'shh', redirectUri: 'https://app.example.com/api/mail/microsoft/callback' };

interface Call {
  url: string;
  method: string;
  body: unknown;
  auth: string | null;
}

let calls: Call[] = [];
let responses: ((call: Call) => Response | null)[] = [];

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });
}

beforeEach(() => {
  vi.stubEnv('ENCRYPTION_KEY', KEY);
  vi.stubEnv('MICROSOFT_CLIENT_ID', cfg.clientId);
  vi.stubEnv('MICROSOFT_CLIENT_SECRET', cfg.clientSecret);
  vi.stubEnv('MICROSOFT_REDIRECT_URI', cfg.redirectUri);
  calls = [];
  responses = [];
  vi.stubGlobal('fetch', async (input: string | URL, init?: RequestInit) => {
    const headers = new Headers(init?.headers);
    const call: Call = {
      url: String(input),
      method: init?.method ?? 'GET',
      body: typeof init?.body === 'string' ? JSON.parse(init.body) : null,
      auth: headers.get('Authorization'),
    };
    calls.push(call);
    for (const r of responses) {
      const res = r(call);
      if (res) return res;
    }
    throw new Error(`unexpected request ${call.method} ${call.url}`);
  });
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('Microsoft OAuth', () => {
  it('builds an authorization-code + PKCE URL on the common endpoint', () => {
    const url = new URL(microsoftAuthUrl(cfg, 'state-1', 'challenge-1'));
    expect(url.origin + url.pathname).toBe('https://login.microsoftonline.com/common/oauth2/v2.0/authorize');
    const p = url.searchParams;
    expect(p.get('client_id')).toBe('client-123');
    expect(p.get('response_type')).toBe('code');
    expect(p.get('redirect_uri')).toBe(cfg.redirectUri);
    expect(p.get('state')).toBe('state-1');
    expect(p.get('code_challenge')).toBe('challenge-1');
    expect(p.get('code_challenge_method')).toBe('S256');
    expect(p.get('scope')?.split(' ')).toEqual(MICROSOFT_SCOPES);
    expect(MICROSOFT_SCOPES).toEqual(expect.arrayContaining(['offline_access', 'Mail.ReadWrite', 'Mail.Send']));
  });

  it('binds state and the PKCE verifier to the user and provider in a signed cookie', () => {
    const { url, cookieValue } = startMicrosoftOAuth(cfg, USER);
    const params = new URL(url).searchParams;
    const state = params.get('state');
    const verifier = verifyPkce(cookieValue, state, USER, 'microsoft', KEY);
    expect(verifier).toBeTruthy();
    expect(pkceChallenge(verifier ?? '')).toBe(params.get('code_challenge'));

    expect(verifyPkce(cookieValue, 'other-state', USER, 'microsoft', KEY)).toBeNull();
    expect(verifyPkce(cookieValue, state, '00000000-0000-0000-0000-0000000000bb', 'microsoft', KEY)).toBeNull();
    expect(verifyPkce(cookieValue, state, USER, 'gmail', KEY)).toBeNull();
    expect(verifyPkce(cookieValue, state, USER, 'microsoft', KEY, Date.now() + 11 * 60_000)).toBeNull();
    expect(verifyPkce(`${cookieValue}x`, state, USER, 'microsoft', KEY)).toBeNull();
    expect(verifyPkce(cookieValue, state, USER, 'microsoft', 'c'.repeat(64))).toBeNull();
    expect(verifyPkce(undefined, state, USER, 'microsoft', KEY)).toBeNull();
  });

  it('treats provider-less legacy cookies as Gmail only', () => {
    const legacy = signCookieValue({ state: 's', verifier: 'v', uid: USER }, KEY, 600);
    expect(verifyPkce(legacy, 's', USER, 'gmail', KEY)).toBe('v');
    expect(verifyPkce(legacy, 's', USER, 'microsoft', KEY)).toBeNull();
  });

  it('requires both draft and send permissions, with or without the Graph prefix', () => {
    expect(hasMicrosoftMailScopes('openid Mail.ReadWrite Mail.Send User.Read')).toBe(true);
    expect(hasMicrosoftMailScopes('https://graph.microsoft.com/Mail.ReadWrite https://graph.microsoft.com/Mail.Send')).toBe(true);
    expect(hasMicrosoftMailScopes('Mail.ReadWrite User.Read')).toBe(false);
    expect(hasMicrosoftMailScopes(undefined)).toBe(false);
  });
});

describe('Graph payloads', () => {
  it('sends plain text and strips line breaks from header-bound fields', () => {
    expect(graphMessagePayload({ to: 'jo@corp.example', toName: 'Jo\r\nBcc: x', subject: 'Hi\r\nBcc: evil@example.com', text: 'Line 1\r\nLine 2' })).toEqual({
      subject: 'Hi Bcc: evil@example.com',
      body: { contentType: 'Text', content: 'Line 1\nLine 2' },
      toRecipients: [{ emailAddress: { address: 'jo@corp.example', name: 'Jo Bcc: x' } }],
    });
    expect(graphMessagePayload({ to: 'jo@corp.example', subject: 's', text: 't' }).toRecipients).toEqual([{ emailAddress: { address: 'jo@corp.example' } }]);
  });

  it('asks only for inbox messages received since a moment', () => {
    const url = new URL(graphRepliesUrl('2026-12-01T00:00:00Z'));
    expect(url.origin + url.pathname).toBe('https://graph.microsoft.com/v1.0/me/mailFolders/inbox/messages');
    expect(url.searchParams.get('$filter')).toBe('receivedDateTime ge 2026-12-01T00:00:00.000Z');
    expect(url.searchParams.get('$select')).toBe('from,internetMessageId,conversationId,receivedDateTime');
  });
});

describe('createMicrosoftProvider', () => {
  const row = () => ({
    email: 'me@outlook.example',
    access_token_enc: encrypt('access-abc', KEY),
    refresh_token_enc: encrypt('refresh-abc', KEY),
    token_expires_at: new Date(Date.now() + 3600_000).toISOString(),
    scopes: 'Mail.ReadWrite Mail.Send User.Read offline_access',
  });

  it('creates a draft with the stored token and returns Graph ids', async () => {
    responses.push((c) =>
      c.method === 'POST' && c.url === 'https://graph.microsoft.com/v1.0/me/messages'
        ? json({ id: 'AAMk-1', internetMessageId: '<m1@outlook.example>', conversationId: 'conv-1' }, 201)
        : null,
    );
    const provider = createMicrosoftProvider(USER, row());
    const draft = await provider.saveDraft({ to: 'jo@corp.example', toName: 'Jo', subject: 'Hello', text: 'Hi Jo' });

    expect(draft).toEqual({ draftId: 'AAMk-1', messageId: '<m1@outlook.example>', threadId: 'conv-1' });
    expect(calls).toHaveLength(1);
    expect(calls[0].auth).toBe('Bearer access-abc');
    expect(calls[0].body).toEqual({
      subject: 'Hello',
      body: { contentType: 'Text', content: 'Hi Jo' },
      toRecipients: [{ emailAddress: { address: 'jo@corp.example', name: 'Jo' } }],
    });
  });

  it('drafts a follow-up as a reply to the original so Outlook threads it', async () => {
    responses.push(
      (c) => (c.method === 'GET' && c.url.includes('/me/messages?$filter=') ? json({ value: [{ id: 'orig-1' }] }) : null),
      (c) => (c.method === 'POST' && c.url.endsWith('/me/messages/orig-1/createReply') ? json({ id: 'reply-1', conversationId: 'conv-1' }, 201) : null),
      (c) => (c.method === 'PATCH' && c.url.endsWith('/me/messages/reply-1') ? json({ id: 'reply-1', internetMessageId: '<r1@outlook.example>', conversationId: 'conv-1' }) : null),
    );
    const provider = createMicrosoftProvider(USER, row());
    const draft = await provider.saveDraft({
      to: 'jo@corp.example',
      subject: 'Re: Hello',
      text: 'Following up',
      replyTo: { messageId: "<o'1@outlook.example>", threadId: 'conv-1' },
    });

    expect(draft).toEqual({ draftId: 'reply-1', messageId: '<r1@outlook.example>', threadId: 'conv-1' });
    const filter = new URL(calls[0].url).searchParams.get('$filter');
    expect(filter).toBe("internetMessageId eq '<o''1@outlook.example>'");
    expect(calls.map((c) => c.method)).toEqual(['GET', 'POST', 'PATCH']);
    expect(calls[2].body).toMatchObject({ subject: 'Re: Hello', body: { contentType: 'Text', content: 'Following up' } });
  });

  it('sends by creating a draft and then sending it', async () => {
    responses.push(
      (c) => (c.method === 'POST' && c.url.endsWith('/me/messages') ? json({ id: 'AAMk-2', internetMessageId: '<m2@outlook.example>', conversationId: 'conv-2' }, 201) : null),
      (c) => (c.method === 'POST' && c.url.endsWith('/me/messages/AAMk-2/send') ? new Response(null, { status: 202 }) : null),
    );
    const sent = await createMicrosoftProvider(USER, row()).send({ to: 'jo@corp.example', subject: 's', text: 't' });
    expect(sent).toEqual({ messageId: '<m2@outlook.example>', threadId: 'conv-2' });
    expect(calls.map((c) => `${c.method} ${new URL(c.url).pathname}`)).toEqual(['POST /v1.0/me/messages', 'POST /v1.0/me/messages/AAMk-2/send']);
  });

  it('refreshes an expired token before calling Graph', async () => {
    responses.push(
      (c) => (c.url.endsWith('/oauth2/v2.0/token') ? json({ access_token: 'fresh-token', expires_in: 3600, refresh_token: 'refresh-2' }) : null),
      (c) => (c.url.endsWith('/me/messages') ? json({ id: 'AAMk-3' }, 201) : null),
    );
    persisted.length = 0;
    const provider = createMicrosoftProvider(USER, { ...row(), token_expires_at: new Date(Date.now() - 1000).toISOString() });
    await provider.saveDraft({ to: 'jo@corp.example', subject: 's', text: 't' });
    expect(calls[0].body).toBeNull();
    expect(calls[1].auth).toBe('Bearer fresh-token');
    // The new tokens are stored encrypted, never in plain text.
    expect(persisted).toHaveLength(1);
    expect(persisted[0].params[0]).toBe(USER);
    expect(JSON.stringify(persisted[0].params)).not.toContain('fresh-token');
    expect(JSON.stringify(persisted[0].params)).not.toContain('refresh-2');
  });

  it('turns Graph errors into plain next steps', async () => {
    responses.push(() => json({ error: { message: 'nope' } }, 401));
    await expect(createMicrosoftProvider(USER, row()).saveDraft({ to: 'jo@corp.example', subject: 's', text: 't' })).rejects.toThrow(
      'Outlook access expired. Reconnect Microsoft in Settings.',
    );
  });

  it('finds replies only from the people you emailed', async () => {
    responses.push(() =>
      json({
        value: [
          { internetMessageId: '<r1@corp.example>', conversationId: 'conv-1', receivedDateTime: '2026-12-03T09:00:00Z', from: { emailAddress: { address: 'Jo@Corp.example' } } },
          { internetMessageId: '<r2@else.example>', conversationId: 'conv-9', receivedDateTime: '2026-12-03T10:00:00Z', from: { emailAddress: { address: 'x@else.example' } } },
        ],
      }),
    );
    const replies = await createMicrosoftProvider(USER, row()).findReplies('2026-12-01T00:00:00Z', ['jo@corp.example']);
    expect(replies).toEqual([{ from: 'jo@corp.example', messageId: '<r1@corp.example>', threadId: 'conv-1', date: '2026-12-03T09:00:00.000Z' }]);
  });

  it('refuses to follow paging links off Graph', async () => {
    responses.push(() => json({ value: [], '@odata.nextLink': 'https://evil.example/steal' }));
    await expect(createMicrosoftProvider(USER, row()).findReplies('2026-12-01T00:00:00Z', ['jo@corp.example'])).rejects.toThrow(/unexpected link/);
  });
});
