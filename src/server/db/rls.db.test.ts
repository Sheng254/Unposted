import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { PGlite } from '@electric-sql/pglite';
import { openDatabase, withAdmin, withUser, type Sql } from './client';

/**
 * Row Level Security, column grants and the outreach stage guard, proven against a real
 * (in-memory) Postgres running the production migration.
 */

let db: PGlite;
let userA: string;
let userB: string;
let companyId: string;
let signalId: string;
let outreachA: string;
let outreachB: string;

const asUser = <R>(userId: string, fn: (sql: Sql) => Promise<R>) => withUser(userId, fn, db);
const asAdmin = <R>(fn: (sql: Sql) => Promise<R>) => withAdmin(fn, db);

async function createUser(email: string): Promise<string> {
  const row = await asAdmin((sql) =>
    sql.one<{ id: string }>(`insert into auth.users (email, password_hash) values ($1, 'x') returning id`, [email]),
  );
  if (!row) throw new Error('user insert failed');
  return row.id;
}

async function insertOutreach(userId: string, subject: string): Promise<string> {
  const row = await asAdmin((sql) =>
    sql.one<{ id: string }>(
      `insert into outreach (user_id, company_id, signal_id, subject, body) values ($1, $2, $3, $4, 'Hello') returning id`,
      [userId, companyId, signalId, subject],
    ),
  );
  if (!row) throw new Error('outreach insert failed');
  return row.id;
}

beforeAll(async () => {
  db = await openDatabase();
  userA = await createUser('rls-a@example.test');
  userB = await createUser('rls-b@example.test');
  await asAdmin(async (sql) => {
    const company = await sql.one<{ id: string }>(
      `insert into companies (slug, name, website) values ('rls-co', 'RLS Co', 'https://rls.example.com') returning id`,
    );
    if (!company) throw new Error('company insert failed');
    companyId = company.id;
    const signal = await sql.one<{ id: string }>(
      `insert into signals (company_id, source, kind, title, url, published_at, metadata)
       values ($1, 'news', 'funding', 'RLS Co raises', 'https://rls.example.com/news', now(), $2::jsonb) returning id`,
      [companyId, JSON.stringify({ round: 'A' })],
    );
    if (!signal) throw new Error('signal insert failed');
    signalId = signal.id;
    for (const u of [userA, userB]) {
      await sql.run(`insert into matches (user_id, company_id, score, reasons) values ($1, $2, 70, '[]'::jsonb)`, [u, companyId]);
    }
    await sql.run(
      `insert into llm_calls (user_id, purpose, provider, model, ok) values ($1, 'pitch', 'groq', 'm', true), ($2, 'pitch', 'groq', 'm', true)`,
      [userA, userB],
    );
    await sql.run(
      `insert into mail_accounts (user_id, email, access_token_enc) values ($1, 'a@example.test', 'enc'), ($2, 'b@example.test', 'enc')`,
      [userA, userB],
    );
    await sql.run(
      `insert into auth.sessions (token_hash, user_id, expires_at) values ('hash-a', $1, now() + interval '1 day')`,
      [userA],
    );
  });
  outreachA = await insertOutreach(userA, 'A subject');
  outreachB = await insertOutreach(userB, 'B subject');
}, 60_000);

afterAll(async () => {
  await db?.close();
});

describe('isolation between users', () => {
  it('A sees only their own profile', async () => {
    const rows = await asUser(userA, (sql) => sql.many<{ id: string }>('select id from profiles'));
    expect(rows.map((r) => r.id)).toEqual([userA]);
    const b = await asUser(userA, (sql) => sql.one('select id from profiles where id = $1', [userB]));
    expect(b).toBeNull();
  });

  it("A cannot see B's matches, outreach or LLM calls", async () => {
    const [matches, outreach, calls] = await asUser(userA, (sql) =>
      Promise.all([
        sql.many<{ user_id: string }>('select user_id from matches'),
        sql.many<{ user_id: string }>('select user_id from outreach'),
        sql.many<{ user_id: string }>('select user_id from llm_calls'),
      ]),
    );
    for (const rows of [matches, outreach, calls]) {
      expect(rows.length).toBe(1);
      expect(rows.every((r) => r.user_id === userA)).toBe(true);
    }
  });

  it("A's update and delete of B's outreach affect 0 rows", async () => {
    expect(await asUser(userA, (sql) => sql.run(`update outreach set body = 'hijack' where id = $1`, [outreachB]))).toBe(0);
    expect(await asUser(userA, (sql) => sql.run('delete from outreach where id = $1', [outreachB]))).toBe(0);
    const b = await asAdmin((sql) => sql.one<{ body: string }>('select body from outreach where id = $1', [outreachB]));
    expect(b?.body).toBe('Hello');
  });

  it('A cannot dismiss B\'s match', async () => {
    const n = await asUser(userA, (sql) =>
      sql.run('update matches set dismissed = true where user_id = $1 and company_id = $2', [userB, companyId]),
    );
    expect(n).toBe(0);
  });
});

describe('server-only tables', () => {
  it('A cannot select mail_accounts', async () => {
    await expect(asUser(userA, (sql) => sql.many('select * from mail_accounts'))).rejects.toThrow(/permission denied/);
  });

  it('A cannot read or change a stored app password (secret_enc)', async () => {
    await asAdmin((sql) =>
      sql.run(
        `update mail_accounts
            set provider = 'imap', access_token_enc = null, imap_host = 'imap.example.test', imap_port = 993,
                smtp_host = 'smtp.example.test', smtp_port = 465, username = 'a@example.test', secret_enc = 'enc-secret',
                drafts_mailbox = 'Drafts'
          where user_id = $1`,
        [userA],
      ),
    );
    await expect(asUser(userA, (sql) => sql.many('select secret_enc from mail_accounts'))).rejects.toThrow(/permission denied/);
    await expect(
      asUser(userA, (sql) => sql.run(`update mail_accounts set secret_enc = 'x' where user_id = $1`, [userA])),
    ).rejects.toThrow(/permission denied/);
    await expect(
      asUser(userA, (sql) =>
        sql.run(`insert into mail_accounts (user_id, provider, email, secret_enc) values ($1, 'imap', 'x@example.test', 'x')`, [userA]),
      ),
    ).rejects.toThrow(/permission denied/);
    const stored = await asAdmin((sql) =>
      sql.one<{ provider: string; secret_enc: string }>('select provider, secret_enc from mail_accounts where user_id = $1', [userA]),
    );
    expect(stored).toEqual({ provider: 'imap', secret_enc: 'enc-secret' });
  });

  it('mail_accounts only accepts known providers', async () => {
    await expect(
      asAdmin((sql) => sql.run(`update mail_accounts set provider = 'pop3' where user_id = $1`, [userB])),
    ).rejects.toThrow(/check constraint/);
  });

  it('A cannot select auth.users', async () => {
    await expect(asUser(userA, (sql) => sql.many('select * from auth.users'))).rejects.toThrow(/permission denied/);
  });

  it('A cannot select auth.sessions', async () => {
    await expect(asUser(userA, (sql) => sql.many('select * from auth.sessions'))).rejects.toThrow(/permission denied/);
  });

  it('A cannot insert companies', async () => {
    await expect(
      asUser(userA, (sql) => sql.run(`insert into companies (slug, name) values ('evil', 'Evil')`)),
    ).rejects.toThrow(/permission denied/);
  });

  it('A cannot insert signals', async () => {
    await expect(
      asUser(userA, (sql) =>
        sql.run(
          `insert into signals (company_id, source, kind, title, url, published_at) values ($1, 'news', 'launch', 't', 'https://x.example.com', now())`,
          [companyId],
        ),
      ),
    ).rejects.toThrow(/permission denied/);
  });

  it('A can read companies and signals', async () => {
    const [companies, signals] = await asUser(userA, (sql) =>
      Promise.all([sql.many<{ id: string }>('select id from companies'), sql.many<{ id: string }>('select id from signals')]),
    );
    expect(companies.map((c) => c.id)).toContain(companyId);
    expect(signals.map((s) => s.id)).toContain(signalId);
  });
});

describe('guards on own rows', () => {
  it("A cannot set own outreach stage to 'sent'", async () => {
    await expect(
      asUser(userA, (sql) => sql.run(`update outreach set stage = 'sent' where id = $1`, [outreachA])),
    ).rejects.toThrow(/confirmed mail action/);
  });

  it("A cannot set own outreach stage to 'in_drafts'", async () => {
    await expect(
      asUser(userA, (sql) => sql.run(`update outreach set stage = 'in_drafts' where id = $1`, [outreachA])),
    ).rejects.toThrow(/confirmed mail action/);
  });

  it("the old 'in_gmail' stage no longer exists", async () => {
    await expect(
      asAdmin((sql) => sql.run(`update outreach set stage = 'in_gmail' where id = $1`, [outreachA])),
    ).rejects.toThrow(/check constraint/);
  });

  it('A cannot write mail ids, threading or sent_at directly', async () => {
    for (const set of [
      'sent_at = now()',
      'replied_at = now()',
      "draft_id = 'd1'",
      "message_id = 'm1'",
      "thread_id = 't1'",
      "mail_provider = 'imap'",
      'sequence = 3',
      'parent_id = null',
    ]) {
      await expect(
        asUser(userA, (sql) => sql.run(`update outreach set ${set} where id = $1`, [outreachA])),
        set,
      ).rejects.toThrow(/permission denied/);
    }
  });

  it("A cannot insert outreach already marked 'in_drafts'", async () => {
    await expect(
      asUser(userA, (sql) =>
        sql.run(`insert into outreach (user_id, company_id, stage) values ($1, $2, 'in_drafts')`, [userA, companyId]),
      ),
    ).rejects.toThrow(/row-level security/);
  });

  it('A can insert an own follow-up draft linked to the first note', async () => {
    const row = await asUser(userA, (sql) =>
      sql.one<{ id: string; sequence: number; parent_id: string }>(
        `insert into outreach (user_id, company_id, parent_id, sequence, subject, body)
         values ($1, $2, $3, 1, 'Re: A subject', 'Follow-up') returning id, sequence, parent_id`,
        [userA, companyId, outreachA],
      ),
    );
    expect(row).toMatchObject({ sequence: 1, parent_id: outreachA });
    await asAdmin((sql) => sql.run('delete from outreach where id = $1', [row?.id]));
  });

  it('the server can mark confirmed drafts and sends', async () => {
    const saved = await asAdmin((sql) =>
      sql.run(
        `update outreach set stage = 'in_drafts', draft_id = 'd1', message_id = 'm1', thread_id = 't1', mail_provider = 'imap'
          where id = $1 and user_id = $2`,
        [outreachA, userA],
      ),
    );
    expect(saved).toBe(1);
    const sent = await asAdmin((sql) =>
      sql.run(`update outreach set stage = 'sent', sent_at = now() where id = $1 and user_id = $2`, [outreachA, userA]),
    );
    expect(sent).toBe(1);
    const seen = await asUser(userA, (sql) =>
      sql.one<{ stage: string; mail_provider: string }>('select stage, mail_provider from outreach where id = $1', [outreachA]),
    );
    expect(seen).toEqual({ stage: 'sent', mail_provider: 'imap' });
    await asAdmin((sql) =>
      sql.run(
        `update outreach set stage = 'draft', sent_at = null, draft_id = null, message_id = null, thread_id = null, mail_provider = null
          where id = $1`,
        [outreachA],
      ),
    );
  });

  it('A cannot set daily_send_limit above the cap', async () => {
    await expect(
      asUser(userA, (sql) => sql.run('update profiles set daily_send_limit = 99 where id = $1', [userA])),
    ).rejects.toThrow(/check constraint/);
  });

  it('A can update allowed profile columns, including jsonb', async () => {
    const n = await asUser(userA, (sql) =>
      sql.run(`update profiles set full_name = 'Ada', skills = $2, links = $3::jsonb where id = $1`, [
        userA,
        ['Go', 'SQL'],
        JSON.stringify({ github: 'https://github.example.com/ada' }),
      ]),
    );
    expect(n).toBe(1);
    const p = await asUser(userA, (sql) =>
      sql.one<{ full_name: string; skills: string[]; links: { github?: string } }>('select full_name, skills, links from profiles'),
    );
    expect(p).toEqual({ full_name: 'Ada', skills: ['Go', 'SQL'], links: { github: 'https://github.example.com/ada' } });
  });

  it('A can insert an own draft and update its body', async () => {
    const row = await asUser(userA, (sql) =>
      sql.one<{ id: string }>(
        `insert into outreach (user_id, company_id, signal_id, subject, body, recipient_name, recipient_role, notes)
         values ($1, $2, $3, 'Hi', 'First', '', '', '') returning id`,
        [userA, companyId, signalId],
      ),
    );
    expect(row?.id).toBeTruthy();
    const n = await asUser(userA, (sql) => sql.run(`update outreach set body = 'Second' where id = $1`, [row?.id]));
    expect(n).toBe(1);
    const saved = await asUser(userA, (sql) => sql.one<{ body: string; stage: string }>('select body, stage from outreach where id = $1', [row?.id]));
    expect(saved).toEqual({ body: 'Second', stage: 'draft' });
  });

  it('A cannot insert outreach for B', async () => {
    await expect(
      asUser(userA, (sql) =>
        sql.run(`insert into outreach (user_id, company_id, subject) values ($1, $2, 'x')`, [userB, companyId]),
      ),
    ).rejects.toThrow(/row-level security/);
  });

  it("A cannot insert outreach already marked 'sent'", async () => {
    await expect(
      asUser(userA, (sql) =>
        sql.run(`insert into outreach (user_id, company_id, stage) values ($1, $2, 'sent')`, [userA, companyId]),
      ),
    ).rejects.toThrow(/row-level security/);
  });
});

describe('withUser', () => {
  it('rejects a malformed user id', async () => {
    await expect(asUser('not-a-uuid', (sql) => sql.many('select 1'))).rejects.toThrow(/invalid user id/);
  });
});

describe('company outreach count (shared limit across users)', () => {
  let co: string;
  let userC: string;
  let userD: string;
  const others = (userId: string) =>
    asUser(userId, (sql) => sql.one<{ n: number }>('select public.company_outreach_others($1) as n', [co])).then((r) => r?.n);

  beforeAll(async () => {
    userC = await createUser('count-c@example.test');
    userD = await createUser('count-d@example.test');
    const row = await asAdmin((sql) =>
      sql.one<{ id: string }>(`insert into companies (slug, name) values ('count-co', 'Count Co') returning id`),
    );
    if (!row) throw new Error('company insert failed');
    co = row.id;
  });

  const add = (userId: string, cols: string, vals: string) =>
    asAdmin((sql) => sql.run(`insert into outreach (user_id, company_id, ${cols}) values ($1, $2, ${vals})`, [userId, co]));

  it('counts a fresh draft from someone else, but not your own', async () => {
    await add(userA, 'stage', `'draft'`);
    expect(await others(userB)).toBe(1);
    expect(await others(userA)).toBe(0);
  });

  it('lets an abandoned draft go after 7 days', async () => {
    await add(userB, 'stage, created_at', `'draft', now() - interval '10 days'`);
    expect(await others(userA)).toBe(0);
  });

  it('counts a note sent in the last 30 days, not one sent earlier', async () => {
    await add(userC, `stage, sent_at, created_at`, `'sent', now() - interval '20 days', now() - interval '21 days'`);
    await add(userD, `stage, sent_at, created_at`, `'sent', now() - interval '40 days', now() - interval '41 days'`);
    expect(await others(userA)).toBe(1);
    expect(await others(userB)).toBe(2);
  });

  it('counts each person once and ignores follow-ups', async () => {
    const root = await asAdmin((sql) =>
      sql.one<{ id: string }>(`select id from outreach where user_id = $1 and company_id = $2`, [userC, co]),
    );
    await add(userC, 'stage, sent_at', `'sent', now()`);
    // D's first note is too old to count; a fresh follow-up in that thread must not bring D back.
    const oldRoot = await asAdmin((sql) =>
      sql.one<{ id: string }>(`select id from outreach where user_id = $1 and company_id = $2`, [userD, co]),
    );
    await asAdmin((sql) =>
      sql.run(`insert into outreach (user_id, company_id, parent_id, sequence, stage) values ($1, $2, $3, 1, 'draft')`, [
        userD,
        co,
        oldRoot?.id,
      ]),
    );
    expect(root?.id).toBeTruthy();
    expect(await others(userA)).toBe(1);
  });

  it('lets a closed note that was saved but never sent go', async () => {
    const userE = await createUser('count-e@example.test');
    await add(userE, 'stage, draft_id', `'closed', 'draft-1'`);
    expect(await others(userA)).toBe(1);
    await add(userE, 'stage, draft_id', `'in_drafts', 'draft-2'`);
    expect(await others(userA)).toBe(2);
  });
});
