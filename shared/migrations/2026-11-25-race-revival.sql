-- ============================================================================
-- 2026-11-25 — Race revival (v1, dashboard data foundation).
--
-- Additive and idempotent: safe to re-run in the Supabase SQL editor. The Race
-- feature was retired in 2026-11-19; this reinstates the four tables with the
-- tenant RLS helpers (public.mla_can_access_guild / public.mla_can_write_guild)
-- so the dashboard can read for members and write for staff on an active plan.
--
-- All new ids are BIGINT and JSONB arrays of Discord ids hold strings (the
-- dashboard safe-fetch turns 16+ digit numbers into strings).
-- ============================================================================

-- 1. Live race state: one row per race channel -------------------------------
CREATE TABLE IF NOT EXISTS public.race_state (
    guild_id              BIGINT NOT NULL REFERENCES public.guilds(guild_id) ON DELETE CASCADE,
    channel_id            BIGINT PRIMARY KEY,
    team_id               BIGINT REFERENCES public.teams(id) ON DELETE SET NULL,
    is_active             BOOLEAN NOT NULL DEFAULT FALSE,
    lap                   INTEGER NOT NULL DEFAULT 0,
    node                  INTEGER NOT NULL DEFAULT 0,
    node_started_at       TIMESTAMP WITH TIME ZONE,
    sheet_name            TEXT,
    ofa_task              TEXT,
    ofa_target            TEXT,
    ofa_holder_id         BIGINT,
    ofa_done              BOOLEAN NOT NULL DEFAULT FALSE,
    dyp_task              TEXT,
    dyp_target            INTEGER NOT NULL DEFAULT 0,
    dyp_progress          INTEGER NOT NULL DEFAULT 0,
    dyp_contributors      JSONB NOT NULL DEFAULT '[]'::JSONB,
    je_task               TEXT,
    je_target             TEXT,
    je_progress           TEXT NOT NULL DEFAULT '0',
    je_done               BOOLEAN NOT NULL DEFAULT FALSE,
    ping_enabled          BOOLEAN NOT NULL DEFAULT TRUE,
    ping_interval_minutes INTEGER NOT NULL DEFAULT 60,
    quiet_start_hour      INTEGER NOT NULL DEFAULT 8,
    quiet_end_hour        INTEGER NOT NULL DEFAULT 23,
    ping_ofa              BOOLEAN NOT NULL DEFAULT FALSE,
    ping_je               BOOLEAN NOT NULL DEFAULT FALSE,
    timezone_roles        JSONB NOT NULL DEFAULT '{}'::JSONB,
    ping_requested_at     TIMESTAMP WITH TIME ZONE,
    updated_at            TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS race_state_guild_idx
    ON public.race_state (guild_id);

COMMENT ON TABLE public.race_state IS
    'One live Race board per race channel: lap/node, OFA/DYP/JE tasks and ping settings.';

-- 2. Per-server node sheets --------------------------------------------------
-- The retired pre-v1 race_sheets table can still exist: 2026-11-19 only
-- revoked browser access to it, it never dropped the table. Its shape (id,
-- data) predates the v1 sheet (nodes, updated_at, PK guild_id+name), and
-- CREATE TABLE IF NOT EXISTS would silently keep the unusable old shape, so the
-- old table is moved aside with its rows intact (still ungranted).
DO $$
BEGIN
    IF to_regclass('public.race_sheets') IS NOT NULL
       AND EXISTS (
           SELECT 1 FROM information_schema.columns
           WHERE table_schema = 'public'
             AND table_name = 'race_sheets'
             AND column_name = 'data'
       )
       AND NOT EXISTS (
           SELECT 1 FROM information_schema.columns
           WHERE table_schema = 'public'
             AND table_name = 'race_sheets'
             AND column_name = 'nodes'
       )
       AND to_regclass('public.race_sheets_legacy_20261125') IS NULL
    THEN
        ALTER TABLE public.race_sheets RENAME TO race_sheets_legacy_20261125;
        RAISE NOTICE 'race_sheets: moved the retired pre-v1 table to race_sheets_legacy_20261125';
    END IF;
END $$;

CREATE TABLE IF NOT EXISTS public.race_sheets (
    guild_id   BIGINT NOT NULL REFERENCES public.guilds(guild_id) ON DELETE CASCADE,
    name       TEXT NOT NULL,
    nodes      JSONB NOT NULL DEFAULT '{}'::JSONB,
    updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
    PRIMARY KEY (guild_id, name)
);

COMMENT ON TABLE public.race_sheets IS
    'Race node sheets keyed by guild_id + name; nodes is {"lap.node": {ofa,dyp,je}} task text.';

-- 3. Muted players (!ignore) -------------------------------------------------
CREATE TABLE IF NOT EXISTS public.race_ignores (
    guild_id   BIGINT NOT NULL REFERENCES public.guilds(guild_id) ON DELETE CASCADE,
    discord_id BIGINT NOT NULL,
    until      TIMESTAMP WITH TIME ZONE NOT NULL,
    PRIMARY KEY (guild_id, discord_id)
);

COMMENT ON TABLE public.race_ignores IS
    'Players who muted Race pings with !ignore; the bot skips them until "until".';

-- 4. Per-player ping bookkeeping --------------------------------------------
CREATE TABLE IF NOT EXISTS public.race_ping_state (
    guild_id     BIGINT NOT NULL REFERENCES public.guilds(guild_id) ON DELETE CASCADE,
    channel_id   BIGINT NOT NULL,
    discord_id   BIGINT NOT NULL,
    node_key     TEXT NOT NULL,
    last_ping_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
    ping_count   INTEGER NOT NULL DEFAULT 1,
    PRIMARY KEY (channel_id, discord_id, node_key)
);

CREATE INDEX IF NOT EXISTS race_ping_state_channel_idx
    ON public.race_ping_state (guild_id, channel_id);

COMMENT ON TABLE public.race_ping_state IS
    'Last DYP ping per player per lap.node; caps each player at 2 pings per node.';

-- 5. Tenant RLS + grants -----------------------------------------------------
-- Same shape as the other guild-keyed tables: members read, staff write on a
-- server with an active plan. Policies are dropped first so this file is rerunnable.
ALTER TABLE public.race_state ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.race_sheets ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.race_ignores ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.race_ping_state ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS race_state_select ON public.race_state;
DROP POLICY IF EXISTS race_state_write ON public.race_state;
DROP POLICY IF EXISTS race_sheets_select ON public.race_sheets;
DROP POLICY IF EXISTS race_sheets_write ON public.race_sheets;
DROP POLICY IF EXISTS race_ignores_select ON public.race_ignores;
DROP POLICY IF EXISTS race_ignores_write ON public.race_ignores;
DROP POLICY IF EXISTS race_ping_state_select ON public.race_ping_state;
DROP POLICY IF EXISTS race_ping_state_write ON public.race_ping_state;

CREATE POLICY race_state_select ON public.race_state
    FOR SELECT TO authenticated
    USING (public.mla_can_access_guild(guild_id));
CREATE POLICY race_state_write ON public.race_state
    FOR ALL TO authenticated
    USING (public.mla_can_write_guild(guild_id))
    WITH CHECK (public.mla_can_write_guild(guild_id));

CREATE POLICY race_sheets_select ON public.race_sheets
    FOR SELECT TO authenticated
    USING (public.mla_can_access_guild(guild_id));
CREATE POLICY race_sheets_write ON public.race_sheets
    FOR ALL TO authenticated
    USING (public.mla_can_write_guild(guild_id))
    WITH CHECK (public.mla_can_write_guild(guild_id));

CREATE POLICY race_ignores_select ON public.race_ignores
    FOR SELECT TO authenticated
    USING (public.mla_can_access_guild(guild_id));
CREATE POLICY race_ignores_write ON public.race_ignores
    FOR ALL TO authenticated
    USING (public.mla_can_write_guild(guild_id))
    WITH CHECK (public.mla_can_write_guild(guild_id));

CREATE POLICY race_ping_state_select ON public.race_ping_state
    FOR SELECT TO authenticated
    USING (public.mla_can_access_guild(guild_id));
CREATE POLICY race_ping_state_write ON public.race_ping_state
    FOR ALL TO authenticated
    USING (public.mla_can_write_guild(guild_id))
    WITH CHECK (public.mla_can_write_guild(guild_id));

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE
    public.race_state,
    public.race_sheets,
    public.race_ignores,
    public.race_ping_state
    TO authenticated;

REVOKE ALL ON TABLE
    public.race_state,
    public.race_sheets,
    public.race_ignores,
    public.race_ping_state
    FROM anon;

-- 6. Team race channel + race role ------------------------------------------
-- A team may run its race in a separate channel with its own member role. Both are
-- optional: without them the bot falls back to the team's war channel and team role.
ALTER TABLE public.teams ADD COLUMN IF NOT EXISTS race_channel_id BIGINT;
ALTER TABLE public.teams ADD COLUMN IF NOT EXISTS race_role_id BIGINT;

CREATE UNIQUE INDEX IF NOT EXISTS teams_guild_race_channel_key
    ON public.teams (guild_id, race_channel_id)
    WHERE race_channel_id IS NOT NULL;

-- 7. Per-player ping requests (dashboard "Ping" on one player) ----------------
-- The bot drains this queue on its next tick and pings exactly that player, even
-- outside the normal wave interval or the player's quiet hours.
CREATE TABLE IF NOT EXISTS public.race_pings (
    id BIGSERIAL PRIMARY KEY,
    guild_id BIGINT NOT NULL REFERENCES public.guilds(guild_id) ON DELETE CASCADE,
    channel_id BIGINT NOT NULL,
    discord_id BIGINT NOT NULL,
    kind TEXT NOT NULL DEFAULT 'dyp',
    requested_by BIGINT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS race_pings_created_idx ON public.race_pings (created_at);

ALTER TABLE public.race_pings ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS race_pings_read ON public.race_pings;
CREATE POLICY race_pings_read ON public.race_pings FOR SELECT TO authenticated
    USING (public.mla_can_access_guild(guild_id));
DROP POLICY IF EXISTS race_pings_write ON public.race_pings;
CREATE POLICY race_pings_write ON public.race_pings FOR ALL TO authenticated
    USING (public.mla_can_write_guild(guild_id))
    WITH CHECK (public.mla_can_write_guild(guild_id));

GRANT SELECT, INSERT, DELETE ON public.race_pings TO authenticated;
REVOKE ALL ON public.race_pings FROM anon;

-- 8. Ledger ------------------------------------------------------------------
-- Record the migration for public.schema_version(); guarded so the file also
-- applies to a database without the ledger table.
DO $$
BEGIN
    IF to_regclass('public.schema_migrations') IS NOT NULL THEN
        INSERT INTO public.schema_migrations (version)
        VALUES ('2026-11-25-race-revival.sql')
        ON CONFLICT (version) DO NOTHING;
    END IF;
END $$;

-- PostgREST caches the schema; pick up the new tables immediately.
NOTIFY pgrst, 'reload schema';
