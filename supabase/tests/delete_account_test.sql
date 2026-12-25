-- Account deletion (0004). Run on a database with shim.sql and all migrations. Any failed check raises an exception.
\set ON_ERROR_STOP on
create or replace function pg_temp.check(cond boolean, msg text) returns void language plpgsql as $$
begin if not coalesce(cond,false) then raise exception 'FAILED: %', msg; end if; raise notice 'ok: %', msg; end $$;
create function pg_temp.u(n int) returns uuid language sql immutable as $$ select ('00000000-0000-0000-0001-' || lpad(n::text, 12, '0'))::uuid $$;
create function pg_temp.me(n int) returns uuid language sql stable as $$ select id from people where user_id = pg_temp.u(n) $$;
insert into auth.users (id, email, raw_user_meta_data) select pg_temp.u(n), 'd' || n || '@x.in', jsonb_build_object('display_name', 'D' || n) from generate_series(1, 6) n;

-- Family One: D1 (admin, manages Mum and Aunt), D2 (joined first), D3 (admin). Family Two: only D1 and Aunt's sister Bua.
insert into families (id, name, created_by) values (pg_temp.u(101), 'One', pg_temp.u(1)), (pg_temp.u(102), 'Two', pg_temp.u(1)), (pg_temp.u(103), 'Three', pg_temp.u(1));
insert into people (id, manager_id, name) values (pg_temp.u(11), pg_temp.u(1), 'Mum'), (pg_temp.u(12), pg_temp.u(1), 'Bua'), (pg_temp.u(13), pg_temp.u(1), 'Alone');
insert into family_members (family_id, person_id, role, added_at) values
  (pg_temp.u(101), pg_temp.u(11), 'member', now()), (pg_temp.u(101), pg_temp.me(2), 'member', now() + '1 min'), (pg_temp.u(101), pg_temp.me(3), 'admin', now() + '2 min'),
  (pg_temp.u(102), pg_temp.u(12), 'member', now()),
  (pg_temp.u(103), pg_temp.me(4), 'member', now() + '1 min'), (pg_temp.u(103), pg_temp.me(5), 'member', now() + '2 min');
insert into price_series (id, owner_id, label, unit, price) values (pg_temp.u(21), pg_temp.u(1), 'Gold D', 'gram', 13000), (pg_temp.u(22), pg_temp.u(1), 'Unused D', 'gram', 1);
insert into holdings (id, created_by, name, cls, mode, units, price_series_id) values (pg_temp.u(31), pg_temp.u(1), 'Mum gold', 'gold', 'units', 10, pg_temp.u(21));
insert into holdings (id, created_by, name, cls, value) values
  (pg_temp.u(32), pg_temp.u(1), 'D1 own', 'fd', 1), (pg_temp.u(33), pg_temp.u(1), 'D1 and D2 joint', 'fd', 2), (pg_temp.u(34), pg_temp.u(1), 'Bua FD', 'fd', 3),
  (pg_temp.u(35), pg_temp.u(1), 'No owner yet', 'fd', 4), (pg_temp.u(36), pg_temp.u(2), 'D2 own', 'fd', 5);
insert into holding_owners (holding_id, person_id) values (pg_temp.u(31), pg_temp.u(11)), (pg_temp.u(32), pg_temp.me(1)), (pg_temp.u(33), pg_temp.me(1)),
  (pg_temp.u(33), pg_temp.me(2)), (pg_temp.u(34), pg_temp.u(12)), (pg_temp.u(36), pg_temp.me(2));
insert into goals (person_id, name, target, target_month) values (pg_temp.u(11), 'Mum surgery', 1, '2030-01-01'), (pg_temp.me(1), 'D1 car', 1, '2030-01-01');

grant execute on function pg_temp.check(boolean, text), pg_temp.u(int), pg_temp.me(int) to authenticated;
set role authenticated; set request.jwt.claim.sub = '00000000-0000-0000-0001-000000000001';
select pg_temp.check(account_deletion_preview() @> '[{"name": "Mum", "passes_to": "D3"}, {"name": "Bua", "passes_to": null}, {"name": "Alone", "passes_to": null}]', 'the preview says who goes where');
do $$ begin begin delete from auth.users; raise exception 'FAILED: the app could delete users itself'; exception when insufficient_privilege then raise notice 'ok: the app cannot touch the user table'; end; end $$;
select delete_my_account();
reset role;

select pg_temp.check(not exists (select 1 from auth.users where id = pg_temp.u(1)) and not exists (select 1 from profiles where id = pg_temp.u(1)), 'the account is gone');
select pg_temp.check((select count(*) from auth.users where email like 'd%@x.in') = 5, 'and only that account');
select pg_temp.check((select manager_id from people where name = 'Mum') = pg_temp.u(3), 'Mum passes to the other admin, not to the earlier plain member');
select pg_temp.check((select count(*) from holdings where name = 'Mum gold' and price_series_id = pg_temp.u(21)) = 1 and exists (select 1 from goals where name = 'Mum surgery'), 'with her money and goals');
select pg_temp.check((select owner_id from price_series where id = pg_temp.u(21)) = pg_temp.u(3), 'and the gold price she needs');
select pg_temp.check(not exists (select 1 from price_series where id = pg_temp.u(22)), 'unused prices go');
select pg_temp.check(not exists (select 1 from people where name in ('Bua', 'Alone')) and not exists (select 1 from holdings where name = 'Bua FD'), 'people nobody can take are deleted with their money');
select pg_temp.check(not exists (select 1 from families where name = 'Two'), 'a family without any login ends');
select pg_temp.check(not exists (select 1 from holdings where name in ('D1 own', 'No owner yet')) and not exists (select 1 from goals where name = 'D1 car'), 'the leaver''s own money and goals go');
select pg_temp.check((select count(*) from holding_owners where holding_id = pg_temp.u(33)) = 1, 'joint money stays with the other owner');
select pg_temp.check((select role from family_members where family_id = pg_temp.u(103) and person_id = pg_temp.me(4)) = 'admin', 'a family that lost its only admin gets its longest-standing member');
select pg_temp.check((select role from family_members where family_id = pg_temp.u(101) and person_id = pg_temp.me(2)) = 'member', 'nobody is promoted where an admin remains');
select pg_temp.check((select count(*) from families where name in ('One', 'Three')) = 2, 'families outlive their creator');

set role authenticated; set request.jwt.claim.sub = '00000000-0000-0000-0001-000000000003';
update holdings set units = 11 where name = 'Mum gold';
select pg_temp.check((select units from holdings where name = 'Mum gold') = 11, 'the new manager can edit her money');
reset role;
delete from auth.users where id = pg_temp.u(6);
select pg_temp.check(not exists (select 1 from people where user_id = pg_temp.u(6)), 'deleting a user in the dashboard follows the same rules');
set role anon; reset request.jwt.claim.sub;
do $$ begin begin perform delete_my_account(); raise exception 'FAILED: anonymous call worked'; exception when insufficient_privilege then raise notice 'ok: visitors cannot call it'; end; end $$;
reset role;
