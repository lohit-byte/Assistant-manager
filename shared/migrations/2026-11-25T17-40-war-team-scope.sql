-- ============================================================================
-- 2026-11-25T17-40 — War team scope: a team lead can manage their own war board.
--
-- WHY
--   Dashboard war writes were server-staff only, so a team lead/co-lead (even
--   though the War page and the bot already treat them as team staff) had every
--   save rejected by RLS. This adds the same team-scoped write path race uses.
--
-- WHAT CHANGES (nothing is taken away)
--   * wars_write        staff anywhere, a captain only for a channel their team owns.
--   * war_logs_insert   same, still only staff-sourced audit rows (source = 'staff').
--   Reads, settings, warnings, war pings and every bot command are untouched: a
--   captain keeps exactly the War-page controls the page already shows them.
--
-- Idempotent: safe to re-run. No table or data changes.
-- ============================================================================

CREATE OR REPLACE FUNCTION public.mla_war_team_id(gid BIGINT, cid BIGINT)
RETURNS BIGINT
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public
AS $$
  SELECT t.id
    FROM public.teams t
   WHERE t.guild_id = gid
     AND t.war_channel_id = cid
   LIMIT 1;
$$;

CREATE OR REPLACE FUNCTION public.mla_can_write_war_team(tid BIGINT)
RETURNS BOOLEAN
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public
AS $$
  SELECT COALESCE(
    public.mla_guild_is_active(public.mla_team_guild_id(tid))
    AND (public.mla_is_guild_staff(public.mla_team_guild_id(tid))
         OR public.mla_is_team_captain(tid)
         OR public.is_player_admin()),
    FALSE
  );
$$;

DROP POLICY IF EXISTS wars_write ON public.wars;
CREATE POLICY wars_write ON public.wars
    FOR ALL TO authenticated
    USING (
        public.mla_can_write_guild(guild_id)
        OR public.mla_can_write_war_team(
               public.mla_war_team_id(guild_id, channel_id))
    )
    WITH CHECK (
        public.mla_can_write_guild(guild_id)
        OR public.mla_can_write_war_team(
               public.mla_war_team_id(guild_id, channel_id))
    );

DROP POLICY IF EXISTS war_logs_insert ON public.war_logs;
CREATE POLICY war_logs_insert ON public.war_logs
    FOR INSERT TO authenticated
    WITH CHECK (
        (
            public.mla_can_write_guild(guild_id)
            OR public.mla_can_write_war_team(
                   public.mla_war_team_id(guild_id, channel_id))
        )
        AND source = 'staff'
    );

NOTIFY pgrst, 'reload schema';

DO $$
BEGIN
    IF to_regclass('public.schema_migrations') IS NOT NULL THEN
        INSERT INTO public.schema_migrations (version)
        VALUES ('2026-11-25T17-40-war-team-scope.sql')
        ON CONFLICT (version) DO NOTHING;
    END IF;
END $$;
