-- How many other people are already writing to a company. Used to cap outreach per company across
-- users, so ten candidates don't all email the same company in the same month.
--
-- A person counts when they have a first note (not a follow-up) for the company that was:
--   - sent in the last 30 days, or
--   - saved to a mailbox and still open (not closed), touched in the last 30 days, or
--   - started as a draft in the last 7 days (a fresh draft holds a spot; an abandoned one lets it go).
--
-- Returns a number only. It runs as the function owner so it can see past RLS, but it never returns
-- who those people are or what they wrote.
create or replace function public.company_outreach_others(p_company_id uuid) returns integer
language sql stable security definer
set search_path = public, pg_temp
as $$
  select count(distinct o.user_id)::integer
    from public.outreach o
   where o.company_id = p_company_id
     and o.parent_id is null
     and o.user_id is distinct from auth.uid()
     and (
       (o.sent_at is not null and o.sent_at > now() - interval '30 days')
       or (o.sent_at is null and o.draft_id is not null and o.stage <> 'closed'
           and o.updated_at > now() - interval '30 days')
       or (o.stage = 'draft' and o.created_at > now() - interval '7 days')
     );
$$;

revoke all on function public.company_outreach_others(uuid) from public;
grant execute on function public.company_outreach_others(uuid) to authenticated;

create index if not exists outreach_company_idx on public.outreach (company_id, created_at desc) where parent_id is null;
