-- ============================================================================
-- Player modes: platform maze events, islands events/schedules, player passes.
-- Safe to run repeatedly. Run this file only on a live database; do NOT
-- re-run the full schema.sql until the guild-admin sync follow-up lands.
-- ============================================================================

CREATE TABLE IF NOT EXISTS player_admins (
    discord_id BIGINT PRIMARY KEY,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- A live database from before Player Passes still has the retired dashboard
-- `maze_events` shape (event_start/event_end/status/source/note), and
-- CREATE TABLE IF NOT EXISTS below would silently keep it — leaving the player
-- pages querying columns that do not exist. Reconcile it: drop only when it is
-- the old shape AND empty, otherwise stop so nobody loses real rows.
DO $$
BEGIN
    IF EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'maze_events' AND column_name = 'status'
    ) AND NOT EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'maze_events' AND column_name = 'published'
    ) THEN
        IF EXISTS (SELECT 1 FROM public.maze_events) THEN
            RAISE EXCEPTION
                'public.maze_events still has the retired shape and contains rows. Migrate those rows by hand before re-running this file.';
        END IF;
        DROP TABLE public.maze_events CASCADE;
        RAISE NOTICE 'dropped empty legacy public.maze_events (retired shape)';
    END IF;
END $$;

CREATE TABLE IF NOT EXISTS maze_events (
    id BIGSERIAL PRIMARY KEY,
    title TEXT NOT NULL,
    event_start TIMESTAMPTZ NOT NULL,
    event_end TIMESTAMPTZ NOT NULL,
    maze_type TEXT NOT NULL DEFAULT '7d' CHECK (maze_type IN ('7d','3d')),
    moments JSONB NOT NULL DEFAULT '[]'::jsonb,
    published BOOLEAN NOT NULL DEFAULT FALSE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS island_events (
    id BIGSERIAL PRIMARY KEY,
    slug TEXT NOT NULL UNIQUE,
    kind TEXT NOT NULL DEFAULT 'cells' CHECK (kind IN ('cells','vault','relics')),
    title TEXT NOT NULL,
    event_start TIMESTAMPTZ NOT NULL,
    event_end TIMESTAMPTZ NOT NULL,
    ladder JSONB NOT NULL,
    is_fixture BOOLEAN NOT NULL DEFAULT FALSE,
    published BOOLEAN NOT NULL DEFAULT FALSE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS island_schedules (
    id BIGSERIAL PRIMARY KEY,
    event_id BIGINT NOT NULL REFERENCES island_events(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    target_index INTEGER NOT NULL,
    buffer_hours INTEGER NOT NULL DEFAULT 0,
    shift_minutes INTEGER NOT NULL DEFAULT 0,
    steps JSONB NOT NULL,
    total_skip_gems INTEGER,
    revision INTEGER NOT NULL DEFAULT 1,
    published BOOLEAN NOT NULL DEFAULT FALSE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (event_id, name)
);

CREATE TABLE IF NOT EXISTS player_passes (
    id BIGSERIAL PRIMARY KEY,
    discord_id BIGINT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('player_monthly','player_yearly')),
    status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','expired','revoked')),
    source TEXT NOT NULL DEFAULT 'manual' CHECK (source IN ('manual','paddle','cashfree')),
    external_ref TEXT,
    external_customer_id TEXT,
    starts_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    expires_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS player_passes_external_ref
    ON player_passes (source, external_ref) WHERE external_ref IS NOT NULL;
CREATE INDEX IF NOT EXISTS player_passes_discord_idx ON player_passes (discord_id);

CREATE TABLE IF NOT EXISTS maze_subscriptions (
    id BIGSERIAL PRIMARY KEY,
    discord_id BIGINT NOT NULL,
    event_id BIGINT NOT NULL REFERENCES maze_events(id) ON DELETE CASCADE,
    alerts_enabled BOOLEAN NOT NULL DEFAULT TRUE,
    sent_moments JSONB NOT NULL DEFAULT '[]'::jsonb,
    last_error TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (discord_id, event_id)
);

CREATE TABLE IF NOT EXISTS island_subscriptions (
    id BIGSERIAL PRIMARY KEY,
    discord_id BIGINT NOT NULL,
    event_id BIGINT NOT NULL REFERENCES island_events(id) ON DELETE CASCADE,
    schedule_id BIGINT NOT NULL REFERENCES island_schedules(id) ON DELETE CASCADE,
    pings_enabled BOOLEAN NOT NULL DEFAULT TRUE,
    sent_pings JSONB NOT NULL DEFAULT '[]'::jsonb,
    last_error TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (discord_id, event_id)
);

-- ---------------------------------------------------------------- security

-- Immutable Discord identity for RLS. user_metadata.provider_id is writable
-- through supabase.auth.updateUser(), so it must never be an authz key.
CREATE OR REPLACE FUNCTION current_discord_id() RETURNS BIGINT
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
    SELECT NULLIF(i.identity_data ->> 'sub', '')::BIGINT
    FROM auth.identities i
    WHERE i.user_id = auth.uid()
      AND i.provider = 'discord'
    LIMIT 1;
$$;

CREATE OR REPLACE FUNCTION is_player_admin() RETURNS BOOLEAN
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
    SELECT COALESCE((
        SELECT EXISTS (
            SELECT 1 FROM player_admins
            WHERE discord_id = current_discord_id()
        )
    ), FALSE);
$$;

-- Exposed RPC so the dashboard can ask "am I an operator?" without reading
-- player_admins directly (that table has no policy on purpose).
CREATE OR REPLACE FUNCTION player_is_admin() RETURNS BOOLEAN
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
    SELECT is_player_admin();
$$;

GRANT EXECUTE ON FUNCTION player_is_admin() TO anon, authenticated;

ALTER TABLE player_admins        ENABLE ROW LEVEL SECURITY;
ALTER TABLE maze_events          ENABLE ROW LEVEL SECURITY;
ALTER TABLE island_events        ENABLE ROW LEVEL SECURITY;
ALTER TABLE island_schedules     ENABLE ROW LEVEL SECURITY;
ALTER TABLE player_passes        ENABLE ROW LEVEL SECURITY;
ALTER TABLE maze_subscriptions   ENABLE ROW LEVEL SECURITY;
ALTER TABLE island_subscriptions ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS maze_events_public_read ON maze_events;
CREATE POLICY maze_events_public_read ON maze_events
    FOR SELECT TO anon, authenticated USING (published OR is_player_admin());
DROP POLICY IF EXISTS maze_events_admin_write ON maze_events;
CREATE POLICY maze_events_admin_write ON maze_events
    FOR ALL TO authenticated USING (is_player_admin()) WITH CHECK (is_player_admin());

DROP POLICY IF EXISTS island_events_public_read ON island_events;
CREATE POLICY island_events_public_read ON island_events
    FOR SELECT TO anon, authenticated USING (published OR is_player_admin());
DROP POLICY IF EXISTS island_events_admin_write ON island_events;
CREATE POLICY island_events_admin_write ON island_events
    FOR ALL TO authenticated USING (is_player_admin()) WITH CHECK (is_player_admin());

DROP POLICY IF EXISTS island_schedules_public_read ON island_schedules;
CREATE POLICY island_schedules_public_read ON island_schedules
    FOR SELECT TO anon, authenticated USING (
        is_player_admin() OR (published AND EXISTS (
            SELECT 1 FROM island_events e WHERE e.id = event_id AND e.published
        ))
    );
DROP POLICY IF EXISTS island_schedules_admin_write ON island_schedules;
CREATE POLICY island_schedules_admin_write ON island_schedules
    FOR ALL TO authenticated USING (is_player_admin()) WITH CHECK (is_player_admin());

DROP POLICY IF EXISTS player_passes_self_read ON player_passes;
CREATE POLICY player_passes_self_read ON player_passes
    FOR SELECT TO authenticated USING (
        is_player_admin()
        OR discord_id = current_discord_id()
    );
DROP POLICY IF EXISTS player_passes_admin_write ON player_passes;
CREATE POLICY player_passes_admin_write ON player_passes
    FOR ALL TO authenticated USING (is_player_admin()) WITH CHECK (is_player_admin());

DROP POLICY IF EXISTS maze_subscriptions_self ON maze_subscriptions;
CREATE POLICY maze_subscriptions_self ON maze_subscriptions
    FOR ALL TO authenticated USING (
        is_player_admin()
        OR discord_id = current_discord_id()
    ) WITH CHECK (
        is_player_admin()
        OR discord_id = current_discord_id()
    );

DROP POLICY IF EXISTS island_subscriptions_self ON island_subscriptions;
CREATE POLICY island_subscriptions_self ON island_subscriptions
    FOR ALL TO authenticated USING (
        is_player_admin()
        OR discord_id = current_discord_id()
    ) WITH CHECK (
        is_player_admin()
        OR discord_id = current_discord_id()
    );

GRANT SELECT ON maze_events, island_events, island_schedules TO anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON maze_events, island_events, island_schedules,
    player_passes, maze_subscriptions, island_subscriptions TO authenticated;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO authenticated;

-- First operator (replace the id, run once):
-- INSERT INTO player_admins (discord_id) VALUES (123456789012345678) ON CONFLICT DO NOTHING;
