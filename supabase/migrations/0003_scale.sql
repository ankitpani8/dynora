-- Built for a million accounts. Safe to run twice. The app works before and after it.
-- 1. Same access rules, new shape: "the rows on my list" (found by index) instead of a lookup per row of the table.
--    Rules moved to one place: the *_ids functions below. supabase/tests/policy_equivalence.sh proves nobody sees more or less.
-- 2. my_data(): everything the app shows in one request instead of twelve, and without the API's 1,000-row cut-off.
-- 3. Live updates: one small row per family instead of every change of ten tables checked against every open app.
-- 4. Invite and claim codes long enough that nobody can guess their way into a stranger's finances.
-- 5. A daily limit per person on the paid Claude review.
begin;

-- ───────────────────────── indexes: every column used to look up or cascade ─────────────────────────
create index if not exists holdings_created_by_idx on public.holdings (created_by);
create index if not exists holdings_price_series_idx on public.holdings (price_series_id) where price_series_id is not null;
create index if not exists holdings_paid_by_idx on public.holdings (paid_by) where paid_by is not null;
create index if not exists price_series_owner_idx on public.price_series (owner_id);
create index if not exists families_created_by_idx on public.families (created_by);
create index if not exists family_invites_family_idx on public.family_invites (family_id);
create index if not exists family_invites_created_by_idx on public.family_invites (created_by);
create index if not exists person_claims_person_idx on public.person_claims (person_id);
create index if not exists person_claims_created_by_idx on public.person_claims (created_by);
create index if not exists signals_newest_idx on public.signals (as_of desc, id desc);

-- ───────────────────────── who sees what: one list per kind of thing ─────────────────────────
create or replace function public.visible_person_ids() returns setof uuid
language sql stable security definer set search_path = public as $$
  select id from people where user_id = auth.uid() or manager_id = auth.uid()
  union
  select person_id from family_members where family_id in (select public.my_families())
$$;

create or replace function public.visible_user_ids() returns setof uuid
language sql stable security definer set search_path = public as $$
  select auth.uid() where auth.uid() is not null
  union
  select p.user_id from family_members fm join people p on p.id = fm.person_id
  where fm.family_id in (select public.my_families()) and p.user_id is not null
$$;

create or replace function public.admin_family_ids() returns setof uuid
language sql stable security definer set search_path = public as $$
  select family_id from family_members
  where role = 'admin' and person_id = (select id from people where user_id = auth.uid())
$$;

create or replace function public.visible_holding_ids() returns setof uuid
language sql stable security definer set search_path = public as $$
  -- mine or someone's I manage, private ones included
  select o.holding_id from holding_owners o where o.person_id in (select public.my_people())
  union
  -- created by me and not owned by anyone yet
  select h.id from holdings h where h.created_by = auth.uid()
    and not exists (select 1 from holding_owners o where o.holding_id = h.id)
  union
  -- my family's, unless private
  select o.holding_id from holding_owners o join holdings h on h.id = o.holding_id
  where o.person_id in (select public.visible_person_ids()) and not h.private
$$;

create or replace function public.visible_series_ids() returns setof uuid
language sql stable security definer set search_path = public as $$
  select id from price_series where owner_id in (select public.visible_user_ids())
  union
  select price_series_id from holdings
  where id in (select public.visible_holding_ids()) and price_series_id is not null
$$;

create or replace function public.visible_goal_ids() returns setof uuid
language sql stable security definer set search_path = public as $$
  select id from goals where person_id in (select public.visible_person_ids())
$$;

-- "= any (array(select …))" runs the list once and lets Postgres use the index. "in (select …)" does not.
-- "for all" policies also apply to reads, so writes get their own policies.
drop policy if exists "profiles: read self and family" on public.profiles;
create policy "profiles: read self and family" on public.profiles for select using (id = any (array(select public.visible_user_ids())));
drop policy if exists "people: read" on public.people;
create policy "people: read" on public.people for select using (id = any (array(select public.visible_person_ids())));
drop policy if exists "families: read" on public.families;
create policy "families: read" on public.families for select
  using (id = any (array(select public.my_families())) or created_by = (select auth.uid()));
drop policy if exists "members: read" on public.family_members;
create policy "members: read" on public.family_members for select using (family_id = any (array(select public.my_families())));

drop policy if exists "invites: admins" on public.family_invites;
create policy "invites: admins" on public.family_invites for all
  using (family_id = any (array(select public.admin_family_ids()))) with check (family_id = any (array(select public.admin_family_ids())));
drop policy if exists "claims: managers" on public.person_claims;
create policy "claims: managers" on public.person_claims for all
  using (created_by = (select auth.uid())) with check (created_by = (select auth.uid()) and public.can_manage_person(person_id));

drop policy if exists "series: read" on public.price_series;
create policy "series: read" on public.price_series for select using (id = any (array(select public.visible_series_ids())));
drop policy if exists "points: read" on public.price_points;
create policy "points: read" on public.price_points for select using (series_id = any (array(select public.visible_series_ids())));
drop policy if exists "holdings: read" on public.holdings;
create policy "holdings: read" on public.holdings for select using (id = any (array(select public.visible_holding_ids())));
drop policy if exists "owners: read" on public.holding_owners;
create policy "owners: read" on public.holding_owners for select using (holding_id = any (array(select public.visible_holding_ids())));
drop policy if exists "snapshots: read" on public.holding_snapshots;
create policy "snapshots: read" on public.holding_snapshots for select using (holding_id = any (array(select public.visible_holding_ids())));
drop policy if exists "goals: read" on public.goals;
create policy "goals: read" on public.goals for select using (person_id = any (array(select public.visible_person_ids())));
drop policy if exists "links: read" on public.goal_links;
create policy "links: read" on public.goal_links for select using (goal_id = any (array(select public.visible_goal_ids())));

-- Writes: the same conditions as in 0001, one policy per kind of write.
do $$
declare
  w record;
  own_series constant text := 'exists (select 1 from public.price_series s where s.id = series_id and public.is_family_mate(s.owner_id))';
  own_goal constant text := 'exists (select 1 from public.goals g where g.id = goal_id and public.can_manage_person(g.person_id))';
begin
  for w in select * from (values
    ('price_points', 'points', own_series, own_series),
    ('holding_owners', 'owners', 'public.can_edit_holding(holding_id)', 'public.can_edit_holding(holding_id) and public.can_view_person(person_id)'),
    ('holding_snapshots', 'snapshots', 'public.can_edit_holding(holding_id)', 'public.can_edit_holding(holding_id)'),
    ('goals', 'goals', 'public.can_manage_person(person_id)', 'public.can_manage_person(person_id)'),
    ('goal_links', 'links', own_goal, own_goal || ' and public.can_view_holding(holding_id)')
  ) as x(tbl, label, may, must) loop
    execute format('drop policy if exists %I on public.%I', w.label || ': write', w.tbl);
    execute format('drop policy if exists %I on public.%I', w.label || ': add', w.tbl);
    execute format('drop policy if exists %I on public.%I', w.label || ': change', w.tbl);
    execute format('drop policy if exists %I on public.%I', w.label || ': remove', w.tbl);
    execute format('create policy %I on public.%I for insert with check (%s)', w.label || ': add', w.tbl, w.must);
    execute format('create policy %I on public.%I for update using (%s) with check (%s)', w.label || ': change', w.tbl, w.may, w.must);
    execute format('create policy %I on public.%I for delete using (%s)', w.label || ': remove', w.tbl, w.may);
  end loop;
end $$;

-- ───────────────────────── live updates ─────────────────────────
-- An open app that shares a family watches its family's row and reloads when it moves.
create table if not exists public.family_changes (
  family_id uuid primary key references public.families on delete cascade,
  changed_at timestamptz not null default now()
);
alter table public.family_changes enable row level security;
drop policy if exists "changes: read" on public.family_changes;
create policy "changes: read" on public.family_changes for select using (family_id = any (array(select public.my_families())));
revoke insert, update, delete on public.family_changes from anon, authenticated;

create or replace function public.touch_families() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  r jsonb := to_jsonb(case when tg_op = 'DELETE' then old else new end);
  who uuid[];
  fams uuid[];
begin
  case tg_table_name
    when 'families' then fams := array[(r->>'id')::uuid];
    when 'family_members' then fams := array[(r->>'family_id')::uuid];
    when 'people' then who := array[(r->>'id')::uuid];
    when 'goals', 'holding_owners' then who := array[(r->>'person_id')::uuid];
    when 'goal_links' then who := array(select person_id from goals where id = (r->>'goal_id')::uuid);
    when 'holdings' then who := array(select person_id from holding_owners where holding_id = (r->>'id')::uuid);
    when 'holding_snapshots' then who := array(select person_id from holding_owners where holding_id = (r->>'holding_id')::uuid);
    when 'price_series' then who := array(select id from people where user_id = (r->>'owner_id')::uuid);
    when 'price_points' then who := array(select p.id from price_series s join people p on p.user_id = s.owner_id where s.id = (r->>'series_id')::uuid);
  end case;
  if fams is null then fams := array(select distinct family_id from family_members where person_id = any (who)); end if;
  insert into family_changes (family_id, changed_at)
    select id, clock_timestamp() from families where id = any (fams) order by id
    on conflict (family_id) do update set changed_at = excluded.changed_at;
  return null;
end $$;
revoke execute on function public.touch_families() from public, anon, authenticated;

do $$
declare t text;
begin
  foreach t in array array['people','families','family_members','holdings','holding_owners','holding_snapshots','price_series','price_points','goals','goal_links'] loop
    execute format('drop trigger if exists touch_families on public.%I', t);
    execute format('create trigger touch_families after insert or update or delete on public.%I for each row execute function public.touch_families()', t);
    if exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = t) then
      execute format('alter publication supabase_realtime drop table public.%I', t);
    end if;
  end loop;
  if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'family_changes') then
    alter publication supabase_realtime add table public.family_changes;
  end if;
end $$;

-- ───────────────────────── one request for the whole app ─────────────────────────
-- Runs with the caller's rights: the policies above decide what comes back.
create or replace function public.my_data() returns jsonb
language sql stable security invoker set search_path = public as $$
  select jsonb_build_object(
    'profile', (select jsonb_build_object('id', id, 'display_name', display_name, 'settings', settings) from profiles where id = (select auth.uid())),
    'people', (select coalesce(jsonb_agg(to_jsonb(p) order by p.sort, p.created_at, p.id), '[]') from people p),
    'families', (select coalesce(jsonb_agg(jsonb_build_object('id', id, 'name', name, 'created_by', created_by) order by created_at, id), '[]') from families),
    'members', (select coalesce(jsonb_agg(jsonb_build_object('family_id', family_id, 'person_id', person_id, 'role', role) order by added_at, person_id), '[]') from family_members),
    'holdings', (select coalesce(jsonb_agg(to_jsonb(h) order by h.created_at, h.id), '[]') from holdings h),
    'owners', (select coalesce(jsonb_agg(jsonb_build_object('holding_id', holding_id, 'person_id', person_id, 'share', share) order by holding_id, person_id), '[]') from holding_owners),
    'snapshots', (select coalesce(jsonb_agg(jsonb_build_object('holding_id', holding_id, 'd', d, 'value', value, 'units', units) order by d, holding_id), '[]') from holding_snapshots),
    'series', (select coalesce(jsonb_agg(jsonb_build_object('id', id, 'owner_id', owner_id, 'label', label, 'unit', unit, 'price', price, 'note', note) order by created_at, id), '[]') from price_series),
    'points', (select coalesce(jsonb_agg(jsonb_build_object('series_id', series_id, 'd', d, 'price', price) order by d, series_id), '[]') from price_points),
    'goals', (select coalesce(jsonb_agg(jsonb_build_object('id', id, 'person_id', person_id, 'name', name, 'target', target, 'target_month', target_month, 'notes', notes) order by target_month, id), '[]') from goals),
    'links', (select coalesce(jsonb_agg(jsonb_build_object('goal_id', goal_id, 'holding_id', holding_id) order by goal_id, holding_id), '[]') from goal_links),
    'signal', (select to_jsonb(s) from (select * from signals order by as_of desc, id desc limit 1) s)
  )
$$;

-- ───────────────────────── codes nobody can guess ─────────────────────────
-- 8 characters were 4 billion possibilities, shared by every open invite of every family. 16 are a billion times more
-- than that. Codes already sent keep working until they expire.
alter table public.family_invites alter column code set default upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 16));
alter table public.person_claims alter column code set default upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 16));

create or replace function public.clean_code(code text) returns text
language sql immutable as $$ select regexp_replace(upper(coalesce(code, '')), '[^A-Z0-9]', '', 'g') $$;

create or replace function public.join_family(invite_code text) returns uuid
language plpgsql security definer set search_path = public as $$
declare fid uuid; me uuid;
begin
  select family_id into fid from family_invites where code = public.clean_code(invite_code) and expires_at > now();
  if fid is null then raise exception 'That invite code is wrong or has expired.'; end if;
  select id into me from people where user_id = auth.uid();
  if me is null then raise exception 'Your profile is missing. Sign out and back in.'; end if;
  insert into family_members (family_id, person_id, role) values (fid, me, 'member') on conflict do nothing;
  return fid;
end $$;

-- ───────────────────────── Claude review: a daily limit per person ─────────────────────────
create table if not exists public.ai_usage (
  user_id uuid not null references auth.users on delete cascade,
  day date not null default current_date,
  n int not null default 0,
  primary key (user_id, day)
);
alter table public.ai_usage enable row level security;  -- no policy: only take_ai_credit() touches it
revoke all on public.ai_usage from anon, authenticated;

create or replace function public.take_ai_credit() returns boolean
language plpgsql security definer set search_path = public as $$
declare daily constant int := 10;
begin
  if auth.uid() is null then return false; end if;
  insert into ai_usage as a (user_id, day, n) values (auth.uid(), current_date, 1)
    on conflict (user_id, day) do update set n = a.n + 1 where a.n < daily;
  return found;
end $$;

revoke execute on function public.my_data(), public.take_ai_credit(), public.visible_person_ids(), public.visible_user_ids(),
  public.admin_family_ids(), public.visible_holding_ids(), public.visible_series_ids(), public.visible_goal_ids() from public;
grant execute on function public.my_data(), public.take_ai_credit() to authenticated;
-- The policies call these as the reader. They only ever list what the caller may see (nothing without a login).
grant execute on function public.visible_person_ids(), public.visible_user_ids(), public.admin_family_ids(),
  public.visible_holding_ids(), public.visible_series_ids(), public.visible_goal_ids() to anon, authenticated;

commit;
