-- ============================================================================
-- 2026-11-28 — War name (a dashboard label for the current war).
--
-- WHY
--   Staff asked to title a war ("War vs Phoenix") without touching the clock.
--   The war start, phase and 48 h duration stay exactly what Discord commands
--   write; only the label is editable from the War page.
--
-- WHAT CHANGES (additive, nothing is taken away)
--   * wars.name           the label, NULL = no name.
--   * wars.name_war_start the war_start it was typed for. The bot rebases
--                         war_start when it starts the next war on the same
--                         channel, so binding the label to the start keeps a
--                         stale name from following the channel's next war.
--
-- The bot never writes either column (bot/cogs/war.py untouched), and the
-- existing wars_write policy already covers them for staff and team leads.
-- Idempotent: safe to re-run in the Supabase SQL editor.
-- ============================================================================

ALTER TABLE public.wars ADD COLUMN IF NOT EXISTS name TEXT;
ALTER TABLE public.wars ADD COLUMN IF NOT EXISTS name_war_start TIMESTAMP WITH TIME ZONE;

COMMENT ON COLUMN public.wars.name IS
    'Dashboard-only label for this war. Never used by the bot clock or reminders.';
COMMENT ON COLUMN public.wars.name_war_start IS
    'The war_start the name was set for; the dashboard hides a name whose start no longer matches.';

-- Record the migration for public.schema_version(); guarded so the file also
-- applies to a database without the ledger table.
DO $$
BEGIN
    IF to_regclass('public.schema_migrations') IS NOT NULL THEN
        INSERT INTO public.schema_migrations (version)
        VALUES ('2026-11-28-war-name.sql')
        ON CONFLICT (version) DO NOTHING;
    END IF;
END $$;

-- PostgREST caches the schema; pick up the new columns immediately.
NOTIFY pgrst, 'reload schema';
