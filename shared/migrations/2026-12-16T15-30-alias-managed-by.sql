-- =============================================================================
-- Migration: alias ownership (automatic vs staff-managed)
-- Date: 2026-12-16
-- Safe to run repeatedly. Run after every older migration.
--
-- WHAT
--   * aliases.managed_by - who owns the alias name:
--       'auto'  - the bot keeps it in step with the member's Discord nickname /
--                 username and may rename it during an automatic pass;
--       'staff' - a staff/admin change (!alias rename, !alias add, or the
--                 dashboard alias editor) owns it; automatic passes leave it
--                 alone (no rename, no removal) until staff run !alias auto.
--     NOT NULL DEFAULT 'auto', so every existing row keeps being auto-managed.
--
-- RLS
--   No new policy is needed: managed_by is a column on the existing aliases
--   rows, so the tenant-scoped aliases policies (aliases_select / aliases_write
--   in shared/migrations/2026-11-17-tenant-rls.sql) already govern who can set
--   it. The bot writes through the service role, as it does for alias_name.
--
-- AFTER RUNNING
--   * Existing rows read managed_by = 'auto'.
--   * Restart the bot and redeploy the dashboard so both write the column.
-- =============================================================================

ALTER TABLE public.aliases
    ADD COLUMN IF NOT EXISTS managed_by TEXT NOT NULL DEFAULT 'auto';

DO $$
BEGIN
    ALTER TABLE public.aliases
        ADD CONSTRAINT aliases_managed_by_check
        CHECK (managed_by IN ('auto', 'staff'));
EXCEPTION
    WHEN duplicate_object THEN NULL;
END $$;

COMMENT ON COLUMN public.aliases.managed_by IS
    'Who owns the alias: auto = renamed from the Discord name, staff = pinned by staff/dashboard until !alias auto';
