import 'server-only';
import { z } from 'zod';
import { generateJson } from '../client';
import { CLICHE_PHRASES, countWords, findCliches, findPlaceholders } from '@/lib/checks';
import type { CompanyRow, OutreachRow, ProfileRow, SignalRow } from '@/lib/database.types';
import { unsupportedNumbers } from './pitch';

/**
 * A short, polite follow-up to a note the candidate already sent. Grounded only in the first note,
 * the signal it was based on and the candidate's own name. No guilt-tripping, no pressure.
 */

export interface FollowUpInput {
  userId: string | null;
  profile: Pick<ProfileRow, 'full_name'>;
  company: Pick<CompanyRow, 'name'>;
  signal: Pick<SignalRow, 'kind' | 'title' | 'summary'> | null;
  /** The first note in the thread. */
  original: Pick<OutreachRow, 'subject' | 'body' | 'recipient_name' | 'sent_at'>;
  /** 1 for the first follow-up, 2 for the second. */
  sequence: number;
  now?: Date;
}

export const followUpSchema = z.object({ body: z.string().min(40).max(1200) });

export const WORDS_MIN = 40;
export const WORDS_MAX = 80;

/** Pressure, guilt and filler that make follow-ups worse. Matched case-insensitively. */
export const GUILT_PHRASES: readonly string[] = [
  'just following up',
  'just checking in',
  'bumping this',
  'bump this',
  'bumping this up',
  'circling back',
  'per my last email',
  'as per my previous email',
  'as i mentioned',
  'did you get a chance',
  'did you have a chance',
  "haven't heard back",
  'have not heard back',
  'never heard back',
  "didn't hear back",
  'sorry to bother',
  'sorry to bug',
  'friendly reminder',
  'gentle reminder',
  'i know you are busy',
  "i know you're busy",
  'last chance',
  'final attempt',
  'in case you missed',
  'surely',
  'i assume',
  'ignored',
];

export function findGuiltPhrases(text: string): string[] {
  const lower = text.toLowerCase().replace(/’/g, "'");
  return GUILT_PHRASES.filter((p) => lower.includes(p));
}

export const FOLLOW_UP_SYSTEM = `You write a short, polite follow-up to a cold email a job seeker already sent.
You are warm, brief and plain-spoken. You never invent facts.

Hard rules:
1. Body length: ${WORDS_MIN}-${WORDS_MAX} words including greeting and sign-off. Plain text, no markdown, no bullet points, no emoji, no em or en dashes.
2. Shape: greeting line; one short paragraph that briefly recalls the first note (the signal it mentioned and the one thing the candidate offered) and adds a single new, low-pressure reason to talk drawn only from the FIRST NOTE or SIGNAL; one line restating the small ask (a 15-minute call) and making it easy to say no; sign-off.
3. Use ONLY facts in FIRST NOTE and SIGNAL. Do not add numbers, employers, products, customers or plans that are not written there.
4. Never guilt-trip or pressure. Never say or imply the reader ignored the email. Avoid entirely: ${GUILT_PHRASES.join('; ')}; ${CLICHE_PHRASES.join('; ')}.
5. Greeting: reuse the greeting style of the first note (same name or team).
6. Sign off with "Best," then the candidate's full name on the next line exactly as given. Nothing else after it.
7. Never use placeholders such as [Name], {{...}}, XXX or TBD.

Respond with a single JSON object: {"body": string}. Use \\n for line breaks inside body.`;

export function buildFollowUpPrompt(input: FollowUpInput): string {
  const { original, signal, company, profile, sequence } = input;
  const now = input.now ?? new Date();
  const days = original.sent_at ? Math.max(1, Math.round((now.getTime() - Date.parse(original.sent_at)) / 86_400_000)) : null;
  return [
    'COMPANY',
    `Name: ${company.name}`,
    '',
    'SIGNAL',
    signal ? `[${signal.kind}] ${signal.title}${signal.summary ? `\nSummary: ${signal.summary.slice(0, 500)}` : ''}` : '(none)',
    '',
    'FIRST NOTE',
    original.recipient_name ? `To: ${original.recipient_name}` : '',
    `Subject: ${original.subject}`,
    original.body.slice(0, 2500),
    '',
    'CANDIDATE',
    `Full name: ${profile.full_name}`,
    '',
    `This is follow-up number ${sequence}${days ? `, about ${days} days after the first note` : ''}. ${sequence > 1 ? 'Make it even shorter and offer to close the loop if now is not a good time.' : ''}`.trim(),
    'Write the follow-up now.',
  ]
    .filter((l, i, arr) => l !== '' || arr[i - 1] !== '')
    .join('\n');
}

function tidy(text: string): string {
  return text
    .replace(/\r\n?/g, '\n')
    .replace(/[‐‑‒]/g, '-')
    .replace(/\s*[–—]\s*/g, ' - ')
    .replace(/[  ]/g, ' ')
    .replace(/^subject:.*\n+/i, '')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function finalizeFollowUp(raw: z.infer<typeof followUpSchema>, input: FollowUpInput): string {
  const body = tidy(raw.body);
  const name = input.profile.full_name.trim();
  return !name || body.includes(name) ? body : `${body}\n\nBest,\n${name}`;
}

/** Everything the follow-up may draw facts (numbers) from. */
function corpus(input: FollowUpInput): string {
  return [input.original.subject, input.original.body, input.signal?.title ?? '', input.signal?.summary ?? '', input.company.name, input.profile.full_name].join('\n');
}

/** Problems that warrant one rewrite pass. Empty when the follow-up is clean. */
export function followUpProblems(body: string, input: FollowUpInput): string[] {
  const problems: string[] = [];
  const guilt = findGuiltPhrases(body);
  if (guilt.length) problems.push(`Remove pressure or guilt: ${guilt.map((g) => `"${g}"`).join(', ')}.`);
  const cliches = findCliches(body);
  if (cliches.length) problems.push(`Remove these stock phrases: ${cliches.map((c) => `"${c}"`).join(', ')}.`);
  const placeholders = findPlaceholders(body);
  if (placeholders.length) problems.push(`Remove these placeholders: ${placeholders.join(', ')}.`);
  const numbers = unsupportedNumbers(body, corpus(input));
  if (numbers.length) problems.push(`These numbers are not in the first note or signal; remove them: ${numbers.join(', ')}.`);
  const words = countWords(body);
  if (words < WORDS_MIN || words > WORDS_MAX + 10) problems.push(`The body is ${words} words; make it ${WORDS_MIN}-${WORDS_MAX} words.`);
  return problems;
}

export async function draftFollowUp(input: FollowUpInput): Promise<string> {
  const first = finalizeFollowUp(
    await generateJson({
      purpose: 'follow-up-draft',
      userId: input.userId,
      tier: 'smart',
      system: FOLLOW_UP_SYSTEM,
      prompt: buildFollowUpPrompt(input),
      temperature: 0.5,
      maxTokens: 700,
      schema: followUpSchema,
    }),
    input,
  );
  const problems = followUpProblems(first, input);
  if (problems.length === 0) return first;

  try {
    const second = finalizeFollowUp(
      await generateJson({
        purpose: 'follow-up-rewrite',
        userId: input.userId,
        tier: 'smart',
        system: FOLLOW_UP_SYSTEM,
        prompt: [
          buildFollowUpPrompt(input),
          '',
          'PREVIOUS DRAFT',
          JSON.stringify({ body: first }),
          '',
          'Rewrite it to fix these problems, keeping everything else that is accurate:',
          ...problems.map((p) => `- ${p}`),
          'Return the JSON object again.',
        ].join('\n'),
        temperature: 0.3,
        maxTokens: 700,
        schema: followUpSchema,
      }),
      input,
    );
    return followUpProblems(second, input).length <= problems.length ? second : first;
  } catch (err) {
    console.error('[follow-up] rewrite pass failed; keeping first draft', err instanceof Error ? err.message : err);
    return first;
  }
}
