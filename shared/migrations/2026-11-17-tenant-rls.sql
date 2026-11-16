-- =============================================================================
-- Migration: tenant-scoped RLS + webhook idempotency
-- Date: 2026-11-17
-- Safe to run repeatedly. Run this file LAST, after every other migration.
--
-- WHY
--   Until now every signed-in browser (anon key + Supabase session) could read
--   and write every server's rows: reads used `USING (true)`, writes only
--   checked that *some* server's plan was active. Postgres combines permissive
--   policies with OR, so the "admin-only" policies were dead code. This file
--   deletes every policy on the dashboard tables and recreates them so that the
--   database itself binds each row to the caller's Discord identity.
--
-- WHAT
--   * `guild_members` — one row per (guild, Discord user). The bot fills it with
--     the service role (it knows who is in a server); the dashboard sync route
--     fills the caller's own row. Browsers can never write it.
--   * reads  — only members of that guild, its captains, or a platform operator.
--   * writes — only guild staff (Administrator / Manage Server / configured staff
--     role) while the server's plan is active. This closes the IDOR class too:
--     an update/delete by bare id can only touch rows in a guild the caller staffs.
--   * the shared maze calendar and discount ladder — operator writes only.
--   * `processed_orders` — one row per provider order id; a replayed or retried
--     webhook can no longer extend a subscription twice.
--   * `guilds` — the subscription columns stay service-role only (column grants),
--     and the whole row is readable only by that guild's members.
--
-- All helper functions this file owns are prefixed `mla_` (Monster Legends
-- Assistant) so they can never collide with a project function of the same
-- name. A plain `is_guild_member(bigint)` next to a project
-- `is_guild_member(bigint, boolean DEFAULT false)` is ambiguous in Postgres
-- ("function is not unique"); the prefix avoids that entirely.
--
-- AFTER RUNNING
--   1. Restart the bot (it syncs `guild_members` on startup) OR open the
--      dashboard once per server (the sync route records the caller).
--   2. Add the operator account to `player_admins` (Discord id); operator ids are
--      no longer shipped in the source code.
-- =============================================================================

-- ---------------------------------------------------------------- identity ---
-- The immutable Discord identity behind the Supabase session. Mirrors
-- 2026-11-16-player-modes.sql; recreated here so this file also works on a
-- project that has not run that migration yet.
CREATE OR REPLACE FUNCTION public.current_discord_id() RETURNS BIGINT
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
    SELECT NULLIF(i.identity_data ->> 'sub', '')::BIGINT
    FROM auth.identities i
    WHERE i.user_id = auth.uid()
      AND i.provider = 'discord'
    LIMIT 1;
$$;

-- Operators ("platform admins") are rows in this table. Created defensively so
-- this file also works if it is run before the player-modes migration.
CREATE TABLE IF NOT EXISTS public.player_admins (
    discord_id BIGINT PRIMARY KEY,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE OR REPLACE FUNCTION public.is_player_admin() RETURNS BOOLEAN
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
    SELECT COALESCE((
        SELECT EXISTS (
            SELECT 1 FROM player_admins WHERE discord_id = current_discord_id()
        )
    ), FALSE);
$$;

-- `user_metadata` is writable through supabase.auth.updateUser(); it is never
-- an authorization input. Only auth.identities.identity_data->>'sub' is used.

-- An earlier run of this file created a 1-argument `is_guild_member(BIGINT)`
-- before the helpers were namespaced. That overload is ambiguous with a project
-- function that has a defaulted second argument, so remove it when it is safe.
DO $$
DECLARE
  stray TEXT;
BEGIN
  FOREACH stray IN ARRAY ARRAY[
    'is_guild_member(BIGINT)', 'is_guild_staff(BIGINT)', 'is_guild_captain(BIGINT)'
  ] LOOP
    BEGIN
      EXECUTE 'DROP FUNCTION IF EXISTS public.' || stray;
    EXCEPTION WHEN dependent_objects_still_exist THEN
      RAISE NOTICE 'kept %: other objects depend on it', stray;
    END;
  END LOOP;
END $$;

-- --------------------------------------------------------------- membership ---
CREATE TABLE IF NOT EXISTS public.guild_members (
    guild_id BIGINT NOT NULL REFERENCES public.guilds(guild_id) ON DELETE CASCADE,
    discord_id BIGINT NOT NULL,
    is_staff BOOLEAN NOT NULL DEFAULT FALSE, -- Discord Administrator/Manage Server or a configured staff role
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (guild_id, discord_id)
);
CREATE INDEX IF NOT EXISTS guild_members_discord_idx ON public.guild_members (discord_id);

-- The table may pre-exist from the reviewer's suggested snippet (or an earlier
-- partial run): make sure the columns/indexes this file relies on are present.
ALTER TABLE public.guild_members ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();
-- A table created without the primary key could contain duplicate pairs; drop
-- those so the unique index (used by ON CONFLICT) can be created.
DELETE FROM public.guild_members a
 USING public.guild_members b
 WHERE a.ctid < b.ctid
   AND a.guild_id = b.guild_id
   AND a.discord_id = b.discord_id;
CREATE UNIQUE INDEX IF NOT EXISTS guild_members_guild_discord_key
    ON public.guild_members (guild_id, discord_id);

ALTER TABLE public.guild_members ENABLE ROW LEVEL SECURITY;
-- The browser never reads or writes this table directly; the helpers below are
-- SECURITY DEFINER. Revoking keeps the membership list itself private.
REVOKE ALL ON public.guild_members FROM anon, authenticated;

-- ---------------------------------------------------- webhook idempotency ----
CREATE TABLE IF NOT EXISTS public.processed_orders (
    provider TEXT NOT NULL, -- 'cashfree' | 'paddle'
    order_id TEXT NOT NULL, -- provider order/transaction id
    guild_id BIGINT,
    discord_id BIGINT,
    amount NUMERIC,
    currency TEXT,
    processed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (provider, order_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS processed_orders_provider_order_key
    ON public.processed_orders (provider, order_id);

ALTER TABLE public.processed_orders ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.processed_orders FROM anon, authenticated;

-- ------------------------------------------------------------------ helpers ---
-- A server is writable while its trial or paid plan is active (the premium lock
-- from 2026-11-16, unchanged).
CREATE OR REPLACE FUNCTION public.mla_guild_is_active(gid BIGINT)
RETURNS BOOLEAN
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public
AS $$
  SELECT COALESCE((
    SELECT NOT COALESCE(g.is_blacklisted, FALSE) AND (
             (g.premium_status = 'premium'
                AND (g.premium_ends_at IS NULL OR g.premium_ends_at > NOW()))
          OR (g.premium_status = 'trial'
                AND g.trial_ends_at IS NOT NULL AND g.trial_ends_at > NOW())
           )
      FROM guilds g
     WHERE g.guild_id = gid
  ), FALSE);
$$;

CREATE OR REPLACE FUNCTION public.mla_is_guild_member(gid BIGINT)
RETURNS BOOLEAN
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM guild_members m
    WHERE m.guild_id = gid AND m.discord_id = current_discord_id()
  );
$$;

CREATE OR REPLACE FUNCTION public.mla_is_guild_staff(gid BIGINT)
RETURNS BOOLEAN
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM guild_members m
    WHERE m.guild_id = gid AND m.discord_id = current_discord_id() AND m.is_staff
  );
$$;

-- A team captain is staff for their team only; that is what grants them access.
CREATE OR REPLACE FUNCTION public.mla_is_guild_captain(gid BIGINT)
RETURNS BOOLEAN
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM team_captains c
    JOIN teams t ON t.id = c.team_id
    WHERE t.guild_id = gid AND c.discord_id = current_discord_id()
  );
$$;

CREATE OR REPLACE FUNCTION public.mla_can_access_guild(gid BIGINT)
RETURNS BOOLEAN
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public
AS $$
  SELECT mla_is_guild_member(gid) OR mla_is_guild_captain(gid) OR is_player_admin();
$$;

CREATE OR REPLACE FUNCTION public.mla_can_write_guild(gid BIGINT)
RETURNS BOOLEAN
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public
AS $$
  SELECT mla_guild_is_active(gid) AND (mla_is_guild_staff(gid) OR is_player_admin());
$$;

-- team_id-keyed tables resolve their guild first.
CREATE OR REPLACE FUNCTION public.mla_team_guild_id(tid BIGINT)
RETURNS BIGINT
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public
AS $$
  SELECT t.guild_id FROM teams t WHERE t.id = tid;
$$;

CREATE OR REPLACE FUNCTION public.mla_can_access_team(tid BIGINT)
RETURNS BOOLEAN
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public
AS $$
  SELECT mla_can_access_guild(mla_team_guild_id(tid));
$$;

CREATE OR REPLACE FUNCTION public.mla_can_write_team(tid BIGINT)
RETURNS BOOLEAN
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public
AS $$
  SELECT mla_can_write_guild(mla_team_guild_id(tid));
$$;

GRANT EXECUTE ON FUNCTION
    public.current_discord_id(),
    public.is_player_admin(),
    public.mla_guild_is_active(BIGINT),
    public.mla_is_guild_member(BIGINT),
    public.mla_is_guild_staff(BIGINT),
    public.mla_is_guild_captain(BIGINT),
    public.mla_can_access_guild(BIGINT),
    public.mla_can_write_guild(BIGINT),
    public.mla_team_guild_id(BIGINT),
    public.mla_can_access_team(BIGINT),
    public.mla_can_write_team(BIGINT)
  TO authenticated;
GRANT EXECUTE ON FUNCTION public.is_player_admin() TO anon;

-- player_is_admin() is only an RPC convenience created by the player-modes
-- migration; grant it when it exists.
DO $$
BEGIN
  IF to_regproc('public.player_is_admin()') IS NOT NULL THEN
    EXECUTE 'GRANT EXECUTE ON FUNCTION public.player_is_admin() TO authenticated, anon';
  END IF;
END $$;

-- ------------------------------------------------------- drop old policies ---
-- Every policy on the dashboard tables is dropped, whoever created it. This is
-- what guarantees no permissive `USING (true)` policy from an older migration
-- survives and ORs the tenant checks away. Player-only tables are untouched.
DO $$
DECLARE
  r RECORD;
  managed TEXT[] := ARRAY[
    'guilds', 'users', 'aliases', 'warnings', 'war_settings', 'wars',
    'maze_schedules', 'maze_settings', 'maze_events', 'maze_pings', 'war_pings',
    'player_ping_settings', 'teams', 'team_players', 'team_captains', 'war_logs'
  ];
BEGIN
  FOR r IN
    SELECT schemaname, tablename, policyname
    FROM pg_policies
    WHERE schemaname = 'public' AND tablename = ANY (managed)
  LOOP
    EXECUTE format('DROP POLICY %I ON public.%I', r.policyname, r.tablename);
  END LOOP;
END $$;

-- ------------------------------------------------ create tenant policies -----
-- Small helper so a table missing on an older project is skipped with a notice
-- instead of aborting the whole security block.
CREATE OR REPLACE FUNCTION pg_temp.tenant_policy(
    tbl TEXT,
    pol TEXT,
    cmd TEXT,
    role_list TEXT,
    using_sql TEXT,
    check_sql TEXT DEFAULT NULL
) RETURNS void
LANGUAGE plpgsql AS $$
BEGIN
  IF to_regclass('public.' || quote_ident(tbl)) IS NULL THEN
    RAISE NOTICE 'tenant RLS: skipping missing table %', tbl;
    RETURN;
  END IF;

  -- Postgres clause rules: INSERT accepts only WITH CHECK, SELECT/DELETE only
  -- USING, UPDATE/ALL accept both. `using_sql` is the expression for commands
  -- with a single clause (so an INSERT call passes its CHECK expression there).
  IF upper(cmd) = 'INSERT' THEN
    EXECUTE format('CREATE POLICY %I ON public.%I FOR %s TO %s WITH CHECK (%s)',
                   pol, tbl, cmd, role_list, COALESCE(check_sql, using_sql));
  ELSIF upper(cmd) IN ('SELECT', 'DELETE') THEN
    EXECUTE format('CREATE POLICY %I ON public.%I FOR %s TO %s USING (%s)',
                   pol, tbl, cmd, role_list, using_sql);
  ELSE
    EXECUTE format('CREATE POLICY %I ON public.%I FOR %s TO %s USING (%s) WITH CHECK (%s)',
                   pol, tbl, cmd, role_list, using_sql, COALESCE(check_sql, using_sql));
  END IF;
END $$;

-- Guild row: members may read it, staff may save the setup columns on an active plan.
SELECT pg_temp.tenant_policy('guilds', 'guilds_select', 'SELECT', 'authenticated',
                             'public.mla_can_access_guild(guild_id)');
SELECT pg_temp.tenant_policy('guilds', 'guilds_update', 'UPDATE', 'authenticated',
                             'public.mla_can_write_guild(guild_id)',
                             'public.mla_can_write_guild(guild_id)');

-- Bare player ids: no tenant data. Readable so aliases/warnings can resolve; rows
-- are created by the bot and by the browser adding an alias (INSERT is harmless),
-- never updated or deleted from the browser.
SELECT pg_temp.tenant_policy('users', 'users_select', 'SELECT', 'authenticated', 'true');
SELECT pg_temp.tenant_policy('users', 'users_insert', 'INSERT', 'authenticated', 'true');

-- Everything keyed directly by guild_id: member read, staff write on an active plan.
DO $$
DECLARE
  t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'aliases', 'warnings', 'war_settings', 'wars', 'maze_schedules',
    'maze_pings', 'war_pings', 'teams'
  ] LOOP
    PERFORM pg_temp.tenant_policy(t, t || '_select', 'SELECT', 'authenticated',
                                  'public.mla_can_access_guild(guild_id)');
    PERFORM pg_temp.tenant_policy(t, t || '_write', 'ALL', 'authenticated',
                                  'public.mla_can_write_guild(guild_id)',
                                  'public.mla_can_write_guild(guild_id)');
  END LOOP;
END $$;

-- Team-keyed tables.
SELECT pg_temp.tenant_policy('team_players', 'team_players_select', 'SELECT', 'authenticated',
                             'public.mla_can_access_team(team_id)');
SELECT pg_temp.tenant_policy('team_players', 'team_players_write', 'ALL', 'authenticated',
                             'public.mla_can_write_team(team_id)',
                             'public.mla_can_write_team(team_id)');
SELECT pg_temp.tenant_policy('team_captains', 'team_captains_select', 'SELECT', 'authenticated',
                             'public.mla_can_access_team(team_id)');
SELECT pg_temp.tenant_policy('team_captains', 'team_captains_write', 'ALL', 'authenticated',
                             'public.mla_can_write_team(team_id)',
                             'public.mla_can_write_team(team_id)');

-- War log is written by the bot only (service role); the dashboard reads it.
SELECT pg_temp.tenant_policy('war_logs', 'war_logs_select', 'SELECT', 'authenticated',
                             'public.mla_can_access_guild(guild_id)');

-- Per-player ping preferences: yourself, or staff of that server.
SELECT pg_temp.tenant_policy('player_ping_settings', 'player_ping_settings_self', 'ALL', 'authenticated',
                             '(discord_id = public.current_discord_id() OR public.mla_can_write_guild(guild_id))',
                             '(discord_id = public.current_discord_id() OR public.mla_can_write_guild(guild_id))');

-- The shared maze calendar and ladder are platform-wide: anyone may read them,
-- only an operator may write. Staff of one server must not change every server.
SELECT pg_temp.tenant_policy('maze_events', 'maze_events_public_read', 'SELECT', 'anon, authenticated',
                             '(status = ''confirmed'' OR public.is_player_admin())');
SELECT pg_temp.tenant_policy('maze_events', 'maze_events_admin_write', 'ALL', 'authenticated',
                             'public.is_player_admin()', 'public.is_player_admin()');
SELECT pg_temp.tenant_policy('maze_settings', 'maze_settings_public_read', 'SELECT', 'anon, authenticated',
                             'true');
SELECT pg_temp.tenant_policy('maze_settings', 'maze_settings_admin_write', 'ALL', 'authenticated',
                             'public.is_player_admin()', 'public.is_player_admin()');

DROP FUNCTION IF EXISTS pg_temp.tenant_policy(TEXT, TEXT, TEXT, TEXT, TEXT, TEXT);

-- --------------------------------------------- bot membership sync (RPC) ----
-- Called by the bot with the service role once per guild and on member/role
-- changes. One call upserts the current members and drops the ones who left, so
-- the bot never has to read the table back. Browser roles cannot execute it.
CREATE OR REPLACE FUNCTION public.mla_sync_guild_members(p_guild_id BIGINT, p_rows JSONB)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
BEGIN
  INSERT INTO public.guild_members (guild_id, discord_id, is_staff, updated_at)
  SELECT p_guild_id,
         (row ->> 'discord_id')::BIGINT,
         COALESCE((row ->> 'is_staff')::BOOLEAN, FALSE),
         NOW()
  FROM jsonb_array_elements(COALESCE(p_rows, '[]'::jsonb)) AS row
  WHERE (row ->> 'discord_id') ~ '^[0-9]+$'
  ON CONFLICT (guild_id, discord_id) DO UPDATE
    SET is_staff = EXCLUDED.is_staff,
        updated_at = NOW();

  DELETE FROM public.guild_members m
  WHERE m.guild_id = p_guild_id
    AND m.discord_id NOT IN (
      SELECT (row ->> 'discord_id')::BIGINT
      FROM jsonb_array_elements(COALESCE(p_rows, '[]'::jsonb)) AS row
      WHERE (row ->> 'discord_id') ~ '^[0-9]+$'
    );
END $$;

REVOKE ALL ON FUNCTION public.mla_sync_guild_members(BIGINT, JSONB) FROM anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mla_sync_guild_members(BIGINT, JSONB) TO service_role;

-- ------------------------------------------------------- grants / revokes ----
-- The browser only ever needs reads on the shared calendar; writes on the rest
-- are granted by Supabase's defaults and gated by the policies above. Anonymous
-- callers get no write access anywhere.
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON
  public.guilds, public.users, public.aliases, public.warnings, public.war_settings,
  public.wars, public.maze_schedules, public.maze_settings, public.maze_events,
  public.maze_pings, public.war_pings, public.player_ping_settings, public.teams,
  public.team_players, public.team_captains, public.war_logs
FROM anon;

GRANT SELECT ON public.maze_events, public.maze_settings TO anon, authenticated;

-- `guilds.last_order_id`, `premium_*`, `plan`, `max_teams` are subscription state:
-- only the service role (webhooks, bot, SQL editor) may write them.
REVOKE UPDATE ON public.guilds FROM authenticated, anon;
REVOKE INSERT, DELETE ON public.guilds FROM authenticated, anon;
GRANT UPDATE (war_channel_id, maze_channel_id, absence_channel_id,
              leader_role_id, colead_role_id, staff_role_id, member_role_id)
  ON public.guilds TO authenticated;

NOTIFY pgrst, 'reload schema';

-- ------------------------------------------------------------------ verify ---
-- Run this after applying the file and compare with what you expected. There
-- must be no policy left from an older migration (names ending in
-- `_authenticated`) and no guild-scoped table with a `USING (true)` qual.
--
-- SELECT tablename, policyname, cmd, qual, with_check
--   FROM pg_policies
--  WHERE schemaname = 'public'
--    AND tablename IN (
--      'guilds','users','aliases','warnings','war_settings','wars',
--      'teams','team_players','team_captains','war_logs',
--      'maze_events','maze_settings','maze_schedules','maze_pings','war_pings',
--      'player_ping_settings','guild_members','processed_orders'
--    )
--  ORDER BY tablename, policyname;
--
-- Also confirm who the dashboard can see after the bot's first sync:
-- SELECT guild_id, discord_id, is_staff FROM guild_members ORDER BY guild_id LIMIT 20;
