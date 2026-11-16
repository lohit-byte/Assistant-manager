-- ============================================================================
-- Supabase push 4 — war warning pings queue
-- Target project: paste into the live project's SQL editor (same project as
-- push 1-3)
-- Generated from shared/schema.sql (2026-11-16)
--
-- WHY THIS FILE EXISTS
--   The dashboard War section now has a "send warning ping" action beside every
--   alias that still owes attacks. The browser cannot post to Discord, so it
--   inserts a row into public.war_pings and the bot drains the queue every 20 s:
--   it posts one message in that team's war channel that @mentions only that
--   player, then deletes the row.
--
-- WHAT IT DOES
--   * creates public.war_pings (the queue) + its created_at index;
--   * enables RLS and adds the dashboard policies — premium-locked when
--     public.guild_is_active() exists (reads open, writes refused once the
--     trial ended / premium expired / server blacklisted), otherwise the
--     permissive authenticated policy used by the older tables.
--
-- HOW TO RUN
--   Supabase dashboard -> SQL Editor -> New query -> paste all -> Run.
--   Idempotent: safe to re-run. It only creates what is missing and recreates
--   the policies; no existing table or row is dropped.
-- ============================================================================


-- ============================================================================
-- SECTION 1 — the queue table
-- ============================================================================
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


-- ============================================================================
-- SECTION 2 — RLS: dashboard inserts, bot (service role) drains
-- ============================================================================
ALTER TABLE public.war_pings ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF to_regprocedure('public.guild_is_active(bigint)') IS NOT NULL THEN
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
    DROP POLICY IF EXISTS war_pings_read ON public.war_pings;
    DROP POLICY IF EXISTS war_pings_write_active ON public.war_pings;
    DROP POLICY IF EXISTS war_pings_authenticated ON public.war_pings;
    CREATE POLICY war_pings_authenticated ON public.war_pings
      FOR ALL TO authenticated USING (true) WITH CHECK (true);
  END IF;
END $$;

-- Tell PostgREST to pick up the new table and policies immediately.
NOTIFY pgrst, 'reload schema';


-- ============================================================================
-- VERIFY — one row, expected: table_exists = true, index_exists = true,
-- policy_count = 1 (permissive) or 2 (premium-locked)
-- ============================================================================
SELECT
  to_regclass('public.war_pings') IS NOT NULL AS table_exists,
  EXISTS (
    SELECT 1 FROM pg_indexes
     WHERE schemaname = 'public' AND indexname = 'war_pings_created_idx'
  ) AS index_exists,
  (SELECT count(*) FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'war_pings') AS policy_count;
