-- A follow-up may only point at the same user's own outreach row.
drop policy "outreach: insert own (not demo)" on public.outreach;
create policy "outreach: insert own (not demo)" on public.outreach
  for insert to authenticated with check (
    user_id = auth.uid()
    and not public.is_demo()
    and stage = 'draft'
    and (parent_id is null or exists (
      select 1 from public.outreach p where p.id = outreach.parent_id and p.user_id = auth.uid()
    ))
  );
