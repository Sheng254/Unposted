import { createHash, timingSafeEqual } from 'node:crypto';
import { NextResponse, type NextRequest } from 'next/server';
import { env, ConfigError } from '@/server/env';
import { checkRepliesForAllUsers } from '@/server/mail/replies';

export const maxDuration = 60;
export const dynamic = 'force-dynamic';

/** Constant-time comparison of the Bearer token against CRON_SECRET (hashed so lengths always match). */
function isAuthorised(req: NextRequest, secret: string): boolean {
  const match = (req.headers.get('authorization') ?? '').match(/^Bearer\s+(.+)$/);
  if (!match) return false;
  const given = createHash('sha256').update(match[1]).digest();
  const expected = createHash('sha256').update(secret).digest();
  return timingSafeEqual(given, expected);
}

/** Marks outreach as Replied when the recipient has answered. Bearer CRON_SECRET only. */
async function handle(req: NextRequest): Promise<NextResponse> {
  let secret: string;
  try {
    secret = env.cronSecret();
  } catch (err) {
    if (err instanceof ConfigError) return NextResponse.json({ error: 'Cron is not configured.' }, { status: 503 });
    throw err;
  }
  if (!isAuthorised(req, secret)) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  const started = Date.now();
  try {
    const result = await checkRepliesForAllUsers();
    return NextResponse.json({ ok: true, durationMs: Date.now() - started, ...result });
  } catch (err) {
    console.error('[cron/replies] failed', err instanceof Error ? err.message : err);
    return NextResponse.json({ ok: false, error: 'Reply check failed. Check the server logs.' }, { status: 500 });
  }
}

export const GET = handle;
export const POST = handle;
