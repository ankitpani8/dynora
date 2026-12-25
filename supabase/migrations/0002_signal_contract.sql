-- InvestBot contract: a status that gates what the app may act on, and a payload with the stock sleeve and
-- long-run assumptions. Safe to run twice. The app works before and after this migration.
alter table public.signals add column if not exists status text not null default 'research';
alter table public.signals add column if not exists payload jsonb not null default '{}'::jsonb;
alter table public.signals drop constraint if exists signals_status_check;
alter table public.signals add constraint signals_status_check check (status in ('research', 'paper', 'live'));
