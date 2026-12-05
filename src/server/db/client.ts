import 'server-only';
import { readdirSync, readFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { PGlite, types, type Transaction } from '@electric-sql/pglite';

/**
 * Embedded Postgres (PGlite, Postgres compiled to WebAssembly). Data persists in
 * DATABASE_DIR (default ./.data/postgres). No server, no account, no Docker.
 *
 * The connection is a superuser. User-scoped work runs in `withUser`, which switches
 * to the `authenticated` role and sets `app.user_id`, so Row Level Security is
 * enforced by Postgres for every query a user can trigger.
 */

type Params = unknown[];

export interface Sql {
  /** All rows. */
  many<T>(text: string, params?: Params): Promise<T[]>;
  /** First row or null. */
  one<T>(text: string, params?: Params): Promise<T | null>;
  /** Number of affected rows. */
  run(text: string, params?: Params): Promise<number>;
}

const toIso = (v: string) => new Date(v.includes('T') || v.includes('+') ? v : `${v}Z`).toISOString();

function createInstance(dataDir: string | undefined): PGlite {
  return new PGlite({
    dataDir,
    // Return timestamps as ISO strings (matching the API types) instead of Date objects.
    parsers: {
      [types.TIMESTAMPTZ]: (v: string) => toIso(v),
      [types.TIMESTAMP]: (v: string) => toIso(v),
    },
  });
}

const MIGRATIONS_DIR = path.join(process.cwd(), 'db', 'migrations');

export async function migrate(db: PGlite): Promise<void> {
  await db.exec(`create table if not exists public._migrations (name text primary key, applied_at timestamptz not null default now())`);
  const applied = new Set((await db.query<{ name: string }>('select name from public._migrations')).rows.map((r) => r.name));
  const files = readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith('.sql')).sort();
  for (const file of files) {
    if (applied.has(file)) continue;
    const sql = readFileSync(path.join(MIGRATIONS_DIR, file), 'utf8');
    await db.transaction(async (tx) => {
      await tx.exec(sql);
      await tx.query('insert into public._migrations (name) values ($1)', [file]);
    });
  }
}

/** Opens a fresh database (used by tests with an in-memory instance). */
export async function openDatabase(dataDir?: string): Promise<PGlite> {
  if (dataDir) mkdirSync(dataDir, { recursive: true });
  const db = createInstance(dataDir);
  await db.waitReady;
  await migrate(db);
  return db;
}

const globalForDb = globalThis as unknown as { __unpostedDb?: Promise<PGlite> };

/** Process-wide singleton (survives dev hot reloads). */
export function getDatabase(): Promise<PGlite> {
  if (!globalForDb.__unpostedDb) {
    const dir = process.env.DATABASE_DIR || path.join(process.cwd(), '.data', 'postgres');
    globalForDb.__unpostedDb = openDatabase(dir).catch((err) => {
      globalForDb.__unpostedDb = undefined;
      throw err;
    });
  }
  return globalForDb.__unpostedDb;
}

function bind(q: Pick<Transaction, 'query'>): Sql {
  return {
    many: async <T>(text: string, params: Params = []) => (await q.query<T>(text, params)).rows,
    one: async <T>(text: string, params: Params = []) => (await q.query<T>(text, params)).rows[0] ?? null,
    run: async (text: string, params: Params = []) => (await q.query(text, params)).affectedRows ?? 0,
  };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Runs `fn` in one transaction as the given user, with RLS enforced. */
export async function withUser<R>(userId: string, fn: (sql: Sql) => Promise<R>, db?: PGlite): Promise<R> {
  if (!UUID.test(userId)) throw new Error('withUser: invalid user id');
  const conn = db ?? (await getDatabase());
  return conn.transaction(async (tx) => {
    await tx.query('set local role authenticated');
    await tx.query(`select set_config('app.user_id', $1, true)`, [userId]);
    return fn(bind(tx));
  });
}

/**
 * Runs `fn` in one transaction with full privileges (bypasses RLS). Only for
 * ingestion, matching writes, token storage, confirmed Gmail transitions, auth,
 * and the LLM log — always after the caller has been authorised.
 */
export async function withAdmin<R>(fn: (sql: Sql) => Promise<R>, db?: PGlite): Promise<R> {
  const conn = db ?? (await getDatabase());
  return conn.transaction(async (tx) => fn(bind(tx)));
}

/** A user-scoped handle where each call is its own RLS transaction. Passed to page queries as `session.db`. */
export function userSql(userId: string, db?: PGlite): Sql {
  return {
    many: (text, params) => withUser(userId, (s) => s.many(text, params), db),
    one: (text, params) => withUser(userId, (s) => s.one(text, params), db),
    run: (text, params) => withUser(userId, (s) => s.run(text, params), db),
  };
}

export const adminSql: Sql = {
  many: (text, params) => withAdmin((s) => s.many(text, params)),
  one: (text, params) => withAdmin((s) => s.one(text, params)),
  run: (text, params) => withAdmin((s) => s.run(text, params)),
};
