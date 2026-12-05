/** Pure helpers shared by the mail providers (no I/O; safe to unit test). */

/** Pulls the bare, lower-cased address out of a header such as `"Jane" <Jane@Example.com>`. */
export function extractAddress(header: string | null | undefined): string {
  if (!header) return '';
  const angled = header.match(/<([^<>\s]+@[^<>\s]+)>/);
  const bare = angled ? angled[1] : header.match(/[^\s<>"',;:]+@[^\s<>"',;:]+/)?.[0] ?? '';
  return bare.trim().toLowerCase();
}

/** "Re: <subject>" without stacking prefixes. */
export function replySubject(subject: string): string {
  const clean = subject.replace(/[\r\n]+/g, ' ').trim();
  return /^re:/i.test(clean) ? clean : `Re: ${clean}`;
}

/** Splits a list into chunks of at most `size`. */
export function chunk<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

/** Unique, lower-cased, non-empty addresses. */
export function normaliseRecipients(recipients: string[]): string[] {
  return [...new Set(recipients.map((r) => r.trim().toLowerCase()).filter((r) => r.includes('@')))];
}
