-- Revoke every grant the Supabase API roles hold on the app's tables.
--
-- The app reads and writes through Prisma as the table owner and never through
-- the Supabase REST API, so `anon` and `authenticated` need nothing. Row-level
-- security is on for every table with no policy for those roles, which already
-- returns no rows; revoking the grants means one table left without RLS cannot
-- expose anything either. First run 2026-12-20 (18 tables).
--
-- Supabase's default privileges granted new tables in `public` to these roles.
-- Since 2026-12-20 the default for tables created by `postgres` (Prisma and the
-- SQL editor) grants them nothing; the statement below sets it. Tables created
-- as `supabase_admin` still get the old default, which `postgres` cannot change.
-- Idempotent. Run in the Supabase SQL editor.

alter default privileges for role postgres in schema public
  revoke all on tables from anon, authenticated;

do $$
declare r record;
begin
  for r in
    select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relkind in ('r', 'p', 'v', 'm')
  loop
    execute format('revoke all on table public.%I from anon, authenticated', r.relname);
  end loop;
end $$;

-- Verify: both counts must be 0.
select count(*) as tables_granted_to_api_roles
from pg_class c join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'public' and c.relkind in ('r', 'p', 'v', 'm')
  and (has_table_privilege('anon', c.oid, 'SELECT,INSERT,UPDATE,DELETE')
    or has_table_privilege('authenticated', c.oid, 'SELECT,INSERT,UPDATE,DELETE'));

select count(*) as tables_without_rls
from pg_class c join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'public' and c.relkind in ('r', 'p') and not c.relrowsecurity;
