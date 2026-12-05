import { describe, expect, it } from 'vitest';
import { buildMimeMessage, cleanMessageId, encodeSubject, escapeHtml, newMessageId, sanitizeHeaderValue, toBase64Url } from './mime';

function headerBlock(msg: string): string[] {
  return msg.split('\r\n\r\n')[0].split('\r\n');
}

function decodePart(msg: string, type: string): string {
  const idx = msg.indexOf(`Content-Type: ${type}`);
  const start = msg.indexOf('\r\n\r\n', idx) + 4;
  const end = msg.indexOf('\r\n--', start);
  return Buffer.from(msg.slice(start, end).replace(/\r\n/g, ''), 'base64').toString('utf8');
}

const base = { from: 'me@example.com', to: 'you@example.com', subject: 'Hello', text: 'Line one\nLine two' };

describe('buildMimeMessage', () => {
  it('builds a multipart/alternative message with plain text and html', () => {
    const msg = buildMimeMessage({ ...base, toName: 'Jane Doe', boundary: 'b1' });
    const headers = headerBlock(msg);
    expect(headers).toContain('From: me@example.com');
    expect(headers).toContain('To: "Jane Doe" <you@example.com>');
    expect(headers).toContain('Subject: Hello');
    expect(headers).toContain('Content-Type: multipart/alternative; boundary="b1"');
    expect(decodePart(msg, 'text/plain')).toBe('Line one\nLine two');
    expect(decodePart(msg, 'text/html')).toContain('Line one<br>\nLine two');
    expect(msg.endsWith('--b1--\r\n')).toBe(true);
  });

  it('does not allow header injection through the subject', () => {
    const msg = buildMimeMessage({ ...base, subject: 'Hi\r\nBcc: x@y.z' });
    const headers = headerBlock(msg);
    expect(headers.some((h) => /^bcc:/i.test(h))).toBe(false);
    expect(headers).toContain('Subject: Hi Bcc: x@y.z');
  });

  it('does not allow header injection through the display name', () => {
    const msg = buildMimeMessage({ ...base, toName: 'Eve\nCc: spy@evil.test', boundary: 'b' });
    const headers = headerBlock(msg);
    expect(headers.some((h) => /^cc:/i.test(h))).toBe(false);
    expect(headers).toContain('To: "Eve Cc: spy@evil.test" <you@example.com>');
  });

  it('escapes quotes in display names', () => {
    const msg = buildMimeMessage({ ...base, toName: 'A "B" \\ C' });
    expect(headerBlock(msg)).toContain('To: "A \\"B\\" \\\\ C" <you@example.com>');
  });

  it('rejects addresses containing CR/LF or junk', () => {
    expect(() => buildMimeMessage({ ...base, to: 'you@example.com\r\nBcc: x@y.z' })).toThrow();
    expect(() => buildMimeMessage({ ...base, from: 'not-an-address' })).toThrow();
  });

  it('escapes HTML in the html part', () => {
    const msg = buildMimeMessage({ ...base, text: '<script>alert("x")</script> & co' });
    const html = decodePart(msg, 'text/html');
    expect(html).not.toContain('<script>');
    expect(html).toContain('&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt; &amp; co');
  });

  it('encodes non-ASCII subjects and names with RFC 2047', () => {
    const msg = buildMimeMessage({ ...base, subject: 'Café ☕ — résumé', toName: 'José Núñez' });
    const subjectLine = headerBlock(msg).find((h) => h.startsWith('Subject:'))!;
    expect(subjectLine).toMatch(/^Subject: =\?UTF-8\?B\?[A-Za-z0-9+/=]+\?=$/);
    const b64 = subjectLine.match(/\?B\?(.+)\?=/)![1];
    expect(Buffer.from(b64, 'base64').toString('utf8')).toBe('Café ☕ — résumé');
    expect(headerBlock(msg).find((h) => h.startsWith('To:'))).toMatch(/^To: =\?UTF-8\?B\?.+\?= <you@example.com>$/);
  });

  it('folds long non-ASCII subjects without splitting characters', () => {
    const subject = 'é'.repeat(100);
    const encoded = encodeSubject(subject);
    const words = encoded.split('\r\n ');
    expect(words.length).toBeGreaterThan(1);
    const decoded = words.map((w) => Buffer.from(w.slice(10, -2), 'base64').toString('utf8')).join('');
    expect(decoded).toBe(subject);
    words.forEach((w) => expect(w.length).toBeLessThanOrEqual(75));
  });
});

describe('helpers', () => {
  it('sanitizeHeaderValue strips control characters', () => {
    expect(sanitizeHeaderValue('a\r\nb\tc\u0000d')).toBe('a b c d');
  });
  it('escapeHtml escapes all special characters', () => {
    expect(escapeHtml(`<a href="x">'&'</a>`)).toBe('&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;');
  });
  it('toBase64Url is URL-safe and unpadded', () => {
    const out = toBase64Url('??>>~~ü');
    expect(out).not.toMatch(/[+/=]/);
    expect(Buffer.from(out, 'base64url').toString('utf8')).toBe('??>>~~ü');
  });
});

describe('threading headers', () => {
  const reply = { from: 'me@example.com', to: 'jo@corp.example', subject: 'Re: Hi', text: 'Hello', boundary: 'b1' };

  it('adds Message-ID, Date, In-Reply-To and References when given', () => {
    const msg = buildMimeMessage({
      ...reply,
      messageId: '<own@example.com>',
      date: new Date('2026-12-04T10:00:00Z'),
      inReplyTo: '<parent@example.com>',
      references: ['<root@example.com>', '<parent@example.com>'],
    });
    expect(msg).toContain('Message-ID: <own@example.com>\r\n');
    expect(msg).toContain('Date: Fri, 04 Dec 2026 10:00:00 +0000\r\n');
    expect(msg).toContain('In-Reply-To: <parent@example.com>\r\n');
    expect(msg).toContain('References: <root@example.com> <parent@example.com>\r\n');
  });

  it('omits them by default (Gmail API assigns its own)', () => {
    const msg = buildMimeMessage(reply);
    expect(msg).not.toMatch(/^(Message-ID|Date|In-Reply-To|References):/m);
  });

  it('rejects an unsafe own Message-ID and drops unsafe references', () => {
    expect(() => buildMimeMessage({ ...reply, messageId: '<a@b.example>\r\nBcc: x@y.example' })).toThrow(/invalid Message-ID/);
    const msg = buildMimeMessage({ ...reply, inReplyTo: 'not-an-id', references: ['<ok@example.com>', '<bad id@example.com>'] });
    expect(msg).not.toContain('In-Reply-To');
    expect(msg).toContain('References: <ok@example.com>\r\n');
  });

  it('cleanMessageId and newMessageId produce safe ids', () => {
    expect(cleanMessageId(' <x@y.example> ')).toBe('<x@y.example>');
    expect(cleanMessageId('x@y.example')).toBeNull();
    expect(cleanMessageId(null)).toBeNull();
    expect(newMessageId('Me@Example.com')).toMatch(/^<[0-9a-f]{32}\.unposted@Example\.com>$/);
    expect(newMessageId('broken')).toMatch(/@unposted\.local>$/);
  });
});
