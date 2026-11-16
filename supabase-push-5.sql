-- ============================================================================
-- Supabase push 5 — Player Pass on the shared maze calendar
-- Target project: htsujoalhtyofskrrwec (Tokyo)
--
-- WHY THIS FILE EXISTS
--   The player-mode migration originally created its own maze_events shape
--   (title/moments/published). The team product's calendar repair
--   (supabase-push-3.sql) recreated maze_events with the shared shape
--   (event_start/event_end/maze_type/status/source/note) and its policies with
--   it. Player Pass now READS that same calendar: "published" = status
--   'confirmed'. Two gaps remain on the live project:
--     1. anonymous visitors cannot read confirmed maze events, so the public
--        /player, /player/maze and /player/hub previews render empty states
--        even when a confirmed event exists;
--     2. (historical) an earlier revision of the player migration mentioned the
--        retired `published` column; that file is clean in this tree, and this
--        run is still needed for the anonymous read policy.
--   This file adds the missing read policy only. No data is changed or lost.
--
-- HOW TO RUN
--   Supabase dashboard -> SQL Editor -> New query -> paste all -> Run.
--   Idempotent: safe to re-run.
-- ============================================================================

-- Public read of the shared calendar. The team dashboard's own policies
-- (supabase-push-3.sql) stay in place; permissive policies are OR-ed.
ALTER TABLE public.maze_events ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS maze_events_public_read ON public.maze_events;
CREATE POLICY maze_events_public_read ON public.maze_events
    FOR SELECT TO anon, authenticated
    USING (status = 'confirmed' OR public.is_player_admin());

GRANT SELECT ON public.maze_events TO anon, authenticated;

-- The player pages also read the shared discount ladder (maze_settings row 1)
-- so the public schedule matches what the team dashboard/Discord configured.
ALTER TABLE public.maze_settings ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS maze_settings_public_read ON public.maze_settings;
CREATE POLICY maze_settings_public_read ON public.maze_settings
    FOR SELECT TO anon, authenticated USING (true);
GRANT SELECT ON public.maze_settings TO anon, authenticated;

-- The player admin pages write confirmed events; keep the operator path
-- writable when the permissive team policy is ever tightened.
DROP POLICY IF EXISTS maze_events_player_admin_write ON public.maze_events;
CREATE POLICY maze_events_player_admin_write ON public.maze_events
    FOR ALL TO authenticated
    USING (public.is_player_admin())
    WITH CHECK (public.is_player_admin());

-- Tell PostgREST to pick up the policy immediately.
NOTIFY pgrst, 'reload schema';
