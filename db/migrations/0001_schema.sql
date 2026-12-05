-- Unposted schema. Plain Postgres (runs on embedded PGlite or any Postgres 15+). RLS on every table.
-- Shared data (companies, signals, ingest_runs) is readable by signed-in users and
-- written only by the service role. Per-user data is owner-scoped; the demo user is read-only.

-- ---------------------------------------------------------------------------
-- Roles and auth. The app connects as a superuser ("service role") and runs every
-- user-scoped query inside a transaction with `SET LOCAL ROLE authenticated` and
-- `app.user_id` set, so the policies below are enforced by Postgres itself.
-- ---------------------------------------------------------------------------
do $$ begin create role authenticated nologin; exception when duplicate_object then null; end $$;
do $$ begin create role anon nologin; exception when duplicate_object then null; end $$;

create schema if not exists auth;

create table auth.users (
  id            uuid primary key default gen_random_uuid(),
  email         text not null unique check (email = lower(email)),
  password_hash text not null,
  created_at    timestamptz not null default now()
);

create table auth.sessions (
  token_hash  text primary key,
  user_id     uuid not null references auth.users(id) on delete cascade,
  expires_at  timestamptz not null,
  created_at  timestamptz not null default now()
);
create index sessions_user_idx on auth.sessions (user_id);

create table auth.login_attempts (
  id          bigint generated always as identity primary key,
  email       text not null,
  ok          boolean not null,
  created_at  timestamptz not null default now()
);
create index login_attempts_email_idx on auth.login_attempts (email, created_at desc);

create or replace function auth.uid() returns uuid
language sql stable as $$
  select nullif(current_setting('app.user_id', true), '')::uuid;
$$;

create or replace function auth.role() returns text
language sql stable as $$
  select current_user::text;
$$;

revoke all on schema auth from public;
grant usage on schema auth to authenticated;
grant execute on function auth.uid(), auth.role() to authenticated;
grant usage on schema public to authenticated;

-- ---------------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------------
create or replace function public.set_updated_at() returns trigger
language plpgsql as $$
begin
  new.updated_at = now();
  return new;
end $$;

-- ---------------------------------------------------------------------------
-- Profiles (1:1 with auth.users)
-- ---------------------------------------------------------------------------
create table public.profiles (
  id                 uuid primary key references auth.users(id) on delete cascade,
  email              text,
  full_name          text not null default '',
  headline           text not null default '',
  location           text not null default '',
  years_experience   smallint not null default 0 check (years_experience between 0 and 60),
  summary            text not null default '',
  skills             text[] not null default '{}',
  experience         jsonb not null default '[]'::jsonb,
  links              jsonb not null default '{}'::jsonb,
  resume_text        text not null default '',
  target_roles       text[] not null default '{}',
  target_industries  text[] not null default '{}',
  target_locations   text[] not null default '{}',
  remote_ok          boolean not null default true,
  excluded_companies text[] not null default '{}',
  daily_send_limit   smallint not null default 10 check (daily_send_limit between 1 and 25),
  onboarded_at       timestamptz,
  is_demo            boolean not null default false,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now()
);

create trigger profiles_updated_at before update on public.profiles
  for each row execute function public.set_updated_at();

create or replace function public.is_demo() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((select p.is_demo from public.profiles p where p.id = auth.uid()), false);
$$;

create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into public.profiles (id, email) values (new.id, new.email)
  on conflict (id) do nothing;
  return new;
end $$;

create trigger on_auth_user_created after insert on auth.users
  for each row execute function public.handle_new_user();

alter table public.profiles enable row level security;

create policy "profiles: read own" on public.profiles
  for select to authenticated using (id = auth.uid());
create policy "profiles: update own (not demo)" on public.profiles
  for update to authenticated using (id = auth.uid() and not public.is_demo())
  with check (id = auth.uid());

revoke all on public.profiles from anon, authenticated;
grant select on public.profiles to authenticated;
grant update (
  full_name, headline, location, years_experience, summary, skills, experience, links,
  resume_text, target_roles, target_industries, target_locations, remote_ok,
  excluded_companies, daily_send_limit, onboarded_at
) on public.profiles to authenticated;

-- ---------------------------------------------------------------------------
-- Companies & signals (shared, written by the ingestion job only)
-- ---------------------------------------------------------------------------
create table public.companies (
  id             uuid primary key default gen_random_uuid(),
  slug           text not null unique,
  name           text not null,
  domain         text,
  website        text,
  description    text not null default '',
  industry       text not null default '',
  location       text not null default '',
  tags           text[] not null default '{}',
  last_signal_at timestamptz,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now()
);
create trigger companies_updated_at before update on public.companies
  for each row execute function public.set_updated_at();
create index companies_last_signal_idx on public.companies (last_signal_at desc);

create table public.signals (
  id           uuid primary key default gen_random_uuid(),
  company_id   uuid not null references public.companies(id) on delete cascade,
  source       text not null check (source in ('hackernews', 'github', 'news', 'sec')),
  kind         text not null check (kind in ('funding', 'launch', 'hiring', 'growth', 'leadership', 'engineering')),
  title        text not null,
  url          text not null unique,
  summary      text not null default '',
  amount_usd   bigint,
  strength     smallint not null default 50 check (strength between 0 and 100),
  published_at timestamptz not null,
  metadata     jsonb not null default '{}'::jsonb,
  created_at   timestamptz not null default now()
);
create index signals_company_idx on public.signals (company_id, published_at desc);
create index signals_published_idx on public.signals (published_at desc);

create table public.ingest_runs (
  id           uuid primary key default gen_random_uuid(),
  source       text not null,
  triggered_by uuid references auth.users(id) on delete set null,
  status       text not null default 'running' check (status in ('running', 'ok', 'error')),
  found        integer not null default 0,
  inserted     integer not null default 0,
  error        text,
  started_at   timestamptz not null default now(),
  finished_at  timestamptz
);
create index ingest_runs_started_idx on public.ingest_runs (started_at desc);

alter table public.companies enable row level security;
alter table public.signals enable row level security;
alter table public.ingest_runs enable row level security;

create policy "companies: read" on public.companies for select to authenticated using (true);
create policy "signals: read" on public.signals for select to authenticated using (true);
create policy "ingest_runs: read" on public.ingest_runs for select to authenticated using (true);

revoke all on public.companies, public.signals, public.ingest_runs from anon, authenticated;
grant select on public.companies, public.signals, public.ingest_runs to authenticated;

-- ---------------------------------------------------------------------------
-- Matches (per user, computed server-side)
-- ---------------------------------------------------------------------------
create table public.matches (
  user_id        uuid not null references auth.users(id) on delete cascade,
  company_id     uuid not null references public.companies(id) on delete cascade,
  score          smallint not null check (score between 0 and 100),
  reasons        jsonb not null default '[]'::jsonb,
  fit_summary    text,
  fit_summary_at timestamptz,
  dismissed      boolean not null default false,
  computed_at    timestamptz not null default now(),
  primary key (user_id, company_id)
);
create index matches_user_score_idx on public.matches (user_id, score desc);

alter table public.matches enable row level security;
create policy "matches: read own" on public.matches
  for select to authenticated using (user_id = auth.uid());
create policy "matches: dismiss own (not demo)" on public.matches
  for update to authenticated using (user_id = auth.uid() and not public.is_demo())
  with check (user_id = auth.uid());

revoke all on public.matches from anon, authenticated;
grant select on public.matches to authenticated;
grant update (dismissed) on public.matches to authenticated;

-- ---------------------------------------------------------------------------
-- Outreach (per user)
-- ---------------------------------------------------------------------------
create table public.outreach (
  id               uuid primary key default gen_random_uuid(),
  user_id          uuid not null default auth.uid() references auth.users(id) on delete cascade,
  company_id       uuid not null references public.companies(id) on delete cascade,
  signal_id        uuid references public.signals(id) on delete set null,
  stage            text not null default 'draft' check (stage in ('draft', 'in_gmail', 'sent', 'replied', 'closed')),
  recipient_name   text not null default '',
  recipient_email  text not null default '',
  recipient_role   text not null default '',
  subject          text not null default '',
  body             text not null default '',
  gmail_draft_id   text,
  gmail_message_id text,
  gmail_thread_id  text,
  sent_at          timestamptz,
  follow_up_at     timestamptz,
  notes            text not null default '',
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now()
);
create trigger outreach_updated_at before update on public.outreach
  for each row execute function public.set_updated_at();
create index outreach_user_stage_idx on public.outreach (user_id, stage, updated_at desc);
create index outreach_user_recipient_idx on public.outreach (user_id, lower(recipient_email), sent_at desc);

-- Users may move outreach between draft / replied / closed themselves.
-- Only the server (service role, after a real Gmail call) can mark in_gmail / sent.
create or replace function public.guard_outreach_stage() returns trigger
language plpgsql as $$
begin
  if auth.role() = 'authenticated'
     and new.stage in ('in_gmail', 'sent')
     and new.stage is distinct from old.stage then
    raise exception 'stage % can only be set by a confirmed Gmail action', new.stage;
  end if;
  return new;
end $$;
create trigger outreach_stage_guard before update on public.outreach
  for each row execute function public.guard_outreach_stage();

alter table public.outreach enable row level security;
create policy "outreach: read own" on public.outreach
  for select to authenticated using (user_id = auth.uid());
create policy "outreach: insert own (not demo)" on public.outreach
  for insert to authenticated with check (user_id = auth.uid() and not public.is_demo() and stage = 'draft');
create policy "outreach: update own (not demo)" on public.outreach
  for update to authenticated using (user_id = auth.uid() and not public.is_demo())
  with check (user_id = auth.uid());
create policy "outreach: delete own (not demo)" on public.outreach
  for delete to authenticated using (user_id = auth.uid() and not public.is_demo());

revoke all on public.outreach from anon, authenticated;
grant select, insert, delete on public.outreach to authenticated;
grant update (stage, recipient_name, recipient_email, recipient_role, subject, body, follow_up_at, notes)
  on public.outreach to authenticated;

-- ---------------------------------------------------------------------------
-- Mail accounts (OAuth tokens). No client access at all.
-- ---------------------------------------------------------------------------
create table public.mail_accounts (
  user_id           uuid primary key references auth.users(id) on delete cascade,
  provider          text not null default 'gmail' check (provider = 'gmail'),
  email             text not null,
  access_token_enc  text not null,
  refresh_token_enc text,
  token_expires_at  timestamptz,
  scopes            text not null default '',
  connected_at      timestamptz not null default now()
);
alter table public.mail_accounts enable row level security;
revoke all on public.mail_accounts from anon, authenticated;

-- ---------------------------------------------------------------------------
-- LLM call log (cost, latency, budget enforcement)
-- ---------------------------------------------------------------------------
create table public.llm_calls (
  id            uuid primary key default gen_random_uuid(),
  user_id       uuid references auth.users(id) on delete cascade,
  purpose       text not null,
  provider      text not null,
  model         text not null,
  input_tokens  integer not null default 0,
  output_tokens integer not null default 0,
  latency_ms    integer not null default 0,
  ok            boolean not null,
  error         text,
  created_at    timestamptz not null default now()
);
create index llm_calls_user_day_idx on public.llm_calls (user_id, created_at desc);
alter table public.llm_calls enable row level security;
create policy "llm_calls: read own" on public.llm_calls
  for select to authenticated using (user_id = auth.uid());
revoke all on public.llm_calls from anon, authenticated;
grant select on public.llm_calls to authenticated;
