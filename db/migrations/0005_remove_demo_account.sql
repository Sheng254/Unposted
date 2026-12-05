-- The shared read-only demo account is gone: every account is a real user with real data.
delete from auth.users where id in (select id from public.profiles where is_demo);

drop policy "profiles: update own (not demo)" on public.profiles;
create policy "profiles: update own" on public.profiles
  for update to authenticated using (id = auth.uid()) with check (id = auth.uid());

drop policy "matches: dismiss own (not demo)" on public.matches;
create policy "matches: dismiss own" on public.matches
  for update to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());

drop policy "outreach: insert own (not demo)" on public.outreach;
create policy "outreach: insert own" on public.outreach
  for insert to authenticated
  with check (
    user_id = auth.uid()
    and stage = 'draft'
    and (parent_id is null or exists (
      select 1 from public.outreach p where p.id = outreach.parent_id and p.user_id = auth.uid()
    ))
  );

drop policy "outreach: update own (not demo)" on public.outreach;
create policy "outreach: update own" on public.outreach
  for update to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());

drop policy "outreach: delete own (not demo)" on public.outreach;
create policy "outreach: delete own" on public.outreach
  for delete to authenticated using (user_id = auth.uid());

drop policy "feedback: insert own (not demo)" on public.feedback;
create policy "feedback: insert own" on public.feedback
  for insert to authenticated with check (user_id = auth.uid());

drop policy "feedback: delete own (not demo)" on public.feedback;
create policy "feedback: delete own" on public.feedback
  for delete to authenticated using (user_id = auth.uid());

drop function public.is_demo();
alter table public.profiles drop column is_demo;
