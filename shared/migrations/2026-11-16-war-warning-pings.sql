-- Migration: war warning pings queue (dashboard -> bot)
-- Date: 2026-11-16
-- Safe to run repeatedly. Run once in the Supabase SQL editor.
--
-- Why: the dashboard War section lets staff send a "warning ping" to an alias
-- that still owes attacks. The browser cannot post to Discord, so it inserts a
-- row here and the bot drains the queue: it posts one message in that team's
-- war channel that @mentions only that player, then deletes the row.
--
-- The dashboard writes with the anon key and a signed-in Supabase user, so this
-- table needs RLS policies like every other dashboard-facing table. When the
-- premium lock (public.guild_is_active) exists, reads stay open and writes are
-- refused for a server whose trial ended or whose premium expired/blacklisted;
-- otherwise the permissive authenticated policy matches the older tables. The
-- bot uses the service-role key, which bypasses RLS.

CREATE TABLE IF NOT EXISTS public.war_pings (
    id BIGSERIAL PRIMARY KEY,
    guild_id BIGINT NOT NULL REFERENCES public.guilds(guild_id) ON DELETE CASCADE,
    channel_id BIGINT NOT NULL,
    discord_id BIGINT NOT NULL REFERENCES public.users(discord_id) ON DELETE CASCADE,
    alias_name TEXT,
    attacks INTEGER,
    required INTEGER,
    reason TEXT,
    requested_by BIGINT,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS war_pings_created_idx ON public.war_pings (created_at);

ALTER TABLE public.war_pings ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF to_regprocedure('public.guild_is_active(bigint)') IS NOT NULL THEN
    -- Premium-locked (same design as 2026-11-16-lock-writes-without-premium.sql):
    -- reads open, writes only while the server has an active plan.
    DROP POLICY IF EXISTS war_pings_authenticated ON public.war_pings;
    DROP POLICY IF EXISTS war_pings_read ON public.war_pings;
    DROP POLICY IF EXISTS war_pings_write_active ON public.war_pings;
    CREATE POLICY war_pings_read ON public.war_pings
      FOR SELECT TO authenticated USING (true);
    CREATE POLICY war_pings_write_active ON public.war_pings
      FOR ALL TO authenticated
      USING (public.guild_is_active(guild_id))
      WITH CHECK (public.guild_is_active(guild_id));
  ELSE
    -- No premium lock installed yet: keep the documented permissive model.
    DROP POLICY IF EXISTS war_pings_read ON public.war_pings;
    DROP POLICY IF EXISTS war_pings_write_active ON public.war_pings;
    DROP POLICY IF EXISTS war_pings_authenticated ON public.war_pings;
    CREATE POLICY war_pings_authenticated ON public.war_pings
      FOR ALL TO authenticated USING (true) WITH CHECK (true);
  END IF;
END $$;

NOTIFY pgrst, 'reload schema';
