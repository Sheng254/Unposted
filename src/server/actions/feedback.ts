'use server';

import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { requireUser } from '@/server/auth';
import { runAction, type ActionResult } from '@/server/action-result';
import { dismissMatch } from '@/server/actions/signals';

/** Feedback a user can give from the company page. Outcome kinds (got_reply, got_interview) are recorded elsewhere. */
const companyFeedbackKind = z.enum(['relevant', 'not_relevant', 'wrong_company', 'not_hiring'], {
  errorMap: () => ({ message: 'That feedback option is not valid.' }),
});
export type CompanyFeedbackKind = z.infer<typeof companyFeedbackKind>;

const companyId = z.string().uuid('That company link is not valid.');
const signalId = z.string().uuid('That signal link is not valid.').nullable().optional();

/** "Relevant" and "Not relevant" contradict each other, so choosing one clears the other. */
const OPPOSITE: Partial<Record<CompanyFeedbackKind, CompanyFeedbackKind>> = {
  relevant: 'not_relevant',
  not_relevant: 'relevant',
};

function refresh(id: string) {
  revalidatePath(`/companies/${id}`);
  revalidatePath('/companies');
  revalidatePath('/today');
  revalidatePath('/quality');
}

/**
 * Records the user's feedback on a company (and optionally one of its signals). RLS only allows
 * inserting your own rows. "Not relevant" also dismisses the match.
 */
export async function giveFeedback(
  company: string,
  kind: CompanyFeedbackKind,
  signal?: string | null,
): Promise<ActionResult<{ dismissed: boolean }>> {
  return runAction(async () => {
    const id = companyId.parse(company);
    const k = companyFeedbackKind.parse(kind);
    const sig = signalId.parse(signal) ?? null;
    const session = await requireUser();

    const opposite = OPPOSITE[k];
    if (opposite) {
      await session.db.run('delete from feedback where user_id = $1 and company_id = $2 and kind = $3', [session.userId, id, opposite]);
    }
    await session.db.run(
      `insert into feedback (user_id, company_id, signal_id, kind)
       values ($1, $2, $3, $4)
       on conflict (user_id, company_id, kind) do nothing`,
      [session.userId, id, sig, k],
    );

    let dismissed = false;
    if (k === 'not_relevant') {
      // The company may not be in this user's matches; feedback is still recorded.
      const result = await dismissMatch(id);
      dismissed = result.ok;
    }
    refresh(id);
    return { dismissed };
  });
}

/** Removes one piece of feedback. Does not restore a dismissed match; use Restore for that. */
export async function undoFeedback(company: string, kind: CompanyFeedbackKind): Promise<ActionResult> {
  return runAction(async () => {
    const id = companyId.parse(company);
    const k = companyFeedbackKind.parse(kind);
    const session = await requireUser();
    await session.db.run('delete from feedback where user_id = $1 and company_id = $2 and kind = $3', [session.userId, id, k]);
    refresh(id);
    return undefined;
  });
}
