-- Signals v2: comprehensive sources, events, job boards, people, preferences,
-- feedback, follow-ups and multiple mail providers.

-- ---------------------------------------------------------------------------
-- Companies: location, size, job-board link
-- ---------------------------------------------------------------------------
alter table public.companies
  add column hq_city          text not null default '',
  add column hq_country       text not null default '',      -- ISO 3166-1 alpha-2 when known, e.g. 'SG', 'US'
  add column location_source  text not null default '' check (location_source in ('', 'ats', 'sec', 'article', 'website', 'llm')),
  add column size_band        text not null default '' check (size_band in ('', '1-10', '11-50', '51-200', '201-1000', '1000+')),
  add column stage            text not null default '' check (stage in ('', 'pre-seed', 'seed', 'series-a', 'series-b', 'series-c+', 'public', 'private', 'nonprofit')),
  add column ats_provider     text not null default '' check (ats_provider in ('', 'greenhouse', 'lever', 'ashby', 'none')),
  add column ats_token        text not null default '',
  add column ats_checked_at   timestamptz,
  add column careers_url      text not null default '';
create index companies_country_idx on public.companies (hq_country);
create index companies_ats_idx on public.companies (ats_provider) where ats_provider not in ('', 'none');

-- ---------------------------------------------------------------------------
-- Events: one real-world event (e.g. a funding round) reported by many outlets
-- ---------------------------------------------------------------------------
create table public.events (
  id             uuid primary key default gen_random_uuid(),
  company_id     uuid not null references public.companies(id) on delete cascade,
  kind           text not null check (kind in ('funding', 'launch', 'hiring', 'growth', 'leadership', 'engineering', 'expansion')),
  title          text not null,
  amount_usd     bigint,
  round          text not null default '',
  location       text not null default '',          -- e.g. the city of a new office for 'expansion'
  sources_count  smallint not null default 1,
  confidence     real not null default 0.5 check (confidence between 0 and 1),
  first_seen_at  timestamptz not null,
  last_seen_at   timestamptz not null,
  created_at     timestamptz not null default now()
);
create index events_company_idx on public.events (company_id, first_seen_at desc);
create index events_seen_idx on public.events (first_seen_at desc);

alter table public.signals drop constraint signals_kind_check;
alter table public.signals add constraint signals_kind_check
  check (kind in ('funding', 'launch', 'hiring', 'growth', 'leadership', 'engineering', 'expansion'));
alter table public.signals drop constraint signals_source_check;
alter table public.signals add constraint signals_source_check
  check (source in ('hackernews', 'github', 'news', 'sec', 'ats', 'hn_hiring', 'rss'));
alter table public.signals
  add column event_id    uuid references public.events(id) on delete set null,
  add column confidence  real not null default 0.5 check (confidence between 0 and 1),
  add column extraction  text not null default 'rules' check (extraction in ('rules', 'llm', 'structured')),
  add column country     text not null default '',
  add column outlet      text not null default '';
create index signals_event_idx on public.signals (event_id);

-- ---------------------------------------------------------------------------
-- Job boards: open roles and periodic snapshots (velocity + outcome backtest)
-- ---------------------------------------------------------------------------
create table public.jobs (
  id            uuid primary key default gen_random_uuid(),
  company_id    uuid not null references public.companies(id) on delete cascade,
  provider      text not null check (provider in ('greenhouse', 'lever', 'ashby')),
  external_id   text not null,
  title         text not null,
  department    text not null default '',
  location      text not null default '',
  remote        boolean not null default false,
  url           text not null,
  first_seen_at timestamptz not null default now(),
  last_seen_at  timestamptz not null default now(),
  closed_at     timestamptz,
  unique (provider, external_id)
);
create index jobs_company_open_idx on public.jobs (company_id) where closed_at is null;

create table public.job_snapshots (
  company_id   uuid not null references public.companies(id) on delete cascade,
  captured_on  date not null,
  open_roles   integer not null,
  new_roles    integer not null default 0,
  primary key (company_id, captured_on)
);

-- People named in signals (founder quoted, new CTO). Public information only; never emails.
create table public.company_people (
  id          uuid primary key default gen_random_uuid(),
  company_id  uuid not null references public.companies(id) on delete cascade,
  name        text not null,
  title       text not null default '',
  signal_id   uuid references public.signals(id) on delete set null,
  created_at  timestamptz not null default now(),
  unique (company_id, name)
);

alter table public.events enable row level security;
alter table public.jobs enable row level security;
alter table public.job_snapshots enable row level security;
alter table public.company_people enable row level security;
create policy "events: read" on public.events for select to authenticated using (true);
create policy "jobs: read" on public.jobs for select to authenticated using (true);
create policy "job_snapshots: read" on public.job_snapshots for select to authenticated using (true);
create policy "company_people: read" on public.company_people for select to authenticated using (true);
revoke all on public.events, public.jobs, public.job_snapshots, public.company_people from anon, authenticated;
grant select on public.events, public.jobs, public.job_snapshots, public.company_people to authenticated;

-- ---------------------------------------------------------------------------
-- Signal quality reports (computed after ingest; readable by signed-in users)
-- ---------------------------------------------------------------------------
create table public.quality_reports (
  id          uuid primary key default gen_random_uuid(),
  kind        text not null check (kind in ('coverage', 'backtest', 'golden')),
  report      jsonb not null,
  created_at  timestamptz not null default now()
);
create index quality_reports_kind_idx on public.quality_reports (kind, created_at desc);
alter table public.quality_reports enable row level security;
create policy "quality_reports: read" on public.quality_reports for select to authenticated using (true);
revoke all on public.quality_reports from anon, authenticated;
grant select on public.quality_reports to authenticated;

-- ---------------------------------------------------------------------------
-- Profiles: richer preferences
-- ---------------------------------------------------------------------------
alter table public.profiles
  add column role_families        text[] not null default '{}',
  add column excluded_industries  text[] not null default '{}',
  add column willing_to_relocate  boolean not null default false,
  add column work_authorization   text[] not null default '{}',   -- ISO country codes the user can work in
  add column company_stages       text[] not null default '{}',
  add column company_sizes        text[] not null default '{}',
  add column home_country         text not null default '';
grant update (role_families, excluded_industries, willing_to_relocate, work_authorization,
              company_stages, company_sizes, home_country)
  on public.profiles to authenticated;

-- ---------------------------------------------------------------------------
-- Feedback on companies / signals / outreach outcomes
-- ---------------------------------------------------------------------------
create table public.feedback (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null default auth.uid() references auth.users(id) on delete cascade,
  company_id  uuid not null references public.companies(id) on delete cascade,
  signal_id   uuid references public.signals(id) on delete set null,
  kind        text not null check (kind in ('relevant', 'not_relevant', 'wrong_company', 'not_hiring', 'got_reply', 'got_interview')),
  note        text not null default '',
  created_at  timestamptz not null default now(),
  unique (user_id, company_id, kind)
);
alter table public.feedback enable row level security;
create policy "feedback: read own" on public.feedback for select to authenticated using (user_id = auth.uid());
create policy "feedback: insert own (not demo)" on public.feedback
  for insert to authenticated with check (user_id = auth.uid() and not public.is_demo());
create policy "feedback: delete own (not demo)" on public.feedback
  for delete to authenticated using (user_id = auth.uid() and not public.is_demo());
revoke all on public.feedback from anon, authenticated;
grant select, insert, delete on public.feedback to authenticated;

-- ---------------------------------------------------------------------------
-- Mail providers: Gmail, Microsoft, IMAP/SMTP. Provider-neutral outreach columns.
-- ---------------------------------------------------------------------------
alter table public.mail_accounts drop constraint mail_accounts_provider_check;
alter table public.mail_accounts add constraint mail_accounts_provider_check
  check (provider in ('gmail', 'microsoft', 'imap'));
alter table public.mail_accounts
  alter column access_token_enc drop not null,
  add column imap_host   text,
  add column imap_port   integer,
  add column smtp_host   text,
  add column smtp_port   integer,
  add column username    text,
  add column secret_enc  text,       -- app password for IMAP/SMTP, AES-256-GCM
  add column drafts_mailbox text;    -- resolved IMAP Drafts folder name

alter table public.outreach rename column gmail_draft_id to draft_id;
alter table public.outreach rename column gmail_message_id to message_id;
alter table public.outreach rename column gmail_thread_id to thread_id;
alter table public.outreach add column mail_provider text check (mail_provider in ('gmail', 'microsoft', 'imap'));
alter table public.outreach add column parent_id uuid references public.outreach(id) on delete cascade;
alter table public.outreach add column sequence smallint not null default 0;   -- 0 = first note, 1.. = follow-ups
alter table public.outreach add column replied_at timestamptz;

alter table public.outreach drop constraint outreach_stage_check;
update public.outreach set stage = 'in_drafts' where stage = 'in_gmail';
alter table public.outreach add constraint outreach_stage_check
  check (stage in ('draft', 'in_drafts', 'sent', 'replied', 'closed'));

create or replace function public.guard_outreach_stage() returns trigger
language plpgsql as $$
begin
  if auth.role() = 'authenticated'
     and new.stage in ('in_drafts', 'sent')
     and new.stage is distinct from old.stage then
    raise exception 'stage % can only be set by a confirmed mail action', new.stage;
  end if;
  return new;
end $$;

drop policy "outreach: insert own (not demo)" on public.outreach;
create policy "outreach: insert own (not demo)" on public.outreach
  for insert to authenticated with check (user_id = auth.uid() and not public.is_demo() and stage = 'draft');
