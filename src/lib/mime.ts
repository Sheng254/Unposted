/**
 * Minimal, safe RFC 2822 / MIME builder for one plain-text email with an HTML alternative.
 * - Every header value has CR/LF removed, so user input can never start a new header.
 * - Non-ASCII subjects and display names use RFC 2047 encoded-words (UTF-8, base64).
 * - The HTML part is the HTML-escaped text with line breaks turned into <br>.
 */

export interface MimeInput {
  from: string;
  to: string;
  toName?: string;
  subject: string;
  text: string;
  /** Optional RFC 5322 headers, used by IMAP/SMTP mailboxes (we own the Message-ID there). */
  messageId?: string;
  inReplyTo?: string;
  references?: string[];
  date?: Date;
  /** Override for deterministic tests. */
  boundary?: string;
}

const MESSAGE_ID_RE = /^<[A-Za-z0-9!#$%&'*+/=?^_`{|}~.-]+@[A-Za-z0-9.-]+>$/;

/** Validates an RFC 5322 msg-id such as `<abc@example.com>`; returns null when unsafe. */
export function cleanMessageId(value: string | null | undefined): string | null {
  if (!value) return null;
  const clean = sanitizeHeaderValue(value);
  return MESSAGE_ID_RE.test(clean) && clean.length <= 250 ? clean : null;
}

/** A new globally unique Message-ID on the sender's domain. */
export function newMessageId(fromAddress: string): string {
  const domain = sanitizeHeaderValue(fromAddress).split('@')[1]?.replace(/[^A-Za-z0-9.-]/g, '') || 'unposted.local';
  const bytes = new Uint8Array(16);
  globalThis.crypto.getRandomValues(bytes);
  return `<${Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')}.unposted@${domain}>`;
}

/** Removes CR, LF and other control characters (keeps tab-free single-line text). */
export function sanitizeHeaderValue(value: string): string {
  return value.replace(/[\r\n\u0000-\u001f\u007f]+/g, ' ').replace(/\s{2,}/g, ' ').trim();
}

const ADDRESS_RE = /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/;

function assertAddress(address: string, field: string): string {
  const clean = sanitizeHeaderValue(address);
  if (!ADDRESS_RE.test(clean)) throw new Error(`invalid ${field} address`);
  return clean;
}

function isPrintableAscii(s: string): boolean {
  return /^[\x20-\x7e]*$/.test(s);
}

/** Encodes as one or more RFC 2047 B encoded-words, never splitting a UTF-8 character. */
export function encodeWords(value: string): string {
  const words: string[] = [];
  let chunk = '';
  for (const ch of value) {
    if (Buffer.byteLength(chunk + ch, 'utf8') > 45) {
      words.push(chunk);
      chunk = '';
    }
    chunk += ch;
  }
  if (chunk) words.push(chunk);
  return words.map((w) => `=?UTF-8?B?${Buffer.from(w, 'utf8').toString('base64')}?=`).join('\r\n ');
}

export function encodeSubject(subject: string): string {
  const clean = sanitizeHeaderValue(subject);
  return isPrintableAscii(clean) ? clean : encodeWords(clean);
}

export function formatAddress(address: string, name?: string): string {
  const clean = sanitizeHeaderValue(name ?? '');
  if (!clean) return address;
  if (isPrintableAscii(clean)) return `"${clean.replace(/["\\]/g, '\\$&')}" <${address}>`;
  return `${encodeWords(clean)} <${address}>`;
}

export function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function textToHtml(text: string): string {
  const body = escapeHtml(text.replace(/\r\n?/g, '\n')).replace(/\n/g, '<br>\n');
  return `<!doctype html><html><body><div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.5">${body}</div></body></html>`;
}

function base64Lines(content: string): string {
  return (Buffer.from(content, 'utf8').toString('base64').match(/.{1,76}/g) ?? []).join('\r\n');
}

function randomBoundary(): string {
  const bytes = new Uint8Array(12);
  globalThis.crypto.getRandomValues(bytes);
  return `unposted_${Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')}`;
}

export function buildMimeMessage({ from, to, toName, subject, text, boundary, messageId, inReplyTo, references, date }: MimeInput): string {
  const fromAddr = assertAddress(from, 'sender');
  const toAddr = assertAddress(to, 'recipient');
  const b = boundary ?? randomBoundary();
  if (!/^[A-Za-z0-9_'()+,./:=?-]{1,70}$/.test(b)) throw new Error('invalid MIME boundary');
  const plain = text.replace(/\r\n?/g, '\n');
  const ownId = messageId === undefined ? null : cleanMessageId(messageId);
  if (messageId !== undefined && !ownId) throw new Error('invalid Message-ID');
  const replyTo = cleanMessageId(inReplyTo);
  const refs = (references ?? []).map(cleanMessageId).filter((r): r is string => r !== null);

  return [
    `From: ${fromAddr}`,
    `To: ${formatAddress(toAddr, toName)}`,
    `Subject: ${encodeSubject(subject)}`,
    ...(date ? [`Date: ${date.toUTCString().replace('GMT', '+0000')}`] : []),
    ...(ownId ? [`Message-ID: ${ownId}`] : []),
    ...(replyTo ? [`In-Reply-To: ${replyTo}`] : []),
    ...(refs.length ? [`References: ${refs.join(' ')}`] : []),
    'MIME-Version: 1.0',
    `Content-Type: multipart/alternative; boundary="${b}"`,
    '',
    `--${b}`,
    'Content-Type: text/plain; charset="UTF-8"',
    'Content-Transfer-Encoding: base64',
    '',
    base64Lines(plain),
    `--${b}`,
    'Content-Type: text/html; charset="UTF-8"',
    'Content-Transfer-Encoding: base64',
    '',
    base64Lines(textToHtml(plain)),
    `--${b}--`,
    '',
  ].join('\r\n');
}

/** Base64url without padding, as the Gmail API expects for `raw`. */
export function toBase64Url(value: string): string {
  return Buffer.from(value, 'utf8').toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
