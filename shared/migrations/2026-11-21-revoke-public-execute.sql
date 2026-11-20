-- =============================================================================
-- Migration: revoke the default PUBLIC EXECUTE on mla_sync_guild_members
-- Date: 2026-11-21
-- Safe to run repeatedly. Run this file LAST, after every other migration.
--
-- WHY
--   2026-11-17-tenant-rls.sql creates `public.mla_sync_guild_members(bigint,
--   jsonb)` as a SECURITY DEFINER function intended for the bot's service role
--   only (its comment says "Browser roles cannot execute it"). The revoke there
--   names `anon` and `authenticated` but not `PUBLIC`. PostgreSQL grants EXECUTE
--   on a new function to PUBLIC by default, and revoking from individual roles
--   does not remove that PUBLIC entry, so anon/authenticated kept EXECUTE.
--   Because `public` is the PostgREST-exposed schema, anyone holding the
--   published anon key could POST /rest/v1/rpc/mla_sync_guild_members and:
--     * upsert guild_members(guild_id, discord_id, is_staff=true) for any guild
--       (self-granting staff, which mla_can_write_guild trusts), and
--     * delete every other member row of that guild (empty p_rows).
--   Audited 2026-11-21: this is the only mutating SECURITY DEFINER function in
--   the schema that carries the inherited PUBLIC grant; the other helpers are
--   read-only identity/plan predicates.
--
-- WHAT
--   Revoke the PUBLIC grant (plus the named roles) and re-grant only service_role.
-- =============================================================================

REVOKE ALL ON FUNCTION public.mla_sync_guild_members(BIGINT, JSONB)
  FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.mla_sync_guild_members(BIGINT, JSONB)
  TO service_role;

-- Fail loudly instead of silently leaving the browser route open.
DO $$
BEGIN
  IF has_function_privilege('anon', 'public.mla_sync_guild_members(bigint,jsonb)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.mla_sync_guild_members(bigint,jsonb)', 'EXECUTE') THEN
    RAISE EXCEPTION 'mla_sync_guild_members is still executable by a browser role';
  END IF;
  IF NOT has_function_privilege('service_role', 'public.mla_sync_guild_members(bigint,jsonb)', 'EXECUTE') THEN
    RAISE EXCEPTION 'mla_sync_guild_members lost its service_role grant';
  END IF;
END $$;

-- ------------------------------------------------------------------ verify ---
--   SELECT has_function_privilege('anon', 'public.mla_sync_guild_members(bigint,jsonb)', 'EXECUTE') AS anon,
--          has_function_privilege('authenticated', 'public.mla_sync_guild_members(bigint,jsonb)', 'EXECUTE') AS authenticated,
--          has_function_privilege('service_role', 'public.mla_sync_guild_members(bigint,jsonb)', 'EXECUTE') AS service_role;
--   -- expected: false | false | true
--
-- Before adding another SECURITY DEFINER function, audit for the same pattern:
--   SELECT p.oid::regprocedure::text, p.proacl
--     FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
--    WHERE n.nspname = 'public' AND p.prosecdef
--    ORDER BY 1;
-- and add an explicit `REVOKE ALL ... FROM PUBLIC` next to it.
