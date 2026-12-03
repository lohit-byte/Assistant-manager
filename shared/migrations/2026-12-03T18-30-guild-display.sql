-- Cache the Discord server name and icon in `guilds` so the dashboard can show the
-- server picker and the dashboard shell without a Discord provider token.
--
-- Why: Supabase does not refresh OAuth provider tokens, so `session.provider_token`
-- disappears on the first access-token refresh (~1 h) and every page that rendered the
-- server list forced a full Discord re-authorization. The bot already knows each server's
-- name/icon and now mirrors them here; rows are written by the bot only and read by the
-- dashboard through the service role.
ALTER TABLE public.guilds ADD COLUMN IF NOT EXISTS name TEXT;
ALTER TABLE public.guilds ADD COLUMN IF NOT EXISTS icon TEXT;

-- Record this migration in the ledger so public.schema_version() reports it. Guarded so
-- the file also applies to a database without the ledger table.
DO $$
BEGIN
    IF to_regclass('public.schema_migrations') IS NOT NULL THEN
        INSERT INTO public.schema_migrations (version)
        VALUES ('2026-12-03T18-30-guild-display.sql')
        ON CONFLICT (version) DO NOTHING;
    END IF;
END $$;
