-- partner_applications: applications from /access#partner (2026-12-22).
-- Run once for project hspqvcoinujtfodreqaf in the Supabase SQL editor, by
-- Gene or with his go-ahead, before the code that uses it deploys. Until it
-- exists the form answers 503 with a contact address and /partners shows no
-- partner section.
-- Keep in sync by hand with `model PartnerApplication` in ../schema.prisma.
-- Use this file, not `prisma db push`, which would leave contact details
-- readable through the REST API. Safe to re-run.
--
-- Only the app's own connection (the table owner) reads or writes it. RLS is
-- on with no policy and the API roles have no grants. Status changes only
-- through scripts/partner.ts.

begin;

create table if not exists public.partner_applications (
  id            text         not null,
  organization  text         not null,
  org_type      text         not null,
  contact_name  text         not null,
  email         text         not null,
  email_norm    text         not null,
  role          text,
  use_case      text         not null,
  volume        text         not null,
  data_wanted   text[]       not null default '{}',
  list_publicly boolean      not null default false,
  status        text         not null default 'pending',
  reviewed_at   timestamp(3),
  api_key_id    text,
  ip_address    text,
  user_agent    text,
  created_at    timestamp(3) not null default current_timestamp,
  constraint partner_applications_pkey primary key (id),
  constraint partner_applications_status_check check (status in ('pending', 'approved', 'declined'))
);

create index if not exists partner_applications_status_created_at_idx
  on public.partner_applications (status, created_at);

alter table public.partner_applications enable row level security;
revoke all on table public.partner_applications from public, anon, authenticated, service_role;

commit;

-- Verification:
--   select relrowsecurity from pg_class where relname = 'partner_applications';   -- true
--   select grantee from information_schema.role_table_grants
--     where table_name = 'partner_applications'
--       and grantee in ('anon', 'authenticated', 'service_role');                  -- no rows
