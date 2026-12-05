import 'server-only';
import { z } from 'zod';

/**
 * Server environment, validated lazily per feature so the app fails closed:
 * a missing secret throws where it is needed instead of silently using a default.
 */

const hex64 = z.string().regex(/^[0-9a-fA-F]{64}$/, 'must be 64 hex characters (32 bytes)');

export class ConfigError extends Error {
  /** Safe to show to end users: names the feature, not the environment variables. */
  readonly userMessage: string;
  constructor(feature: string, detail: string, userMessage?: string) {
    super(`${feature} is not configured: ${detail}`);
    this.name = 'ConfigError';
    this.userMessage = userMessage ?? `${feature} isn’t set up on this server yet.`;
  }
}

function parse<T extends z.ZodTypeAny>(feature: string, schema: T): z.infer<T> {
  const result = schema.safeParse(process.env);
  if (!result.success) {
    const detail = result.error.issues.map((i) => `${i.path.join('.')} ${i.message}`).join('; ');
    throw new ConfigError(feature, detail);
  }
  return result.data;
}

export const env = {
  encryptionKey: () => parse('Token encryption', z.object({ ENCRYPTION_KEY: hex64 })).ENCRYPTION_KEY,
  cronSecret: () =>
    parse('Cron', z.object({ CRON_SECRET: z.string().min(24, 'must be at least 24 characters') })).CRON_SECRET,
  appUrl: () => process.env.NEXT_PUBLIC_APP_URL?.replace(/\/$/, '') || 'http://localhost:3000',
  groqKey: () => process.env.GROQ_API_KEY || null,
  geminiKey: () => process.env.GEMINI_API_KEY || null,
  githubToken: () => process.env.GITHUB_PAT || null,
  secUserAgent: () => process.env.SEC_USER_AGENT || null,
  google: () => {
    const id = process.env.GOOGLE_CLIENT_ID;
    const secret = process.env.GOOGLE_CLIENT_SECRET;
    if (!id || !secret || id.includes('your-')) return null;
    return {
      clientId: id,
      clientSecret: secret,
      redirectUri: process.env.GOOGLE_REDIRECT_URI || `${env.appUrl()}/api/gmail/callback`,
      /** Opt-in: also request gmail.readonly so replies can be detected. Off by default. */
      readReplies: process.env.GOOGLE_GMAIL_READ_REPLIES === 'true',
    };
  },
  microsoft: () => {
    const id = process.env.MICROSOFT_CLIENT_ID;
    const secret = process.env.MICROSOFT_CLIENT_SECRET;
    if (!id || !secret || id.includes('your-')) return null;
    return {
      clientId: id,
      clientSecret: secret,
      redirectUri: process.env.MICROSOFT_REDIRECT_URI || `${env.appUrl()}/api/mail/microsoft/callback`,
    };
  },
  /**
   * IMAP/SMTP servers on loopback or private networks (e.g. Proton Mail Bridge) are refused in
   * production unless explicitly allowed, so user-supplied hosts can't reach internal services.
   */
  allowPrivateMailHosts: () =>
    process.env.MAIL_ALLOW_PRIVATE_HOSTS === 'true' || process.env.NODE_ENV !== 'production',
};

