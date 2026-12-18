-- =============================================================================
-- Migration: store the real war end (Legendary League timing)
-- Date: 2026-12-19
-- Safe to run repeatedly. Run after every older migration.
--
-- WHAT
--   * wars.war_end - the actual end of the war. The timeline used to derive the
--     end as war_start + 48h (24h defence + 24h attack). Legendary League runs
--     a 48h preparation (defence) day followed by the usual 24h attack day, so
--     the real end is stored and attack is always the last 24h.
--   * Existing rows are backfilled to war_start + 48h, so wars already on
--     record keep exactly the timeline they had.
--
-- AFTER RUNNING
--   * Restart the bot and redeploy the dashboard so both read/write war_end.
--   * Rows without war_end still fall back to war_start + 48h in both apps.
-- =============================================================================

ALTER TABLE public.wars
    ADD COLUMN IF NOT EXISTS war_end TIMESTAMP WITH TIME ZONE;

UPDATE public.wars
   SET war_end = war_start + INTERVAL '48 hours'
 WHERE war_end IS NULL
   AND war_start IS NOT NULL;

COMMENT ON COLUMN public.wars.war_end IS
    'Actual war end; attack is always the last 24h. NULL on old rows falls back to war_start + 48h.';

NOTIFY pgrst, 'reload schema';

-- Record this migration in the ledger so public.schema_version() reports it.
DO $$
BEGIN
    IF to_regclass('public.schema_migrations') IS NOT NULL THEN
        INSERT INTO public.schema_migrations (version)
        VALUES ('2026-12-19T00-30-war-end.sql')
        ON CONFLICT (version) DO NOTHING;
    END IF;
END
$$;
