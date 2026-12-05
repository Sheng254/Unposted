import 'server-only';
import { ZodError } from 'zod';
import { AuthError } from './auth';
import { ConfigError } from './env';

export type ActionResult<T = undefined> =
  | { ok: true; data: T }
  | { ok: false; error: string; code: 'auth' | 'config' | 'validation' | 'limit' | 'upstream' | 'unknown' };

export class LimitError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'LimitError';
  }
}

export class UpstreamError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UpstreamError';
  }
}

/** Wrap a server action body so every failure becomes a user-readable, typed result. */
export async function runAction<T>(fn: () => Promise<T>): Promise<ActionResult<T>> {
  try {
    return { ok: true, data: await fn() };
  } catch (err) {
    return toActionError(err);
  }
}

export function toActionError(err: unknown): Extract<ActionResult, { ok: false }> {
  if (err instanceof AuthError) return { ok: false, error: err.message, code: 'auth' };
  if (err instanceof ConfigError) {
    console.error('[action] configuration', err.message);
    return { ok: false, error: err.userMessage, code: 'config' };
  }
  if (err instanceof LimitError) return { ok: false, error: err.message, code: 'limit' };
  if (err instanceof UpstreamError) return { ok: false, error: err.message, code: 'upstream' };
  if (err instanceof ZodError) {
    return { ok: false, error: err.issues[0]?.message ?? 'Some fields are invalid.', code: 'validation' };
  }
  console.error('[action] unexpected error', err);
  return { ok: false, error: 'Something went wrong. Please try again.', code: 'unknown' };
}
