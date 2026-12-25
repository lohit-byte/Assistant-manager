-- Migration: trial abuse protection (one trial per guild and per owner)
-- Date: 2026-12-26
--
-- Trial history lives outside the guilds row, so removing the bot and re-adding
-- it can never restart a trial. A new guild gets a trial only when neither the
-- guild id nor its Discord owner has claimed one before. Blacklisted servers
-- keep their guilds row through the stale-server sweep, so the block survives
-- a re-add. The bot also refuses an owner who is on the users blacklist.
--
-- Safe to run repeatedly. Run once in the Supabase SQL editor.
--
-- HOW IT WORKS
--   * guild_trials -- one row per guild, inserted on the first get_or_create_guild.
--     Existing guilds are backfilled below, so a re-add is never a new trial.
--   * owner_trials -- one row per Discord owner (the first guild that used the
--     trial). Later guilds by the same owner start on Free instead of a trial.
--   * Both tables are service-role only (no anon/authenticated grants).
--
-- After applying: restart the bot (it starts writing claims) and confirm
--   SELECT count(*) FROM public.guild_trials;
--   SELECT count(*) FROM public.owner_trials;
--   SELECT version FROM public.schema_migrations ORDER BY version DESC LIMIT 1;
CREATE TABLE IF NOT EXISTS public.guild_trials (
    guild_id BIGINT PRIMARY KEY,
    owner_discord_id BIGINT,
    claimed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.owner_trials (
    owner_discord_id BIGINT PRIMARY KEY,
    guild_id BIGINT,
    claimed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.guild_trials ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.owner_trials ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.guild_trials FROM anon, authenticated;
REVOKE ALL ON public.owner_trials FROM anon, authenticated;
GRANT ALL ON public.guild_trials TO service_role;
GRANT ALL ON public.owner_trials TO service_role;

-- Every existing guild already had its trial at creation; record it so a
-- re-add or a second server by the same owner cannot start another trial.
INSERT INTO public.guild_trials (guild_id, owner_discord_id, claimed_at)
SELECT g.guild_id, g.owner_discord_id, COALESCE(g.created_at, NOW())
FROM public.guilds g
WHERE g.guild_id IS NOT NULL
ON CONFLICT (guild_id) DO NOTHING;

INSERT INTO public.owner_trials (owner_discord_id, guild_id, claimed_at)
SELECT DISTINCT ON (g.owner_discord_id)
       g.owner_discord_id, g.guild_id, COALESCE(g.created_at, NOW())
FROM public.guilds g
WHERE g.owner_discord_id IS NOT NULL
ORDER BY g.owner_discord_id, g.created_at NULLS LAST, g.guild_id
ON CONFLICT (owner_discord_id) DO NOTHING;

NOTIFY pgrst, 'reload schema';

DO $$
BEGIN
  IF to_regclass('public.schema_migrations') IS NOT NULL THEN
    INSERT INTO public.schema_migrations (version)
    VALUES ('2026-12-26-trial-abuse-protection.sql')
    ON CONFLICT (version) DO NOTHING;
  END IF;
END $$;
