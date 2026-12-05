/** Row types mirroring db/migrations/0001_schema.sql. Keep in sync when the schema changes. */

export type Json = string | number | boolean | null | { [key: string]: Json | undefined } | Json[];

export type SignalSource = 'hackernews' | 'github' | 'news' | 'sec' | 'ats' | 'hn_hiring' | 'rss';
export type SignalKind = 'funding' | 'launch' | 'hiring' | 'growth' | 'leadership' | 'engineering' | 'expansion';
export type OutreachStage = 'draft' | 'in_drafts' | 'sent' | 'replied' | 'closed';
export type MailProvider = 'gmail' | 'microsoft' | 'imap';
export type AtsProvider = 'greenhouse' | 'lever' | 'ashby';
export type SizeBand = '' | '1-10' | '11-50' | '51-200' | '201-1000' | '1000+';
export type CompanyStage = '' | 'pre-seed' | 'seed' | 'series-a' | 'series-b' | 'series-c+' | 'public' | 'private' | 'nonprofit';
export type FeedbackKind = 'relevant' | 'not_relevant' | 'wrong_company' | 'not_hiring' | 'got_reply' | 'got_interview';

export interface ExperienceItem {
  title: string;
  company: string;
  start: string;
  end: string;
  highlights: string[];
}

export interface MatchReason {
  kind: 'industry' | 'role' | 'skills' | 'location' | 'timing' | 'signal' | 'hiring' | 'stage' | 'confidence';
  label: string;
  weight: number;
}


export type ProfileRow = {
  id: string;
  email: string | null;
  full_name: string;
  headline: string;
  location: string;
  years_experience: number;
  summary: string;
  skills: string[];
  experience: ExperienceItem[];
  links: { github?: string; linkedin?: string; website?: string };
  resume_text: string;
  target_roles: string[];
  target_industries: string[];
  target_locations: string[];
  remote_ok: boolean;
  excluded_companies: string[];
  daily_send_limit: number;
  role_families: string[];
  excluded_industries: string[];
  willing_to_relocate: boolean;
  /** ISO 3166-1 alpha-2 country codes the user is allowed to work in. */
  work_authorization: string[];
  company_stages: string[];
  company_sizes: string[];
  home_country: string;
  onboarded_at: string | null;
  created_at: string;
  updated_at: string;
}

export type CompanyRow = {
  id: string;
  slug: string;
  name: string;
  domain: string | null;
  website: string | null;
  description: string;
  industry: string;
  location: string;
  tags: string[];
  last_signal_at: string | null;
  hq_city: string;
  /** ISO 3166-1 alpha-2, '' when unknown. */
  hq_country: string;
  location_source: '' | 'ats' | 'sec' | 'article' | 'website' | 'llm';
  size_band: SizeBand;
  stage: CompanyStage;
  ats_provider: '' | AtsProvider | 'none';
  ats_token: string;
  ats_checked_at: string | null;
  careers_url: string;
  created_at: string;
  updated_at: string;
}

export type SignalRow = {
  id: string;
  company_id: string;
  source: SignalSource;
  kind: SignalKind;
  title: string;
  url: string;
  summary: string;
  amount_usd: number | null;
  strength: number;
  published_at: string;
  metadata: Record<string, Json>;
  event_id: string | null;
  confidence: number;
  extraction: 'rules' | 'llm' | 'structured';
  country: string;
  outlet: string;
  created_at: string;
}

export type IngestRunRow = {
  id: string;
  source: string;
  triggered_by: string | null;
  status: 'running' | 'ok' | 'error';
  found: number;
  inserted: number;
  error: string | null;
  started_at: string;
  finished_at: string | null;
}

export type MatchRow = {
  user_id: string;
  company_id: string;
  score: number;
  reasons: MatchReason[];
  fit_summary: string | null;
  fit_summary_at: string | null;
  dismissed: boolean;
  computed_at: string;
}

export type OutreachRow = {
  id: string;
  user_id: string;
  company_id: string;
  signal_id: string | null;
  stage: OutreachStage;
  recipient_name: string;
  recipient_email: string;
  recipient_role: string;
  subject: string;
  body: string;
  draft_id: string | null;
  message_id: string | null;
  thread_id: string | null;
  mail_provider: MailProvider | null;
  parent_id: string | null;
  sequence: number;
  replied_at: string | null;
  sent_at: string | null;
  follow_up_at: string | null;
  notes: string;
  created_at: string;
  updated_at: string;
}

export type MailAccountRow = {
  user_id: string;
  provider: MailProvider;
  email: string;
  access_token_enc: string | null;
  imap_host: string | null;
  imap_port: number | null;
  smtp_host: string | null;
  smtp_port: number | null;
  username: string | null;
  secret_enc: string | null;
  drafts_mailbox: string | null;
  refresh_token_enc: string | null;
  token_expires_at: string | null;
  scopes: string;
  connected_at: string;
}

export type LlmCallRow = {
  id: string;
  user_id: string | null;
  purpose: string;
  provider: string;
  model: string;
  input_tokens: number;
  output_tokens: number;
  latency_ms: number;
  ok: boolean;
  error: string | null;
  created_at: string;
}

export type EventRow = {
  id: string;
  company_id: string;
  kind: SignalKind;
  title: string;
  amount_usd: number | null;
  round: string;
  location: string;
  sources_count: number;
  confidence: number;
  first_seen_at: string;
  last_seen_at: string;
  created_at: string;
};

export type JobRow = {
  id: string;
  company_id: string;
  provider: AtsProvider;
  external_id: string;
  title: string;
  department: string;
  location: string;
  remote: boolean;
  url: string;
  first_seen_at: string;
  last_seen_at: string;
  closed_at: string | null;
};

export type JobSnapshotRow = {
  company_id: string;
  captured_on: string;
  open_roles: number;
  new_roles: number;
};

export type CompanyPersonRow = {
  id: string;
  company_id: string;
  name: string;
  title: string;
  signal_id: string | null;
  created_at: string;
};

export type QualityReportRow = {
  id: string;
  kind: 'coverage' | 'backtest' | 'golden';
  report: Record<string, Json>;
  created_at: string;
};

export type FeedbackRow = {
  id: string;
  user_id: string;
  company_id: string;
  signal_id: string | null;
  kind: FeedbackKind;
  note: string;
  created_at: string;
};
