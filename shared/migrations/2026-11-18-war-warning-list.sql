-- Migration: persistent war warning list (missing -> warning list)
-- Date: 2026-11-18
-- Safe to run repeatedly. Run once in the Supabase SQL editor.
--
-- Why: the active war's missing list is auto-filled with every alias that still
-- owes attacks. When a war ends those aliases are forwarded to this persistent
-- warning list (status 'pending'). Staff review the table on the War page and
-- issue a warning per player; the bot then posts the existing one-player warning
-- ping in the team's war channel. The row flips to 'warned'.
--
-- war_pings.war_start lets a warning ping be posted after its war has ended and
-- makes the ping quote the right war end.
--
-- wars.missing_excluded keeps players staff removed by hand off the auto-filled
-- missing list (a manual removal must not be undone by the next sync).

ALTER TABLE public.warnings ADD COLUMN IF NOT EXISTS status TEXT DEFAULT 'warned';
ALTER TABLE public.warnings ADD COLUMN IF NOT EXISTS source TEXT DEFAULT 'manual';
ALTER TABLE public.warnings ADD COLUMN IF NOT EXISTS channel_id BIGINT;
ALTER TABLE public.warnings ADD COLUMN IF NOT EXISTS war_start TIMESTAMP WITH TIME ZONE;
ALTER TABLE public.warnings ADD COLUMN IF NOT EXISTS alias_name TEXT;
ALTER TABLE public.warnings ADD COLUMN IF NOT EXISTS attacks INTEGER;
ALTER TABLE public.warnings ADD COLUMN IF NOT EXISTS required INTEGER;
ALTER TABLE public.warnings ADD COLUMN IF NOT EXISTS warned_at TIMESTAMP WITH TIME ZONE;

UPDATE public.warnings SET status = 'warned' WHERE status IS NULL;
UPDATE public.warnings SET source = 'manual' WHERE source IS NULL;

-- One row per player per ended war. NULL channel_id/war_start rows (manual
-- warnings recorded from the dashboard) never collide, so a player can still
-- receive several manual warnings.
CREATE UNIQUE INDEX IF NOT EXISTS warnings_war_player_key
    ON public.warnings (guild_id, channel_id, war_start, discord_id);
CREATE INDEX IF NOT EXISTS warnings_guild_status_idx
    ON public.warnings (guild_id, status, created_at DESC);

ALTER TABLE public.war_pings ADD COLUMN IF NOT EXISTS war_start TIMESTAMP WITH TIME ZONE;

ALTER TABLE public.wars ADD COLUMN IF NOT EXISTS missing_excluded JSONB DEFAULT '[]'::jsonb;

NOTIFY pgrst, 'reload schema';
