-- ============================================================================
-- 2026-11-25T13-40 — Clearing a warning instead of deleting it.
--
-- The bot can only know the attacks players report to it. A player who attacked
-- in the game but never told the bot lands on the missing list and, at war end,
-- on the warning list — wrongly. Staff need to overturn that warning without
-- losing the history, so a warning row gains a `cleared` state:
--
--   status='cleared', cleared_at=NOW(), cleared_by=<staff discord id>,
--   cleared_reason='Attacked in game, never reported'
--
-- Nothing changes for the RLS policy set: `warnings` already allows staff writes
-- (`mla_can_write_guild`). The dashboard also drops any matching `war_pings` row
-- so a queued ping can never @mention a cleared player.
--
-- Filename note: the migration ledger reports the newest file by string order,
-- so this same-day follow-up carries a T-time after
-- 2026-11-25T09-50-atomic-warning-ping.sql.
-- Idempotent: safe to re-run in the Supabase SQL editor.
-- ============================================================================

ALTER TABLE public.warnings ADD COLUMN IF NOT EXISTS cleared_at TIMESTAMP WITH TIME ZONE;
ALTER TABLE public.warnings ADD COLUMN IF NOT EXISTS cleared_by BIGINT;
ALTER TABLE public.warnings ADD COLUMN IF NOT EXISTS cleared_reason TEXT;

COMMENT ON COLUMN public.warnings.status IS
    'pending (war-end forward, waiting for staff) | warned (issued) | cleared (staff overturned it)';
COMMENT ON COLUMN public.warnings.cleared_at IS
    'When staff cleared the warning; NULL while the warning still stands.';
COMMENT ON COLUMN public.warnings.cleared_by IS
    'Discord id of the staff member who cleared it.';
COMMENT ON COLUMN public.warnings.cleared_reason IS
    'Why it was cleared, kept beside the original reason (e.g. attacked in game, never reported).';

CREATE INDEX IF NOT EXISTS warnings_cleared_by_idx
    ON public.warnings (guild_id, status, cleared_at DESC);

-- PostgREST caches the schema; pick up the new columns immediately.
NOTIFY pgrst, 'reload schema';
