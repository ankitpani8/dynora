-- Deleting an account. Safe to run twice. Decided 2026-12-25:
--   * the people someone manages (a parent without a login) pass to another admin of a family that person is in,
--     with all their money and goals, and are deleted only when there is nobody to take them;
--   * a family left without an admin gets one: its longest-standing member with a login. A family with no login left ends;
--   * money owned together stays with the other owners; money owned by nobody any more is deleted.
-- The rules run as a trigger, so deleting a user in the Supabase dashboard follows them too.
begin;

-- These two columns said "not null" and "set null when the user goes" at once, and a family died with its creator.
alter table public.holdings alter column created_by drop not null;
alter table public.families alter column created_by drop not null;
alter table public.families drop constraint if exists families_created_by_fkey;
alter table public.families add constraint families_created_by_fkey foreign key (created_by) references auth.users on delete set null;

-- Who takes over a managed person when `leaver` goes: an admin first, else the longest-standing member; null = nobody.
create or replace function public.next_manager(pid uuid, leaver uuid) returns uuid
language sql stable security definer set search_path = public as $$
  select p.user_id
  from family_members theirs
  join family_members fm on fm.family_id = theirs.family_id
  join people p on p.id = fm.person_id
  where theirs.person_id = pid and p.user_id is not null and p.user_id <> leaver
  order by (fm.role = 'admin') desc, fm.added_at, fm.person_id
  limit 1
$$;

create or replace function public.handle_deleted_user() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  gone uuid[];
  money uuid[];
  fams uuid[];
  r record;
begin
  fams := array(select fm.family_id from family_members fm join people p on p.id = fm.person_id
                where p.user_id = old.id or p.manager_id = old.id
                union select id from families where created_by = old.id);

  -- 1. No family without an admin who can log in.
  for r in
    select fm.family_id from family_members fm join people p on p.id = fm.person_id
    where p.user_id = old.id and not exists (
      select 1 from family_members a join people ap on ap.id = a.person_id
      where a.family_id = fm.family_id and a.role = 'admin' and ap.user_id is not null and ap.user_id <> old.id)
  loop
    update family_members set role = 'admin' where family_id = r.family_id and person_id = (
      select fm.person_id from family_members fm join people p on p.id = fm.person_id
      where fm.family_id = r.family_id and p.user_id is not null and p.user_id <> old.id
      order by fm.added_at, fm.person_id limit 1);
  end loop;

  -- 2. Managed people pass on where somebody can take them.
  update people set manager_id = public.next_manager(id, old.id)
    where manager_id = old.id and user_id is null and public.next_manager(id, old.id) is not null;
  gone := array(select id from people where user_id = old.id or (manager_id = old.id and user_id is null));

  -- 3. The leaver and whoever could not be passed on. Shared money stays with its other owners.
  money := array(select distinct holding_id from holding_owners where person_id = any (gone)
                 union select h.id from holdings h where h.created_by = old.id
                   and not exists (select 1 from holding_owners o where o.holding_id = h.id));
  delete from people where id = any (gone);
  delete from holdings h where h.id = any (money) and not exists (select 1 from holding_owners o where o.holding_id = h.id);

  -- 4. Prices the leaver kept (gold, a currency) that somebody's money still needs go to that somebody.
  update price_series s set owner_id = heir.uid from (
    select distinct on (h.price_series_id) h.price_series_id as sid, coalesce(p.user_id, p.manager_id) as uid
    from holdings h join holding_owners o on o.holding_id = h.id join people p on p.id = o.person_id
    where h.price_series_id in (select id from price_series where owner_id = old.id)
      and coalesce(p.user_id, p.manager_id) <> old.id
    order by h.price_series_id, o.person_id) heir
  where s.id = heir.sid;

  -- 5. Families nobody can open any more.
  delete from families f where f.id = any (fams) and not exists (
    select 1 from family_members fm join people p on p.id = fm.person_id where fm.family_id = f.id and p.user_id is not null);
  return old;
end $$;
revoke execute on function public.handle_deleted_user() from public, anon, authenticated;
revoke execute on function public.next_manager(uuid, uuid) from public, anon, authenticated;

drop trigger if exists on_auth_user_deleted on auth.users;
create trigger on_auth_user_deleted before delete on auth.users for each row execute function public.handle_deleted_user();

-- What the app shows before anyone confirms. The same next_manager() decides both.
create or replace function public.account_deletion_preview() returns jsonb
language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(jsonb_build_object('name', m.name, 'passes_to',
    (select p.name from people p where p.user_id = public.next_manager(m.id, auth.uid()))) order by m.sort, m.name), '[]')
  from people m where m.manager_id = auth.uid() and m.user_id is null
$$;

create or replace function public.delete_my_account() returns void
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null then raise exception 'Sign in first.'; end if;
  delete from auth.users where id = auth.uid();
end $$;
revoke execute on function public.account_deletion_preview(), public.delete_my_account() from public, anon;
grant execute on function public.account_deletion_preview(), public.delete_my_account() to authenticated;

commit;
