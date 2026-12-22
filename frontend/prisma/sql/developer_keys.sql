-- Developer keys (/access), which replaced the 14-day trial on 2026-12-22.
-- Run once for project hspqvcoinujtfodreqaf in the Supabase SQL editor, by
-- Gene or with his go-ahead, BEFORE the code that reads these columns
-- deploys: Prisma selects every mapped column, so without them every
-- trial_signups query fails and /access stops issuing keys.
-- Keep in sync by hand with `model TrialSignup` in ../schema.prisma.
-- Use this file, not `prisma db push`. Additive and safe to re-run.

begin;

-- 1. A developer key has no end date: its row carries no expires_at.
--    Old trial rows keep theirs.
alter table public.trial_signups alter column expires_at drop not null;

-- 2. The two lapse emails, each claimed before it is sent, as the trial's are.
alter table public.trial_signups add column if not exists lapse_reminder_sent_at timestamp(3);
alter table public.trial_signups add column if not exists lapsed_sent_at timestamp(3);

-- 3. Re-assert: contact details never reach the API roles.
alter table public.trial_signups enable row level security;
revoke all on table public.trial_signups from public, anon, authenticated, service_role;

commit;

-- Verification:
--   select is_nullable from information_schema.columns
--     where table_name = 'trial_signups' and column_name = 'expires_at';         -- YES
--   select column_name from information_schema.columns
--     where table_name = 'trial_signups'
--       and column_name in ('lapse_reminder_sent_at', 'lapsed_sent_at');          -- two rows
--   select relrowsecurity from pg_class where relname = 'trial_signups';         -- true
--   select grantee from information_schema.role_table_grants
--     where table_name = 'trial_signups'
--       and grantee in ('anon', 'authenticated', 'service_role');                -- no rows
