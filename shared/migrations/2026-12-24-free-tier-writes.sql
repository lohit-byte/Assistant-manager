-- Migration: free-tier dashboard writes
-- Date: 2026-12-24
--
-- The free tier keeps war tracking, server setup, aliases and one team usable
-- forever. The dashboard write gate used to require an active trial or paid
-- plan; that made every save impossible for a free server. This drops the plan
-- requirement from the base write helpers while keeping the blacklist and the
-- staff check. Paid features (maze, race, war automations) are still refused by
-- the bot's own premium gates.
--
-- Safe to run repeatedly. Run once in the Supabase SQL editor.

CREATE OR REPLACE FUNCTION public.mla_can_write_guild(gid BIGINT)
RETURNS BOOLEAN
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public
AS $$
  SELECT COALESCE((
    SELECT NOT COALESCE(g.is_blacklisted, FALSE)
      FROM guilds g WHERE g.guild_id = gid
  ), FALSE) AND (public.mla_is_guild_staff(gid) OR public.is_player_admin());
$$;

CREATE OR REPLACE FUNCTION public.mla_can_write_war_team(tid BIGINT)
RETURNS BOOLEAN
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public
AS $$
  SELECT COALESCE(
    (SELECT NOT COALESCE(g.is_blacklisted, FALSE)
       FROM guilds g WHERE g.guild_id = public.mla_team_guild_id(tid))
    AND (public.mla_is_guild_staff(public.mla_team_guild_id(tid))
         OR public.mla_is_team_captain(tid)
         OR public.is_player_admin()),
    FALSE
  );
$$;

GRANT EXECUTE ON FUNCTION public.mla_can_write_guild(BIGINT),
  public.mla_can_write_war_team(BIGINT) TO authenticated;

DO $$
BEGIN
  IF to_regclass('public.schema_migrations') IS NOT NULL THEN
    INSERT INTO public.schema_migrations (version)
    VALUES ('2026-12-24-free-tier-writes.sql')
    ON CONFLICT (version) DO NOTHING;
  END IF;
END $$;

NOTIFY pgrst, 'reload schema';
