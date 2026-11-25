-- ============================================================================
-- 2026-11-25T17-00 — Race team scope: staff manage every team, a team lead only
-- their own team.
--
-- WHY
--   v1 race policies only checked guild staff write, so a team lead/co-lead
--   (team_captains) either could not save at all or, once granted, would have
--   reached every team in the server. This migration makes race access
--   team-scoped: server staff (Administrator / Manage Server / configured staff
--   role, i.e. guild_members.is_staff) keep every team, a captain writes only
--   the teams they captain, and everyone else is read-only.
--
-- Idempotent: safe to re-run. No table shape changes, no data rewrite.
-- ============================================================================

-- ---------------------------------------------------------------- helpers ---
CREATE OR REPLACE FUNCTION public.mla_race_team_id(gid BIGINT, cid BIGINT)
RETURNS BIGINT
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public
AS $$
  SELECT t.id
    FROM public.teams t
   WHERE t.guild_id = gid
     AND (t.race_channel_id = cid
          OR (t.race_channel_id IS NULL AND t.war_channel_id = cid))
   LIMIT 1;
$$;

CREATE OR REPLACE FUNCTION public.mla_is_team_captain(tid BIGINT)
RETURNS BOOLEAN
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.team_captains c
     WHERE c.team_id = tid AND c.discord_id = public.current_discord_id()
  );
$$;

-- The caller captains one of the teams the target player is on.
CREATE OR REPLACE FUNCTION public.mla_captains_player(gid BIGINT, did BIGINT)
RETURNS BOOLEAN
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
      FROM public.team_captains c
      JOIN public.team_players tp ON tp.team_id = c.team_id
      JOIN public.teams t ON t.id = c.team_id
     WHERE t.guild_id = gid
       AND c.discord_id = public.current_discord_id()
       AND tp.discord_id = did
  );
$$;

CREATE OR REPLACE FUNCTION public.mla_can_access_race_team(tid BIGINT)
RETURNS BOOLEAN
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public
AS $$
  SELECT COALESCE(
    public.mla_is_guild_staff(public.mla_team_guild_id(tid))
    OR public.mla_is_team_captain(tid)
    OR public.is_player_admin(),
    FALSE
  );
$$;

CREATE OR REPLACE FUNCTION public.mla_can_write_race_team(tid BIGINT)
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

-- --------------------------------------------------------------- race state --
DROP POLICY IF EXISTS race_state_select ON public.race_state;
DROP POLICY IF EXISTS race_state_write ON public.race_state;

CREATE POLICY race_state_select ON public.race_state
    FOR SELECT TO authenticated
    USING (
        public.mla_is_guild_staff(guild_id)
        OR public.mla_can_access_race_team(team_id)
    );

CREATE POLICY race_state_write ON public.race_state
    FOR ALL TO authenticated
    USING (
        public.mla_can_write_guild(guild_id)
        OR public.mla_can_write_race_team(team_id)
    )
    WITH CHECK (
        public.mla_can_write_guild(guild_id)
        OR public.mla_can_write_race_team(team_id)
    );

-- --------------------------------------------------------------- race sheets --
-- Sheets are server-wide (one board per node serves every team), so staff own
-- the upload; team leads only read them.
DROP POLICY IF EXISTS race_sheets_select ON public.race_sheets;
DROP POLICY IF EXISTS race_sheets_write ON public.race_sheets;

CREATE POLICY race_sheets_select ON public.race_sheets
    FOR SELECT TO authenticated
    USING (
        public.mla_is_guild_staff(guild_id)
        OR public.mla_is_guild_captain(guild_id)
    );

CREATE POLICY race_sheets_write ON public.race_sheets
    FOR ALL TO authenticated
    USING (public.mla_can_write_guild(guild_id))
    WITH CHECK (public.mla_can_write_guild(guild_id));

-- ------------------------------------------------------------ race ping state --
DROP POLICY IF EXISTS race_ping_state_select ON public.race_ping_state;
DROP POLICY IF EXISTS race_ping_state_write ON public.race_ping_state;

CREATE POLICY race_ping_state_select ON public.race_ping_state
    FOR SELECT TO authenticated
    USING (
        public.mla_is_guild_staff(guild_id)
        OR public.mla_can_access_race_team(
               public.mla_race_team_id(guild_id, channel_id))
    );

CREATE POLICY race_ping_state_write ON public.race_ping_state
    FOR ALL TO authenticated
    USING (public.mla_can_write_guild(guild_id))
    WITH CHECK (public.mla_can_write_guild(guild_id));

-- --------------------------------------------------------------- race pings --
DROP POLICY IF EXISTS race_pings_read ON public.race_pings;
DROP POLICY IF EXISTS race_pings_write ON public.race_pings;

CREATE POLICY race_pings_read ON public.race_pings
    FOR SELECT TO authenticated
    USING (
        public.mla_is_guild_staff(guild_id)
        OR public.mla_can_access_race_team(
               public.mla_race_team_id(guild_id, channel_id))
    );

CREATE POLICY race_pings_write ON public.race_pings
    FOR ALL TO authenticated
    USING (
        public.mla_can_write_guild(guild_id)
        OR (
            public.mla_can_write_race_team(
                public.mla_race_team_id(guild_id, channel_id))
            AND EXISTS (
                SELECT 1 FROM public.team_players tp
                 WHERE tp.team_id = public.mla_race_team_id(guild_id, channel_id)
                   AND tp.discord_id = race_pings.discord_id
            )
        )
    )
    WITH CHECK (
        public.mla_can_write_guild(guild_id)
        OR (
            public.mla_can_write_race_team(
                public.mla_race_team_id(guild_id, channel_id))
            AND EXISTS (
                SELECT 1 FROM public.team_players tp
                 WHERE tp.team_id = public.mla_race_team_id(guild_id, channel_id)
                   AND tp.discord_id = race_pings.discord_id
            )
        )
    );

-- ------------------------------------------------------------ race ignores --
-- A captain can mute only players on a team they captain; staff can mute anyone.
DROP POLICY IF EXISTS race_ignores_select ON public.race_ignores;
DROP POLICY IF EXISTS race_ignores_write ON public.race_ignores;

CREATE POLICY race_ignores_select ON public.race_ignores
    FOR SELECT TO authenticated
    USING (
        public.mla_is_guild_staff(guild_id)
        OR public.mla_captains_player(guild_id, discord_id)
    );

CREATE POLICY race_ignores_write ON public.race_ignores
    FOR ALL TO authenticated
    USING (
        public.mla_can_write_guild(guild_id)
        OR (public.mla_guild_is_active(guild_id)
            AND public.mla_captains_player(guild_id, discord_id))
    )
    WITH CHECK (
        public.mla_can_write_guild(guild_id)
        OR (public.mla_guild_is_active(guild_id)
            AND public.mla_captains_player(guild_id, discord_id))
    );

NOTIFY pgrst, 'reload schema';

DO $$
BEGIN
    IF to_regclass('public.schema_migrations') IS NOT NULL THEN
        INSERT INTO public.schema_migrations (version)
        VALUES ('2026-11-25T17-00-race-team-scope.sql')
        ON CONFLICT (version) DO NOTHING;
    END IF;
END $$;
