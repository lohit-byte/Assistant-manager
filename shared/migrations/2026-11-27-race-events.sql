-- ============================================================================
-- 2026-11-27 — Race activity feed (Overview "Race channel" table).
--
-- Additive and idempotent: safe to re-run in the Supabase SQL editor. The bot
-- appends one row per human-facing race command (player, time, typed command,
-- bot reply) and the dashboard reads the latest few for the guild. Writes come
-- from the bot's service role, which bypasses RLS: no browser write policy.
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.race_events (
    id          BIGSERIAL PRIMARY KEY,
    guild_id    BIGINT NOT NULL REFERENCES public.guilds(guild_id) ON DELETE CASCADE,
    channel_id  BIGINT,
    discord_id  BIGINT,
    player_name TEXT NOT NULL,
    command     TEXT NOT NULL,
    reply       TEXT,
    created_at  TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS race_events_guild_created_idx
    ON public.race_events (guild_id, created_at DESC);

COMMENT ON TABLE public.race_events IS
    'One row per human-facing Race command the bot answered, for the dashboard feed.';
COMMENT ON COLUMN public.race_events.command IS
    'The message the player typed, bot prefix stripped and capped at 200 chars.';
COMMENT ON COLUMN public.race_events.reply IS
    'The bot reply text as sent, newlines collapsed and capped at 400 chars.';

-- Tenant RLS: members of the guild read the feed; the bot writes with the
-- service role (which bypasses RLS), so no browser write policy is needed.
ALTER TABLE public.race_events ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS race_events_select ON public.race_events;

CREATE POLICY race_events_select ON public.race_events
    FOR SELECT TO authenticated
    USING (public.mla_can_access_guild(guild_id));

GRANT SELECT ON public.race_events TO authenticated;

REVOKE ALL ON public.race_events FROM anon;

-- Record the migration for public.schema_version(); guarded so the file also
-- applies to a database without the ledger table.
DO $$
BEGIN
    IF to_regclass('public.schema_migrations') IS NOT NULL THEN
        INSERT INTO public.schema_migrations (version)
        VALUES ('2026-11-27-race-events.sql')
        ON CONFLICT (version) DO NOTHING;
    END IF;
END $$;

-- PostgREST caches the schema; pick up the new table immediately.
NOTIFY pgrst, 'reload schema';
