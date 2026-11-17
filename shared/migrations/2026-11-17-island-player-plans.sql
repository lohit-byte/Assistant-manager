-- =============================================================================
-- Migration: per-player island plans (DM-first Player Pass)
-- Date: 2026-11-17
-- Safe to run repeatedly. Run after `2026-11-16-player-modes.sql` (it owns
-- `island_events`, `player_passes` and the `current_discord_id()` helper).
--
-- WHY
--   The bot used to ping from operator-published `island_schedules` (one shared
--   plan per event). The individual product now lets each player pick a target
--   node on the island page; the dashboard computes the cheapest-gem plan for
--   that player and the bot pings from *their* steps. A re-plan after a missed
--   collection replaces the steps and bumps `revision`, which restarts the ping
--   dedupe (`sent_pings` keys are `<revision>:<seq>`).
--
-- WHAT
--   * `island_player_plans` — one row per (Discord user, event).
--   * `steps`               — JSON array of `{seq,node_index,node_label,kind,
--                             at_minutes,wait_minutes,gems,required,collected,
--                             remaining}`; `at_minutes` is measured from
--                             `plan_started_at`, not from the event start.
--   * `snapshot`            — the player's reported state when the plan was made
--                             (`current_index`, per-resource `collected`,
--                             `window_minutes`, `buffer_minutes`).
--   * `notified_revision`   — the last revision the bot DMed about, so a re-plan
--                             is announced exactly once.
-- =============================================================================

CREATE TABLE IF NOT EXISTS island_player_plans (
    id BIGSERIAL PRIMARY KEY,
    discord_id BIGINT NOT NULL,
    event_id BIGINT NOT NULL REFERENCES island_events(id) ON DELETE CASCADE,
    target_index INTEGER NOT NULL,
    current_index INTEGER NOT NULL DEFAULT 1,
    buffer_minutes INTEGER NOT NULL DEFAULT 0,
    plan_started_at TIMESTAMPTZ NOT NULL,
    steps JSONB NOT NULL,
    snapshot JSONB NOT NULL DEFAULT '{}'::jsonb,
    total_gems INTEGER,
    reachable BOOLEAN NOT NULL DEFAULT TRUE,
    revision INTEGER NOT NULL DEFAULT 1,
    pings_enabled BOOLEAN NOT NULL DEFAULT TRUE,
    sent_pings JSONB NOT NULL DEFAULT '[]'::jsonb,
    notified_revision INTEGER NOT NULL DEFAULT 0,
    last_error TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (discord_id, event_id)
);

CREATE INDEX IF NOT EXISTS island_player_plans_discord_idx
    ON island_player_plans (discord_id);

-- ------------------------------------------------------------------ security

ALTER TABLE island_player_plans ENABLE ROW LEVEL SECURITY;

-- A player reads and writes only their own plan; a platform operator can read
-- every plan (support). The bot uses the service role and bypasses RLS.
DROP POLICY IF EXISTS island_player_plans_self ON island_player_plans;
CREATE POLICY island_player_plans_self ON island_player_plans
    FOR ALL TO authenticated
    USING (is_player_admin() OR discord_id = current_discord_id())
    WITH CHECK (is_player_admin() OR discord_id = current_discord_id());

GRANT SELECT, INSERT, UPDATE, DELETE ON island_player_plans TO authenticated;
GRANT USAGE, SELECT ON SEQUENCE island_player_plans_id_seq TO authenticated;
