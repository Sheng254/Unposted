import 'server-only';
import { z } from 'zod';
import { generateJson } from '../client';
import { CLICHE_PHRASES, countWords, findCliches, findPlaceholders, inventedAffiliation } from '@/lib/checks';
import type { CompanyRow, MatchRow, ProfileRow, SignalRow } from '@/lib/database.types';

/**
 * Writes a short cold note grounded only in (a) the company's live signals and (b) the candidate's resume.
 * Post-generation guards: a named recipient must appear verbatim in a signal, numbers must come from
 * the facts, and clichés / placeholders / length problems trigger exactly one rewrite pass.
 */

export interface PitchInput {
  userId: string | null;
  profile: Pick<
    ProfileRow,
    'full_name' | 'headline' | 'location' | 'years_experience' | 'summary' | 'skills' | 'experience' | 'links' | 'resume_text' | 'target_roles'
  >;
  company: Pick<CompanyRow, 'name' | 'website' | 'domain' | 'industry' | 'description' | 'location'>;
  signals: Pick<SignalRow, 'kind' | 'title' | 'summary' | 'amount_usd' | 'published_at' | 'source'>[];
  match: Pick<MatchRow, 'reasons' | 'fit_summary'> | null;
}

export interface Pitch {
  subject: string;
  body: string;
  /** A real person named in a signal, or ''. Never a guess. */
  recipientName: string;
  /** That person's role as stated in the signal, or ''. */
  recipientRole: string;
  /** The title the candidate should look for (a suggestion, not a person). */
  suggestedRole: string;
  /** One sentence on why this note, for the candidate. */
  angle: string;
}

export const pitchSchema = z.object({
  subject: z.string().min(3).max(140),
  body: z.string().min(80).max(2500),
  recipient_name: z.string().max(80).default(''),
  recipient_role: z.string().max(80).default(''),
  suggested_role: z.string().max(80).default(''),
  angle: z.string().max(300).default(''),
});

export type RawPitch = z.infer<typeof pitchSchema>;

const WORDS_MIN = 90;
const WORDS_MAX = 140;
/** Numbers a note may use without them appearing in the facts (e.g. "a 15-minute call"). */
const ALLOWED_NUMBERS = new Set(['10', '15', '20', '30']);

export const PITCH_SYSTEM = `You write short cold emails from a job seeker to someone at a company that just showed a hiring signal.
You are precise and plain-spoken. You never invent facts.

Hard rules:
1. Use ONLY the facts in the COMPANY SIGNALS and CANDIDATE sections. Do not add facts about the company (products, customers, team size, investors, plans) that are not written there. Do not add employers, titles, metrics or skills the candidate does not have. The candidate has never worked at the company they are writing to unless it is in their experience: never write "I set up <Company>'s office" or "my time at <Company>". Do not describe what the company is building or needs beyond the words in the signal; connect the proof point to the signal's own wording instead.
2. Body length: ${WORDS_MIN}-${WORDS_MAX} words including greeting and sign-off. Plain text, no bullet points, no markdown, no emoji, no em or en dashes. Use this shape, with a blank line between parts:
   - Greeting line.
   - Paragraph 1 (2 sentences): the signal and what it usually means (rule 3), then who the candidate is and the kind of role they want (from "Looking for"), stated plainly and briefly.
   - Paragraph 2 (2-3 sentences): the proof point with its context: where, what they built or changed, the result with its number, and the skills used.
   - Paragraph 3 (1-2 sentences): what the candidate would like to work on there, framed as their own interest and tied to the signal's wording (never claims about the company's plans), then the ask.
   - Sign-off.
3. First sentence after the greeting names the LEAD SIGNAL and what it usually means for the candidate's kind of work, in plain words, like a person who knows the industry would say it (e.g. "A bigger Singapore office usually means someone has to build out the operations behind it." or "A $57.5M Series B usually means the backend has to grow up fast."). Say "usually" rather than claiming the company's plans. Do not name the news source or give a full date. Never open with "Congrats", "Congratulations", "I hope", "My name is", "I came across", "I saw", "I noticed" or "I am writing".
4. Exactly one concrete proof point (never two) from the candidate's experience that is relevant to the lead signal. When the lead signal lists teams or roles, connect the proof point to the one closest to the candidate's own field, and never pitch the candidate for a team outside it. If the candidate's experience has a number (%, $, x, users, ms, etc.), quote that number exactly as written.
5. One clear, low-friction ask: a 15-minute call. No attachments, no "please consider me", no request to forward a resume.
6. Sign off with "Best," then the candidate's full name on the next line exactly as given. If a LinkedIn or GitHub URL is provided you may add it on the line after the name; nothing else.
7. Greeting: if a real person is named in the signals, "Hi <their first name>,". Otherwise just "Hi,". Never "Hi <Company> team," or "Dear Hiring Manager".
8. Never use placeholders such as [Name], [Company], {{...}}, XXX or TBD. Every word must be sendable as-is.
9. Avoid these phrases entirely: ${CLICHE_PHRASES.join('; ')}.
10. Subject: under 60 characters, specific to the signal and the candidate's skill, no clickbait, no "Opportunity", no exclamation marks.

Recipient fields:
- recipient_name / recipient_role: fill ONLY if a real person is explicitly named in the signal title or summary (e.g. "CEO Jane Doe" gives "Jane Doe" / "CEO"). Copy the name exactly. Otherwise both must be "".
- suggested_role: the job title the candidate should look up and contact at this company for their target role (e.g. "Head of Engineering", "CTO", "VP Product"). This is advice, not a person.
- angle: one sentence telling the candidate why this note should land (which signal, which proof point).

Respond with a single JSON object: {"subject": string, "body": string, "recipient_name": string, "recipient_role": string, "suggested_role": string, "angle": string}. Use \\n for line breaks inside body.`;

function formatUsd(amount: number): string {
  if (amount >= 1e9) return `$${+(amount / 1e9).toFixed(1)}B`;
  if (amount >= 1e6) return `$${+(amount / 1e6).toFixed(1)}M`;
  if (amount >= 1e3) return `$${+(amount / 1e3).toFixed(0)}K`;
  return `$${amount}`;
}

function signalLine(s: PitchInput['signals'][number], label: string): string {
  return [
    `${label}[${s.kind}, ${s.published_at.slice(0, 10)}, via ${s.source}] ${s.title}`,
    s.summary ? `   Summary: ${s.summary.slice(0, 600)}` : '',
    s.amount_usd ? `   Amount: ${formatUsd(s.amount_usd)}` : '',
  ]
    .filter(Boolean)
    .join('\n');
}

/**
 * The newest signal is the one the note is about (the outreach row records it as "Based on"). Older ones are
 * background only, so the model can't build the note around a different, possibly unrelated item.
 */
function signalLines(signals: PitchInput['signals']): string {
  const sorted = [...signals].sort((a, b) => Date.parse(b.published_at) - Date.parse(a.published_at)).slice(0, 3);
  if (sorted.length === 0) return '';
  const [lead, ...rest] = sorted;
  return [
    'LEAD SIGNAL (the note is about this one):',
    signalLine(lead, ''),
    rest.length ? '\nOther recent signals (background only; do not make the note about them):' : '',
    ...rest.map((s) => signalLine(s, '- ')),
  ]
    .filter(Boolean)
    .join('\n');
}

function experienceLines(profile: PitchInput['profile']): string {
  const items = (profile.experience ?? []).slice(0, 4);
  if (items.length === 0) return '';
  return items
    .map((e) => {
      const head = `- ${e.title}${e.company ? ` at ${e.company}` : ''}${e.start || e.end ? ` (${[e.start, e.end].filter(Boolean).join(' to ')})` : ''}`;
      return [head, ...(e.highlights ?? []).slice(0, 4).map((h) => `  * ${h}`)].join('\n');
    })
    .join('\n');
}

function numberedProofPoints(profile: PitchInput['profile']): string[] {
  return (profile.experience ?? []).flatMap((e) => (e.highlights ?? []).filter((h) => /\d/.test(h))).slice(0, 6);
}

export function buildPitchPrompt(input: PitchInput): string {
  const { profile, company, signals, match } = input;
  const experience = experienceLines(profile);
  const proof = numberedProofPoints(profile);
  const link = profile.links?.linkedin || profile.links?.github || '';
  const sections = [
    'COMPANY',
    `Name: ${company.name}`,
    company.website || company.domain ? `Website: ${company.website || company.domain}` : '',
    company.industry ? `Industry: ${company.industry}` : '',
    company.location ? `Location: ${company.location}` : '',
    company.description ? `Description: ${company.description.slice(0, 500)}` : '',
    '',
    'COMPANY SIGNALS (newest first)',
    signalLines(signals) || '(none)',
    '',
    'CANDIDATE',
    `Full name: ${profile.full_name}`,
    profile.headline ? `Headline: ${profile.headline}` : '',
    profile.years_experience ? `Years of experience: ${profile.years_experience}` : '',
    profile.location ? `Location: ${profile.location}` : '',
    profile.target_roles?.length ? `Looking for: ${profile.target_roles.join(', ')}` : '',
    profile.skills?.length ? `Skills: ${profile.skills.slice(0, 20).join(', ')}` : '',
    profile.summary ? `Summary: ${profile.summary.slice(0, 600)}` : '',
    link ? `Profile link: ${link}` : '',
    experience ? `Experience:\n${experience}` : `Resume text:\n${(profile.resume_text ?? '').slice(0, 3000)}`,
    proof.length ? `\nProof points that contain numbers (prefer the one most relevant to the signal):\n${proof.map((p) => `- ${p}`).join('\n')}` : '',
    '',
    match?.reasons?.length ? `WHY THIS COMPANY FITS (from matching)\n${match.reasons.map((r) => `- ${r.label}`).join('\n')}` : '',
    match?.fit_summary ? `Fit summary: ${match.fit_summary}` : '',
    '',
    'Write the email now.',
  ];
  return sections.filter((l, i, arr) => l !== '' || arr[i - 1] !== '').join('\n');
}

/** All text the note is allowed to draw facts from. */
function factCorpus(input: PitchInput): string {
  const { profile, company, signals } = input;
  return [
    company.name, company.description, company.industry, company.location,
    ...signals.flatMap((s) => [s.title, s.summary, s.published_at, s.amount_usd ? formatUsd(s.amount_usd) : '']),
    profile.full_name, profile.headline, profile.summary, profile.resume_text, String(profile.years_experience ?? ''),
    ...(profile.experience ?? []).flatMap((e) => [e.title, e.company, e.start, e.end, ...(e.highlights ?? [])]),
    ...Object.values(profile.links ?? {}),
  ]
    .filter(Boolean)
    .join('\n');
}

/** Numbers in the note that do not appear anywhere in the facts. */
export function unsupportedNumbers(text: string, corpus: string): string[] {
  const numbers = text.match(/\d+(?:[.,]\d+)*/g) ?? [];
  const known = new Set(corpus.match(/\d+(?:[.,]\d+)*/g) ?? []);
  return [...new Set(numbers)].filter((n) => !known.has(n) && !ALLOWED_NUMBERS.has(n) && !corpus.includes(n));
}

function tidy(text: string): string {
  return text
    .replace(/\r\n?/g, '\n')
    .replace(/[\u2010\u2011\u2012]/g, '-')
    .replace(/\s*[\u2013\u2014]\s*/g, ' - ')
    .replace(/[\u00a0\u202f]/g, ' ')
    .replace(/^subject:.*\n+/i, '')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

const SIGN_OFF_RE = /^(?:best|thanks|thank you|cheers|regards|kind regards|best regards|warm regards),?$/i;

/**
 * Some models separate paragraphs with a single line break, which reads as a wall of text.
 * When a note has no blank lines at all, put one between every line, keeping "Best,\nName" together.
 */
export function spaceParagraphs(text: string): string {
  if (text.includes('\n\n')) return text;
  const lines = text.split('\n').filter((l) => l.trim());
  let out = '';
  lines.forEach((line, i) => {
    if (i === 0) out = line;
    else out += SIGN_OFF_RE.test(lines[i - 1].trim()) ? `\n${line}` : `\n\n${line}`;
  });
  return out;
}

function ensureSignOff(body: string, fullName: string): string {
  const name = fullName.trim();
  if (!name || body.includes(name)) return body;
  return `${body}\n\nBest,\n${name}`;
}

const LINK_RE = /\b(?:https?:\/\/|www\.)[^\s)>\]]+|\b(?:linkedin\.com|github\.com|gitlab\.com|x\.com|twitter\.com)\/[^\s)>\]]+/gi;

function normalizeLink(url: string): string {
  return url.toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/[/.,;:!?]+$/, '');
}

/**
 * Removes links the candidate never gave us (models like to invent a LinkedIn URL in the sign-off).
 * A link survives only if it appears in the profile links or the resume text.
 */
export function stripUnsupportedLinks(body: string, profile: PitchInput['profile']): string {
  const allowedSource = [...Object.values(profile.links ?? {}), profile.resume_text ?? ''].join('\n');
  const allowed = new Set((allowedSource.match(LINK_RE) ?? []).map(normalizeLink));
  for (const v of Object.values(profile.links ?? {})) if (v) allowed.add(normalizeLink(v));
  return body
    .split('\n')
    .map((line) => {
      const cleaned = line.replace(LINK_RE, (m) => (allowed.has(normalizeLink(m)) ? m : '')).replace(/[ \t]{2,}/g, ' ');
      return cleaned.trim() === '' && line.trim() !== '' ? null : cleaned.trimEnd();
    })
    .filter((l): l is string => l !== null)
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** Applies grounding guards to a model response. */
export function finalizePitch(raw: RawPitch, input: PitchInput): Pitch {
  const signalText = input.signals.map((s) => `${s.title}\n${s.summary}`).join('\n').toLowerCase();
  const name = raw.recipient_name.trim();
  const named = name.length > 1 && signalText.includes(name.toLowerCase());
  return {
    subject: raw.subject.replace(/[\r\n]+/g, ' ').replace(/[\u2010\u2011\u2012]/g, '-').replace(/\s*[\u2013\u2014]\s*/g, ' - ').trim(),
    body: ensureSignOff(spaceParagraphs(stripUnsupportedLinks(tidy(raw.body), input.profile)), input.profile.full_name),
    recipientName: named ? name : '',
    recipientRole: named ? raw.recipient_role.trim() : '',
    suggestedRole: raw.suggested_role.trim(),
    angle: raw.angle.trim(),
  };
}

const WEAK_OPENERS = /^(congratulations|congrats|i hope|i came across|i saw|i noticed|i am writing|i'm writing|my name is|dear hiring manager)\b/i;

/** The stock opener the first line after the greeting starts with, if any ("Congrats"). */
export function weakOpening(body: string): string | null {
  const lines = body.split('\n').map((l) => l.trim()).filter(Boolean);
  const first = /^(hi|hello|hey|dear)\b/i.test(lines[0] ?? '') ? lines[1] : lines[0];
  const m = WEAK_OPENERS.exec(first ?? '');
  return m ? m[1] : null;
}

/** Problems that warrant one rewrite pass. Empty when the note is clean. */
export function pitchProblems(pitch: Pitch, input: PitchInput): string[] {
  const problems: string[] = [];
  const text = `${pitch.subject}\n${pitch.body}`;
  const cliches = findCliches(text);
  if (cliches.length) problems.push(`Remove these stock phrases: ${cliches.map((c) => `"${c}"`).join(', ')}.`);
  const placeholders = findPlaceholders(text);
  if (placeholders.length) problems.push(`Replace these placeholders with real content from the facts or remove them: ${placeholders.join(', ')}.`);
  const numbers = unsupportedNumbers(text, factCorpus(input));
  if (numbers.length) problems.push(`These numbers are not in the facts; remove them or use the exact figures given: ${numbers.join(', ')}.`);
  const claims = inventedAffiliation(pitch.body, input.company.name, (input.profile.experience ?? []).map((e) => e.company));
  if (claims.length) problems.push(`The candidate never worked at ${input.company.name}. Rewrite so it does not say or imply they did: ${claims.map((c) => `"${c}"`).join(' ')}`);
  const opener = weakOpening(pitch.body);
  if (opener) problems.push(`Do not open with "${opener}". Start with what their news usually means for this kind of work, in plain words.`);
  const words = countWords(pitch.body);
  if (words < WORDS_MIN - 10 || words > WORDS_MAX + 15) problems.push(`The body is ${words} words; make it ${WORDS_MIN}-${WORDS_MAX} words.`);
  return problems;
}

export function buildRewritePrompt(input: PitchInput, pitch: Pitch, problems: string[]): string {
  return [
    buildPitchPrompt(input),
    '',
    'PREVIOUS DRAFT',
    JSON.stringify({ subject: pitch.subject, body: pitch.body }),
    '',
    'Rewrite the draft to fix these problems while keeping everything else that is accurate. If it must be longer, explain more specifically why the one proof point matters for the signal; do not add a second proof point or new facts:',
    ...problems.map((p) => `- ${p}`),
    'Return the full JSON object again.',
  ].join('\n');
}

export async function draftPitch(input: PitchInput): Promise<Pitch> {
  const first = finalizePitch(
    await generateJson({
      purpose: 'pitch-draft',
      userId: input.userId,
      tier: 'smart',
      system: PITCH_SYSTEM,
      prompt: buildPitchPrompt(input),
      temperature: 0.5,
      maxTokens: 1400,
      schema: pitchSchema,
    }),
    input,
  );

  const problems = pitchProblems(first, input);
  if (problems.length === 0) return first;

  try {
    const second = finalizePitch(
      await generateJson({
        purpose: 'pitch-rewrite',
        userId: input.userId,
        tier: 'smart',
        system: PITCH_SYSTEM,
        prompt: buildRewritePrompt(input, first, problems),
        temperature: 0.3,
        maxTokens: 1400,
        schema: pitchSchema,
      }),
      input,
    );
    // Keep whichever version has fewer problems.
    return pitchProblems(second, input).length <= problems.length ? second : first;
  } catch (err) {
    console.error('[pitch] rewrite pass failed; keeping first draft', err instanceof Error ? err.message : err);
    return first;
  }
}
