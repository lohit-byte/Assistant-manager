-- Trial length moved from 7 to 14 days (product policy, 2026-12-01).
-- New rows default to +14 days; existing trials keep their stored expiry.
ALTER TABLE guilds
  ALTER COLUMN trial_ends_at SET DEFAULT (NOW() + INTERVAL '14 days');

-- Record the migration for public.schema_version(); guarded so the file also
-- applies to a database without the ledger table.
DO $$
BEGIN
    IF to_regclass('public.schema_migrations') IS NOT NULL THEN
        INSERT INTO public.schema_migrations (version)
        VALUES ('2026-12-01-trial-14-days.sql')
        ON CONFLICT (version) DO NOTHING;
    END IF;
END $$;
