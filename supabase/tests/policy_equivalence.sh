#!/usr/bin/env bash
# 0003_scale.sql rewrote every read policy for speed. This proves it changed nobody's rights: on random, messy data, each user
# sees, may update and may delete exactly the same rows before and after it. Needs an empty Postgres (PG* variables).
set -euo pipefail
cd "$(dirname "$0")/.."
DB="${1:-policy_equivalence}"
psql -q -d postgres -c "drop database if exists $DB" -c "create database $DB" 2>/dev/null
run() { PGOPTIONS='--client-min-messages=error' psql -q -v ON_ERROR_STOP=1 -d "$DB" "$@"; }
run -f tests/shim.sql -f migrations/0001_init.sql -f migrations/0002_signal_contract.sql
run <<'SQL'
select setseed(0.42) \g /dev/null
insert into auth.users (id, email) select gen_random_uuid(), 'u' || n || '@x.in' from generate_series(1, 60) n;
create table pick as select row_number() over (order by email) as n, id from auth.users;
create function ru() returns uuid language sql volatile as $$ select id from pick order by n offset floor(random() * 60)::int limit 1 $$;
set session_replication_role = replica;
insert into people (manager_id, name) select ru(), 'Managed ' || g from generate_series(1, 50) g;
create table pp as select row_number() over (order by name, id) as n, id from people;
create function rp() returns uuid language sql volatile as $$ select id from pp order by n offset floor(random() * 110)::int limit 1 $$;
insert into families (name, created_by) select 'F' || g, ru() from generate_series(1, 25) g;
insert into family_members (family_id, person_id, role)
  select f.id, rp(), case when random() < 0.4 then 'admin' else 'member' end from families f, generate_series(1, 4) on conflict do nothing;
insert into price_series (owner_id, label, unit) select ru(), 'S' || g, 'unit' from generate_series(1, 60) g;
create function rs() returns uuid language sql volatile as $$ select id from price_series order by label offset floor(random() * 60)::int limit 1 $$;
insert into price_points select s.id, date '2026-01-01' + k, k from price_series s, generate_series(1, 2) k;
insert into holdings (created_by, name, cls, private, price_series_id)
  select ru(), 'H' || g, 'fd', random() < 0.3, case when random() < 0.4 then rs() end
  from generate_series(1, 400) g;
insert into holding_owners (holding_id, person_id)  -- none, one or several owners
  select h.id, rp() from holdings h, generate_series(1, 3) k where random() < 0.45 on conflict do nothing;
insert into holding_snapshots (holding_id, d, value) select h.id, date '2026-01-01' + k, k from holdings h, generate_series(1, 2) k;
insert into goals (person_id, name, target, target_month) select rp(), 'G' || g, 1, '2030-01-01' from generate_series(1, 120) g;
insert into goal_links select g.id, h.id from goals g join lateral (select id from holdings order by md5(id::text || g.id::text) limit 2) h on true;
insert into family_invites (family_id, created_by) select id, created_by from families;
insert into person_claims (person_id, created_by) select id, manager_id from people where manager_id is not null;
set session_replication_role = origin;
create table seen (phase text, u uuid, tbl text, act text, keys text);

create function look(p text) returns void language plpgsql as $$
declare u uuid; t text; a text; k text; c text; q text;
begin
  for u in select id from pick order by n loop
    perform set_config('request.jwt.claim.sub', u::text, true);
    foreach t in array array['profiles','people','families','family_members','family_invites','person_claims','price_series','price_points',
                             'holdings','holding_owners','holding_snapshots','goals','goal_links'] loop
      c := case t when 'people' then 'notes' when 'families' then 'name' when 'family_members' then 'role' when 'profiles' then 'display_name'
        when 'family_invites' then 'expires_at' when 'person_claims' then 'expires_at' when 'price_series' then 'note' when 'price_points' then 'price'
        when 'holdings' then 'notes' when 'holding_owners' then 'share' when 'holding_snapshots' then 'value' when 'goals' then 'notes' else 'goal_id' end;
      foreach a in array array['read','update','delete'] loop
        q := case a when 'read' then format('select md5(string_agg(x::text, '','' order by x::text)) || count(*) from %I x', t)
          when 'update' then format('with x as (update %I set %I = %I returning *) select md5(string_agg(x::text, '','' order by x::text)) || count(*) from x', t, c, c)
          else format('with x as (delete from %I returning *) select md5(string_agg(x::text, '','' order by x::text)) || count(*) from x', t) end;
        begin  -- an inner block, so the writes are undone
          set local role authenticated;
          execute q into k;
          raise exception using errcode = 'P0099', message = coalesce(k, 'none');
        exception when sqlstate 'P0099' then k := sqlerrm; when others then k := 'refused ' || sqlstate;
        end;
        reset role;
        insert into seen values (p, u, t, a, k);
      end loop;
    end loop;
  end loop;
end $$;
select look('before') \g /dev/null
SQL
run -f migrations/0003_scale.sql
run -c "select look('after')" >/dev/null
psql -d "$DB" -c "select tbl, act, count(*) as users, count(*) filter (where b.keys = a.keys) as same, count(*) filter (where b.keys !~ '^(none|refused)') as saw_something
  from seen b join seen a using (u, tbl, act) where b.phase = 'before' and a.phase = 'after' group by 1, 2 order by 1, 2"
bad=$(psql -At -d "$DB" -c "select count(*) from seen b join seen a using (u, tbl, act) where b.phase = 'before' and a.phase = 'after' and b.keys is distinct from a.keys")
[ "$bad" = 0 ] && echo "ok: the same rights for everyone" || { echo "FAILED: $bad differences"; exit 1; }
