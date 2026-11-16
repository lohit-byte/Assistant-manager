-- ============================================================================
-- Supabase push 3 — retry after 2BP01 (maze_subscriptions foreign key)
-- Target project: htsujoalhtyofskrrwec (Tokyo)
-- Generated from shared/schema.sql @ 146c57e (2026-11-16)
--
-- Why this file exists: the push-2 script is one transaction, so the failed
-- DROP TABLE rolled the whole run back — the premium-lock functions are still
-- absent. Fix: before recreating maze_events, drop only the foreign keys that
-- point at it (maze_subscriptions_event_id_fkey), which keeps every table and
-- every row. No CASCADE, no data loss.
--
-- Audit of the live project right now:
--   * guild_is_active() / team_guild_is_active(): still missing (section 1).
--   * maze_events: still the retired shape (title/moments/published), 0 rows;
--     dashboard maze queries fail with 42703 (section 2).
--   * maze_subscriptions: 0 rows, player-mode leftover; its FK is dropped,
--     the table itself is kept.
--
-- HOW TO RUN
--   Supabase dashboard -> SQL Editor -> New query -> paste all -> Run.
--   Idempotent: safe to re-run. Section 2 only touches the table when it is
--   empty and still has the retired shape; otherwise it changes nothing.
-- ============================================================================


-- ============================================================================
-- SECTION 1 — premium lock: writes refused unless the server has an active plan
-- ============================================================================
-- Migration: dashboard is view-only unless the server has an active plan
-- Date: 2026-11-16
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
    'maze_pings', 'player_ping_settings', 'teams'
  ] LOOP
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

-- SECTION 2 — repair public.maze_events shape (retired player-mode columns)
-- ============================================================================
DO $$
DECLARE
  dep RECORD;
BEGIN
  IF EXISTS (
        SELECT 1 FROM information_schema.columns
         WHERE table_schema = 'public' AND table_name = 'maze_events'
           AND column_name = 'title')
     AND NOT EXISTS (
        SELECT 1 FROM information_schema.columns
         WHERE table_schema = 'public' AND table_name = 'maze_events'
           AND column_name = 'status') THEN

    IF EXISTS (SELECT 1 FROM public.maze_events LIMIT 1) THEN
      RAISE EXCEPTION
        'maze_events still has the retired shape and contains rows; migrate them by hand before re-running this file.';
    END IF;

    -- Drop only the foreign keys pointing at this table (the retired
    -- player-mode maze_subscriptions has one), so the table can be recreated
    -- without CASCADE and without touching any data.
    FOR dep IN
      SELECT conrelid::regclass AS tbl, conname
        FROM pg_constraint
       WHERE confrelid = 'public.maze_events'::regclass
         AND contype = 'f'
    LOOP
      EXECUTE format('ALTER TABLE %s DROP CONSTRAINT %I', dep.tbl, dep.conname);
    END LOOP;

    DROP TABLE public.maze_events;
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS public.maze_events (
    id BIGSERIAL PRIMARY KEY,
    event_start TIMESTAMP WITH TIME ZONE NOT NULL,
    event_end TIMESTAMP WITH TIME ZONE NOT NULL,
    maze_type TEXT NOT NULL DEFAULT '7d',
    status TEXT NOT NULL DEFAULT 'scheduled',
    source TEXT NOT NULL DEFAULT 'calendar',
    confirmed_by_guild BIGINT,
    confirmed_by_user BIGINT,
    note TEXT,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS maze_events_start_key ON public.maze_events (event_start);

ALTER TABLE public.maze_events ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS maze_events_authenticated ON public.maze_events;
CREATE POLICY maze_events_authenticated ON public.maze_events
    FOR ALL TO authenticated USING (true) WITH CHECK (true);


-- ============================================================================
-- VERIFY (read-only, run after the two sections)
-- ============================================================================
-- select column_name from information_schema.columns
--  where table_schema='public' and table_name='maze_events' order by ordinal_position;
-- select proname from pg_proc where proname in ('guild_is_active','team_guild_is_active');
-- select tablename, policyname, cmd from pg_policies
--  where schemaname='public' and tablename in ('guilds','maze_events') order by tablename, policyname;

-- Tell PostgREST to pick up the new function and columns immediately.
NOTIFY pgrst, 'reload schema';
