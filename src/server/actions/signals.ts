'use server';

import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { requireUser } from '@/server/auth';
import { LimitError, runAction, type ActionResult } from '@/server/action-result';
import { minutesUntilRefresh, runIngest } from '@/server/signals/ingest';
import { getOrCreateFitSummary, recomputeMatchesForUser } from '@/server/matching/recompute';

const companyIdSchema = z.string().uuid('That company link is not valid.');

/** Pull fresh signals from every enabled source, then re-rank the user's companies. Throttled to once per 15 minutes. */
export async function refreshSignals(): Promise<ActionResult<{ inserted: number }>> {
  return runAction(async () => {
    const session = await requireUser();
    const wait = await minutesUntilRefresh();
    if (wait > 0) {
      throw new LimitError(`Signals were refreshed recently. Try again in ${wait} minute${wait === 1 ? '' : 's'}.`);
    }
    const { runs } = await runIngest({ triggeredBy: session.userId });
    await recomputeMatchesForUser(session.userId);
    revalidatePath('/companies');
    revalidatePath('/today');
    return { inserted: runs.reduce((sum, r) => sum + r.inserted, 0) };
  });
}

async function setDismissed(companyId: string, dismissed: boolean): Promise<ActionResult> {
  return runAction(async () => {
    const id = companyIdSchema.parse(companyId);
    const session = await requireUser();
    // RLS limits this to the caller's own row; only `dismissed` is updatable.
    const updated = await session.db.run('update matches set dismissed = $2 where company_id = $1', [id, dismissed]);
    if (updated === 0) {
      throw new z.ZodError([{ code: 'custom', path: ['companyId'], message: 'That company is not in your matches any more. Refresh the page.' }]);
    }
    revalidatePath('/companies');
    revalidatePath(`/companies/${id}`);
    revalidatePath('/today');
    return undefined;
  });
}

/** Hide a company from the ranked list. */
export async function dismissMatch(companyId: string): Promise<ActionResult> {
  return setDismissed(companyId, true);
}

/** Bring a dismissed company back. */
export async function restoreMatch(companyId: string): Promise<ActionResult> {
  return setDismissed(companyId, false);
}

/**
 * The "why you" summary for a company. Generated on demand and cached for 7 days.
 */
export async function loadFitSummary(companyId: string): Promise<ActionResult<string>> {
  return runAction(async () => {
    const id = companyIdSchema.parse(companyId);
    const session = await requireUser();
    return getOrCreateFitSummary(session.userId, id);
  });
}
