-- Migration: trial and paid terms fall back to the free plan
-- Date: 2026-12-24
--
-- Free is the baseline for every server that has the bot. A trial or a paid
-- term that has run out must never leave a server locked. The stored free state
-- is premium_status = 'expired' (the existing value); the UI labels it Free.
--
-- Normalise every server that is not on an active paid or active trial term,
-- including trials that ended before this deploy. Safe to run repeatedly.
-- Run once in the Supabase SQL editor.

UPDATE public.guilds g
SET premium_status = 'expired'
WHERE g.premium_status IS DISTINCT FROM 'expired'
  AND NOT (
    (g.premium_status = 'premium'
      AND (g.premium_ends_at IS NULL OR g.premium_ends_at > NOW()))
    OR (g.premium_status = 'trial'
      AND g.trial_ends_at IS NOT NULL
      AND g.trial_ends_at > NOW())
  );

DO $$
BEGIN
  IF to_regclass('public.schema_migrations') IS NOT NULL THEN
    INSERT INTO public.schema_migrations (version)
    VALUES ('2026-12-24-trial-free-fallback.sql')
    ON CONFLICT (version) DO NOTHING;
  END IF;
END $$;

NOTIFY pgrst, 'reload schema';
