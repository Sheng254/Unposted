import type { OutreachStage, SignalKind, SignalSource } from './database.types';

export const SIGNAL_KIND_LABEL: Record<SignalKind, string> = {
  funding: 'Funding',
  launch: 'Launch',
  hiring: 'Hiring',
  growth: 'Growth',
  leadership: 'New leader',
  engineering: 'Engineering activity',
  expansion: 'Expansion',
};

export const SOURCE_LABEL: Record<SignalSource, string> = {
  hackernews: 'Hacker News',
  github: 'GitHub',
  news: 'News',
  sec: 'SEC filing',
  ats: 'Job board',
  hn_hiring: 'HN Who is hiring',
  rss: 'News sites',
};

export const STAGE_LABEL: Record<OutreachStage, string> = {
  draft: 'Draft',
  in_drafts: 'In Drafts',
  sent: 'Sent',
  replied: 'Replied',
  closed: 'Closed',
};

export const STAGE_TONE: Record<OutreachStage, 'neutral' | 'accent' | 'success' | 'warning' | 'outline'> = {
  draft: 'neutral',
  in_drafts: 'accent',
  sent: 'accent',
  replied: 'success',
  closed: 'outline',
};

export const KIND_FILTERS: { value: SignalKind | null; label: string }[] = [
  { value: null, label: 'All' },
  { value: 'funding', label: 'Funding' },
  { value: 'launch', label: 'Launch' },
  { value: 'hiring', label: 'Hiring' },
  { value: 'engineering', label: 'Engineering' },
  { value: 'growth', label: 'Growth' },
];
