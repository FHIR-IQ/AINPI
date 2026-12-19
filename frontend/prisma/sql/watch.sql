-- Watch alerts (/watch, /api/v1/watch/*, cron /api/v1/admin/watch-check).
-- Run once for project hspqvcoinujtfodreqaf in the Supabase SQL editor, by
-- Gene or with his go-ahead, before WATCH_ENABLED=1 is set. Use this file,
-- never `prisma db push`, which would leave the tables readable through the
-- REST API. Keep in sync by hand with the Watch* models in ../schema.prisma.
-- Safe to re-run.
--
-- What is stored, and for how long:
--   watch_subscriptions  one row per email address. The address is kept only
--                        to send the confirmation and the alerts, and is
--                        deleted on unsubscribe (one click). Unconfirmed rows
--                        are deleted by the daily cron after 7 days.
--   watch_npis           the NPIs an address watches, written only when the
--                        confirmation link is clicked.
--   watch_snapshots      one row per watched NPI: what the cheap sources said
--                        at the last check. No address. Deleted when nobody
--                        watches the NPI any more.
--   watch_pending        change lines found for a watch and not yet emailed.
--                        Deleted when the email is sent, or with the watch.
--   watch_runs           counts from each daily run (NPIs checked, and per
--                        source how many it read). No address, no NPI. Kept
--                        60 days.
-- Tokens are stored as SHA-256 hashes only.

begin;

create table if not exists public.watch_subscriptions (
  id                     text         not null,
  email                  text         not null,
  email_norm             text         not null,
  confirm_token_hash     text,
  -- NPIs asked for and not yet confirmed (JSON array of strings).
  pending_npis           jsonb,
  confirm_sent_at        timestamp(3),
  confirmed_at           timestamp(3),
  unsubscribe_token_hash text         not null,
  last_sent_at           timestamp(3),
  -- Claim taken before an alert is sent, so overlapping runs cannot both send.
  send_claimed_at        timestamp(3),
  created_at             timestamp(3) not null default current_timestamp,
  constraint watch_subscriptions_pkey primary key (id)
);

create unique index if not exists watch_subscriptions_email_norm_key
  on public.watch_subscriptions (email_norm);
create unique index if not exists watch_subscriptions_confirm_token_hash_key
  on public.watch_subscriptions (confirm_token_hash);
create index if not exists watch_subscriptions_confirmed_at_idx
  on public.watch_subscriptions (confirmed_at);

create table if not exists public.watch_npis (
  id              text         not null,
  subscription_id text         not null,
  npi             text         not null,
  added_at        timestamp(3) not null default current_timestamp,
  constraint watch_npis_pkey primary key (id),
  constraint watch_npis_subscription_id_fkey foreign key (subscription_id)
    references public.watch_subscriptions (id) on delete cascade
);

create unique index if not exists watch_npis_subscription_id_npi_key
  on public.watch_npis (subscription_id, npi);
create index if not exists watch_npis_npi_idx on public.watch_npis (npi);

create table if not exists public.watch_snapshots (
  npi        text         not null,
  snapshot   jsonb        not null,
  taken_at   timestamp(3) not null default current_timestamp,
  checked_at timestamp(3) not null default current_timestamp,
  constraint watch_snapshots_pkey primary key (npi)
);

create index if not exists watch_snapshots_checked_at_idx on public.watch_snapshots (checked_at);

create table if not exists public.watch_pending (
  id          text         not null,
  watch_id    text         not null,
  npi         text         not null,
  lines       jsonb        not null,
  detected_at timestamp(3) not null default current_timestamp,
  constraint watch_pending_pkey primary key (id),
  constraint watch_pending_watch_id_fkey foreign key (watch_id)
    references public.watch_npis (id) on delete cascade
);

create index if not exists watch_pending_watch_id_idx on public.watch_pending (watch_id);

create table if not exists public.watch_runs (
  id      text         not null,
  ran_at  timestamp(3) not null,
  checked integer      not null,
  read    jsonb        not null,
  constraint watch_runs_pkey primary key (id)
);

create index if not exists watch_runs_ran_at_idx on public.watch_runs (ran_at);

alter table public.watch_subscriptions enable row level security;
alter table public.watch_npis          enable row level security;
alter table public.watch_snapshots     enable row level security;
alter table public.watch_pending       enable row level security;
alter table public.watch_runs          enable row level security;

revoke all on table public.watch_subscriptions from public, anon, authenticated, service_role;
revoke all on table public.watch_npis          from public, anon, authenticated, service_role;
revoke all on table public.watch_snapshots     from public, anon, authenticated, service_role;
revoke all on table public.watch_pending       from public, anon, authenticated, service_role;
revoke all on table public.watch_runs          from public, anon, authenticated, service_role;

commit;

-- Verification:
--   select relname, relrowsecurity from pg_class
--     where relname in ('watch_subscriptions', 'watch_npis', 'watch_snapshots', 'watch_pending', 'watch_runs');  -- five rows, all true
--   select table_name, grantee from information_schema.role_table_grants
--     where table_name like 'watch\_%'
--       and grantee in ('anon', 'authenticated', 'service_role');                                 -- no rows
