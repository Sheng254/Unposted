import { findCliches } from './cliches';
import { findSpamTriggers } from './spam';

export { CLICHE_PHRASES, findCliches } from './cliches';
export { findSpamTriggers } from './spam';
export { inventedAffiliation, withoutSentences, workedAt } from './affiliation';

export type CheckLevel = 'ok' | 'warn' | 'block';

export interface CheckItem {
  id: string;
  level: CheckLevel;
  label: string;
  detail?: string;
}

export interface PreSendInput {
  subject: string;
  body: string;
  recipientEmail: string;
}

export interface PreSendResult {
  items: CheckItem[];
  canSend: boolean;
}

export const SUBJECT_MIN = 3;
export const SUBJECT_MAX = 80;
export const BODY_MIN_WORDS = 40;
export const BODY_MAX_WORDS = 180;
export const MAX_LINKS = 2;

const EMAIL_RE = /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*\.[A-Za-z]{2,}$/;

/** Practical address check: one @, no spaces/CR/LF/angle brackets, a dotted domain with a TLD. */
export function isValidEmail(value: string): boolean {
  return value.length <= 254 && EMAIL_RE.test(value);
}

export function countWords(text: string): number {
  const t = text.trim();
  return t ? t.split(/\s+/).length : 0;
}

const PLACEHOLDER_RES: RegExp[] = [
  /\{\{[^}]*\}\}/g,
  /\[(?:your|insert|recipient|company|first|last|full|name|role|title|hiring|contact|link|date|city|x{2,}|tbd)\b[^\]\n]{0,40}\]/gi,
  /<(?:your|insert|recipient|first|name)\b[^>\n]{0,40}>/gi,
  /\bX{3,}\b/g,
  /\bTBD\b/g,
];

export function findPlaceholders(text: string): string[] {
  const found = new Set<string>();
  for (const re of PLACEHOLDER_RES) {
    for (const m of text.matchAll(re)) found.add(m[0]);
  }
  return [...found];
}

export function countLinks(text: string): number {
  return (text.match(/\bhttps?:\/\/[^\s<>()]+|\bwww\.[^\s<>()]+/gi) ?? []).length;
}

function checkRecipient(email: string): CheckItem {
  const e = email.trim();
  if (!e) return { id: 'recipient', level: 'block', label: 'Add a recipient email address' };
  if (!isValidEmail(e)) return { id: 'recipient', level: 'block', label: 'Recipient email looks invalid', detail: e };
  return { id: 'recipient', level: 'ok', label: 'Recipient email looks valid' };
}

function checkSubject(subject: string): CheckItem {
  const n = subject.trim().length;
  if (n < SUBJECT_MIN) return { id: 'subject', level: 'warn', label: 'Subject is too short', detail: `Aim for ${SUBJECT_MIN}–${SUBJECT_MAX} characters.` };
  if (n > SUBJECT_MAX) return { id: 'subject', level: 'warn', label: 'Subject is long', detail: `${n} characters; keep it under ${SUBJECT_MAX} so it isn't cut off.` };
  return { id: 'subject', level: 'ok', label: 'Subject length is good' };
}

function checkLength(body: string): CheckItem {
  const words = countWords(body);
  if (words === 0) return { id: 'length', level: 'block', label: 'Write a message first' };
  if (words < BODY_MIN_WORDS) return { id: 'length', level: 'warn', label: 'Message is very short', detail: `${words} words; ${BODY_MIN_WORDS}–${BODY_MAX_WORDS} works best.` };
  if (words > BODY_MAX_WORDS) return { id: 'length', level: 'warn', label: 'Message is long', detail: `${words} words; trim to under ${BODY_MAX_WORDS} so it gets read.` };
  return { id: 'length', level: 'ok', label: `Length is good (${words} words)` };
}

function checkCliches(subject: string, body: string): CheckItem {
  const found = findCliches(`${subject}\n${body}`);
  if (found.length === 0) return { id: 'cliches', level: 'ok', label: 'No stock phrases' };
  return { id: 'cliches', level: 'warn', label: 'Stock phrases found', detail: found.join(', ') };
}

function checkSpam(subject: string, body: string): CheckItem {
  const found = findSpamTriggers(subject, body);
  if (found.length === 0) return { id: 'spam', level: 'ok', label: 'No spam triggers' };
  return { id: 'spam', level: 'warn', label: 'Possible spam triggers', detail: found.join(', ') };
}

function checkPlaceholders(subject: string, body: string): CheckItem {
  const found = findPlaceholders(`${subject}\n${body}`);
  if (found.length === 0) return { id: 'placeholders', level: 'ok', label: 'No unfilled placeholders' };
  return { id: 'placeholders', level: 'block', label: 'Fill in the placeholders', detail: found.join(', ') };
}

function checkLinks(body: string): CheckItem {
  const n = countLinks(body);
  if (n > MAX_LINKS) return { id: 'links', level: 'warn', label: 'Too many links', detail: `${n} links; keep it to ${MAX_LINKS} or fewer.` };
  return { id: 'links', level: 'ok', label: n === 0 ? 'No links' : `${n} link${n === 1 ? '' : 's'}` };
}

/** Runs every pre-send check. `canSend` is false when any item blocks. */
export function runPreSendChecks({ subject, body, recipientEmail }: PreSendInput): PreSendResult {
  const items: CheckItem[] = [
    checkRecipient(recipientEmail),
    checkSubject(subject),
    checkLength(body),
    checkPlaceholders(subject, body),
    checkCliches(subject, body),
    checkSpam(subject, body),
    checkLinks(body),
  ];
  return { items, canSend: items.every((i) => i.level !== 'block') };
}
