-- Migration: dashboard is view-only unless the server has an active plan
-- Date: 2026-11-16
-- SUPERSEDED BY 2026-11-17-tenant-rls.sql, which drops every policy this file
-- creates and replaces it with a tenant-scoped one (plan activity AND caller is
-- guild staff). Kept so an existing project can be replayed in order.
-- Safe to run repeatedly. Run once in the Supabase SQL editor.
--
-- Why: the dashboard writes straight from the browser with the anon key, so
-- hiding buttons would not stop a determined user. These policies make Postgres
-- itself refuse INSERT/UPDATE/DELETE for any server whose trial has ended (or
-- whose premium expired / that is blacklisted). Reads stay open, so people can
-- still SEE everything. The bot and the payment webhooks use the service-role
-- key, which bypasses RLS, so billing and `!force premium` keep working.
-- Paying (premium_status = 'premium') unlocks writes instantly.

CREATE OR REPLACE FUNCTION public.guild_is_active(gid BIGINT)
RETURNS BOOLEAN
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public
AS $$
  SELECT COALESCE((
    SELECT NOT COALESCE(g.is_blacklisted, FALSE) AND (
             (g.premium_status = 'premium'
                AND (g.premium_ends_at IS NULL OR g.premium_ends_at > NOW()))
          OR (g.premium_status = 'trial'
                AND g.trial_ends_at IS NOT NULL AND g.trial_ends_at > NOW())
           )
      FROM guilds g
     WHERE g.guild_id = gid
  ), FALSE);
$$;

CREATE OR REPLACE FUNCTION public.team_guild_is_active(tid BIGINT)
RETURNS BOOLEAN
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public
AS $$
  SELECT COALESCE((SELECT public.guild_is_active(t.guild_id) FROM teams t WHERE t.id = tid), FALSE);
$$;

GRANT EXECUTE ON FUNCTION public.guild_is_active(BIGINT), public.team_guild_is_active(BIGINT)
  TO authenticated, anon;

-- Tables keyed directly by guild_id.
DO $$
DECLARE
  t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'aliases', 'warnings', 'war_settings', 'wars', 'maze_schedules',
    'maze_pings', 'war_pings', 'player_ping_settings', 'teams'
  ] LOOP
    -- A table introduced by a newer migration (e.g. war_pings) may not exist on
    -- an older database; skip it instead of aborting the whole policy block.
    IF to_regclass(format('public.%I', t)) IS NULL THEN
      CONTINUE;
    END IF;
    EXECUTE format('DROP POLICY IF EXISTS %I ON %I', t || '_authenticated', t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON %I', t || '_read', t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON %I', t || '_write_active', t);
    EXECUTE format('CREATE POLICY %I ON %I FOR SELECT TO authenticated USING (true)',
                   t || '_read', t);
    EXECUTE format(
      'CREATE POLICY %I ON %I FOR ALL TO authenticated '
      'USING (public.guild_is_active(guild_id)) WITH CHECK (public.guild_is_active(guild_id))',
      t || '_write_active', t);
  END LOOP;
END $$;

-- Tables keyed by team_id.
DO $$
DECLARE
  t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['team_players', 'team_captains'] LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON %I', t || '_authenticated', t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON %I', t || '_read', t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON %I', t || '_write_active', t);
    EXECUTE format('CREATE POLICY %I ON %I FOR SELECT TO authenticated USING (true)',
                   t || '_read', t);
    EXECUTE format(
      'CREATE POLICY %I ON %I FOR ALL TO authenticated '
      'USING (public.team_guild_is_active(team_id)) WITH CHECK (public.team_guild_is_active(team_id))',
      t || '_write_active', t);
  END LOOP;
END $$;

-- guilds: read stays open; the server-setup columns (the only ones the dashboard
-- may update, see the 2026-12 REVOKE/GRANT) can be saved only while active.
DROP POLICY IF EXISTS guilds_authenticated ON guilds;
DROP POLICY IF EXISTS guilds_read ON guilds;
DROP POLICY IF EXISTS guilds_update_active ON guilds;
CREATE POLICY guilds_read ON guilds FOR SELECT TO authenticated USING (true);
CREATE POLICY guilds_update_active ON guilds FOR UPDATE TO authenticated
  USING (public.guild_is_active(guild_id)) WITH CHECK (public.guild_is_active(guild_id));

-- Intentionally NOT locked: `users` (a bare id row, harmless) and the shared
-- maze_events / maze_settings calendar (platform-wide, not per server).
