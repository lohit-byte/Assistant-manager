-- =============================================================================
-- Migration: team captain slots (Phase 3 of the approved owner/staff/team
-- permission model)
-- Date: 2026-12-06
-- Spec: docs/design/2026-12-06-owner-staff-permissions.md
-- Safe to run repeatedly. Run after the phase 2 approval-queue migration.
--
-- WHAT
--   * team_captains.slot - the captain's slot label: 'lead' (one per team),
--     'co_lead' (up to three) or 'helper' (one). The dashboard assignment UI and
--     the war-end notices use the labels Lead / Co-lead / Helper; a team still
--     has at most five captain slots and every slot is optional.
--   * Existing captains are backfilled: the earliest captain of each team
--     becomes its lead, the rest stay co-leads.
-- =============================================================================

ALTER TABLE public.team_captains
    ADD COLUMN IF NOT EXISTS slot TEXT NOT NULL DEFAULT 'co_lead';

-- Constraint last, so a re-run on an existing column does not fail.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'team_captains_slot_check'
      AND conrelid = 'public.team_captains'::regclass
  ) THEN
    ALTER TABLE public.team_captains
      ADD CONSTRAINT team_captains_slot_check
      CHECK (slot IN ('lead', 'co_lead', 'helper'));
  END IF;
END $$;

-- Backfill: the earliest captain of each team becomes its lead.
WITH ranked AS (
  SELECT team_id, discord_id,
         ROW_NUMBER() OVER (PARTITION BY team_id ORDER BY created_at, discord_id) AS rn
  FROM public.team_captains
)
UPDATE public.team_captains c
   SET slot = 'lead'
  FROM ranked r
 WHERE c.team_id = r.team_id
   AND c.discord_id = r.discord_id
   AND r.rn = 1
   AND c.slot = 'co_lead'
   AND NOT EXISTS (
     SELECT 1 FROM public.team_captains x
      WHERE x.team_id = c.team_id AND x.slot = 'lead'
   );

-- At most one lead and one helper per team; the three co-leads stay app-enforced.
CREATE UNIQUE INDEX IF NOT EXISTS team_captains_one_lead_per_team
    ON public.team_captains (team_id) WHERE slot = 'lead';
CREATE UNIQUE INDEX IF NOT EXISTS team_captains_one_helper_per_team
    ON public.team_captains (team_id) WHERE slot = 'helper';

NOTIFY pgrst, 'reload schema';

-- ------------------------------------------------------------------ verify ---
-- SELECT team_id, slot, count(*) FROM public.team_captains GROUP BY 1,2 ORDER BY 1,2;
-- SELECT indexname FROM pg_indexes WHERE tablename = 'team_captains';
