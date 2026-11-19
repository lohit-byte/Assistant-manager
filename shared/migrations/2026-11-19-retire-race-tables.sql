-- =============================================================================
-- Migration: retire the race tracker's leftover tables
-- Date: 2026-11-19
-- Safe to run repeatedly. Run after every other migration.
--
-- WHY
--   The race tracker was removed from the product (`2026-11-16-remove-race.sql`),
--   but that migration only dropped `race_state`. Production still has
--   `race_logs` and `race_sheets`, carrying their pre-tenant
--   `race_*_authenticated` policies (`FOR ALL TO authenticated USING (true)
--   WITH CHECK (true)`), so any signed-in user could still read/write whatever
--   historical race data remains. No code path reads or writes either table.
--
-- WHAT
--   Drops the permissive policies and every browser grant. This contains the
--   exposure without destroying data. Once you have confirmed the historical
--   rows are not needed, drop the tables themselves manually:
--     DROP TABLE public.race_logs, public.race_sheets CASCADE;
-- =============================================================================

DO $$
DECLARE
  t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['race_logs', 'race_sheets'] LOOP
    IF to_regclass(format('public.%I', t)) IS NULL THEN
      RAISE NOTICE 'race cleanup: % does not exist', t;
      CONTINUE;
    END IF;
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', t || '_authenticated', t);
    EXECUTE format('REVOKE ALL ON public.%I FROM anon, authenticated', t);
  END LOOP;
END $$;

NOTIFY pgrst, 'reload schema';

-- ------------------------------------------------------------------ verify ---
-- No policy may remain on the retired tables, and the browser roles must have no
-- grant on them:
--   SELECT tablename, policyname FROM pg_policies
--    WHERE schemaname = 'public' AND tablename IN ('race_logs','race_sheets');
--   SELECT table_name, grantee, privilege_type
--     FROM information_schema.role_table_grants
--    WHERE table_schema = 'public'
--      AND table_name IN ('race_logs','race_sheets')
--      AND grantee IN ('anon','authenticated');   -- must return no rows
