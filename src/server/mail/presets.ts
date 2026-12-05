/**
 * IMAP/SMTP settings for common providers. Pure data (no secrets), shared by the
 * settings form (prefill) and the server (validation, "auto-saves sent mail").
 *
 * Ports: 993 / 465 are implicit TLS; 143 / 587 / 1143 / 1025 use STARTTLS, which is required.
 */

export type ImapPresetId =
  | 'gmail'
  | 'outlook'
  | 'office365'
  | 'icloud'
  | 'yahoo'
  | 'fastmail'
  | 'zoho'
  | 'aol'
  | 'gmx'
  | 'proton-bridge'
  | 'other';

export interface ImapPreset {
  id: ImapPresetId;
  label: string;
  /** Short name for "Save to <name> Drafts". */
  shortName: string;
  imapHost: string;
  imapPort: number;
  smtpHost: string;
  smtpPort: number;
  /** The provider's SMTP server files sent mail in Sent by itself, so we must not append a copy. */
  smtpSavesSent: boolean;
  /** How to get an app password, in one or two sentences. */
  help: string;
  /** Official page where the app password is created, only where we are sure of the address. */
  helpUrl?: string;
  /** Loopback server (Proton Mail Bridge). Self-signed TLS is accepted for these only. */
  local?: boolean;
}

export const IMAP_PRESETS: readonly ImapPreset[] = [
  {
    id: 'gmail',
    label: 'Gmail (app password)',
    shortName: 'Gmail',
    imapHost: 'imap.gmail.com',
    imapPort: 993,
    smtpHost: 'smtp.gmail.com',
    smtpPort: 465,
    smtpSavesSent: true,
    help: 'Turn on 2-Step Verification, then create an app password for Mail. Connecting with Google above is usually easier.',
    helpUrl: 'https://myaccount.google.com/apppasswords',
  },
  {
    id: 'outlook',
    label: 'Outlook.com / Hotmail',
    shortName: 'Outlook',
    imapHost: 'outlook.office365.com',
    imapPort: 993,
    smtpHost: 'smtp-mail.outlook.com',
    smtpPort: 587,
    smtpSavesSent: true,
    help: 'Most Microsoft accounts no longer accept app passwords for IMAP. Use “Microsoft (Outlook / Microsoft 365)” above instead.',
  },
  {
    id: 'office365',
    label: 'Microsoft 365 (work or school)',
    shortName: 'Outlook',
    imapHost: 'outlook.office365.com',
    imapPort: 993,
    smtpHost: 'smtp.office365.com',
    smtpPort: 587,
    smtpSavesSent: true,
    help: 'Microsoft 365 usually blocks password sign-in for IMAP. Use “Microsoft (Outlook / Microsoft 365)” above unless your admin has enabled it.',
  },
  {
    id: 'icloud',
    label: 'iCloud Mail',
    shortName: 'iCloud',
    imapHost: 'imap.mail.me.com',
    imapPort: 993,
    smtpHost: 'smtp.mail.me.com',
    smtpPort: 587,
    smtpSavesSent: false,
    help: 'Sign in to your Apple Account, open Sign-In and Security, and create an app-specific password.',
    helpUrl: 'https://account.apple.com',
  },
  {
    id: 'yahoo',
    label: 'Yahoo Mail',
    shortName: 'Yahoo',
    imapHost: 'imap.mail.yahoo.com',
    imapPort: 993,
    smtpHost: 'smtp.mail.yahoo.com',
    smtpPort: 465,
    smtpSavesSent: false,
    help: 'Open Account Security and generate an app password.',
    helpUrl: 'https://login.yahoo.com/account/security',
  },
  {
    id: 'fastmail',
    label: 'Fastmail',
    shortName: 'Fastmail',
    imapHost: 'imap.fastmail.com',
    imapPort: 993,
    smtpHost: 'smtp.fastmail.com',
    smtpPort: 465,
    smtpSavesSent: false,
    help: 'In Fastmail, open Settings, then Privacy & Security, and create an app password with IMAP and SMTP access.',
  },
  {
    id: 'zoho',
    label: 'Zoho Mail',
    shortName: 'Zoho',
    imapHost: 'imap.zoho.com',
    imapPort: 993,
    smtpHost: 'smtp.zoho.com',
    smtpPort: 465,
    smtpSavesSent: false,
    help: 'Turn on IMAP access in Zoho Mail settings, then create an app-specific password in your Zoho account security settings. Accounts in the EU or India use imap.zoho.eu / imap.zoho.in.',
  },
  {
    id: 'aol',
    label: 'AOL Mail',
    shortName: 'AOL',
    imapHost: 'imap.aol.com',
    imapPort: 993,
    smtpHost: 'smtp.aol.com',
    smtpPort: 465,
    smtpSavesSent: false,
    help: 'Open Account Security and generate an app password.',
    helpUrl: 'https://login.aol.com/account/security',
  },
  {
    id: 'gmx',
    label: 'GMX',
    shortName: 'GMX',
    imapHost: 'imap.gmx.com',
    imapPort: 993,
    smtpHost: 'mail.gmx.com',
    smtpPort: 587,
    smtpSavesSent: false,
    help: 'Turn on IMAP access in your GMX mail settings first. Addresses ending in gmx.net use imap.gmx.net and mail.gmx.net.',
  },
  {
    id: 'proton-bridge',
    label: 'Proton Mail (Bridge)',
    shortName: 'Proton',
    imapHost: '127.0.0.1',
    imapPort: 1143,
    smtpHost: '127.0.0.1',
    smtpPort: 1025,
    smtpSavesSent: true,
    local: true,
    help: 'Proton Mail Bridge must run on the same machine as this server. Use the username and password Bridge shows for your account, not your Proton password.',
  },
  {
    id: 'other',
    label: 'Other provider',
    shortName: '',
    imapHost: '',
    imapPort: 993,
    smtpHost: '',
    smtpPort: 465,
    smtpSavesSent: false,
    help: 'Your provider’s help pages list the IMAP and SMTP server names. If you use two-step sign-in, create an app password.',
  },
];

export const IMAP_PRESET_IDS = IMAP_PRESETS.map((p) => p.id) as [ImapPresetId, ...ImapPresetId[]];

export function getPreset(id: string): ImapPreset {
  return IMAP_PRESETS.find((p) => p.id === id) ?? IMAP_PRESETS[IMAP_PRESETS.length - 1];
}

/** Best match for a stored IMAP host, so the UI can say "Save to iCloud Drafts". */
export function presetForHost(imapHost: string | null | undefined): ImapPreset | null {
  const host = (imapHost ?? '').toLowerCase();
  if (!host) return null;
  return IMAP_PRESETS.find((p) => p.id !== 'other' && p.imapHost === host) ?? null;
}

export const IMAP_PORTS = [993, 143, 1143] as const;
export const SMTP_PORTS = [465, 587, 25, 2525, 1025] as const;

/** Implicit TLS on these ports; STARTTLS (required) otherwise. */
export function isImplicitTls(port: number): boolean {
  return port === 993 || port === 465;
}
