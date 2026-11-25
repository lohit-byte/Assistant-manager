-- Workflow improvements, completion pass (WORKFLOW_IMPROVEMENTS.md items 5, 7, 8, and 6).
--
-- Idempotent: safe to re-run. Apply before restarting the bot so the new columns
-- exist when the new build starts writing them.

-- ---------------------------------------------------------------------------
-- 5. Staff undo survives a bot restart: the report message id is stored with
--    the attack-log row, so ❌ on an old report can still find its entry.
-- ---------------------------------------------------------------------------
ALTER TABLE public.war_logs ADD COLUMN IF NOT EXISTS message_id BIGINT;
CREATE INDEX IF NOT EXISTS war_logs_message_idx
    ON public.war_logs (message_id) WHERE message_id IS NOT NULL;

-- ---------------------------------------------------------------------------
-- 7. Player-pass expiry reminders (three days before expiry, one DM per pass).
-- ---------------------------------------------------------------------------
ALTER TABLE public.player_passes ADD COLUMN IF NOT EXISTS reminded_at TIMESTAMPTZ;

-- ---------------------------------------------------------------------------
-- 8. Per-server time zone for dated absences. NULL means UTC (the old behaviour).
-- ---------------------------------------------------------------------------
ALTER TABLE public.guilds ADD COLUMN IF NOT EXISTS timezone TEXT;

-- ---------------------------------------------------------------------------
-- 6. Schema version ledger + reader, so the dashboard can report drift.
--    The files below were applied by hand before the ledger existed; mark them
--    as applied once so a fresh migration runner starts from the right place.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.schema_migrations (
    version    TEXT PRIMARY KEY,
    applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

INSERT INTO public.schema_migrations (version) VALUES
    ('2026-11-11-guild-roles-and-channels.sql'),
    ('2026-11-16-lock-writes-without-premium.sql'),
    ('2026-11-16-player-modes.sql'),
    ('2026-11-16-remove-race.sql'),
    ('2026-11-16-war-warning-pings.sql'),
    ('2026-11-17-island-player-plans.sql'),
    ('2026-11-17-tenant-rls.sql'),
    ('2026-11-18-war-warning-list.sql'),
    ('2026-11-19-retire-race-tables.sql'),
    ('2026-11-21-revoke-public-execute.sql'),
    ('2026-11-25-heartbeat-and-warning-trace.sql')
ON CONFLICT (version) DO NOTHING;

-- The highest applied file name, i.e. the schema the app expects.
CREATE OR REPLACE FUNCTION public.schema_version()
RETURNS TEXT
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
    SELECT version FROM public.schema_migrations ORDER BY version DESC LIMIT 1;
$$;

REVOKE ALL ON FUNCTION public.schema_version() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.schema_version() TO service_role;

ALTER TABLE public.schema_migrations ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.schema_migrations FROM anon, authenticated;
