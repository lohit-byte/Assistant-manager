-- Monster Legends Assistant - database schema
-- This file mirrors the columns the bot and the dashboard actually use.
-- Run it on a fresh Supabase project; if you already have tables, apply the
-- -- ========== comments as migrations instead of re-creating tables.

-- 1. GUILDS TABLE (server configuration, subscription and multi-team limits)
CREATE TABLE guilds (
    guild_id BIGINT PRIMARY KEY,
    is_blacklisted BOOLEAN DEFAULT FALSE,
    premium_status TEXT DEFAULT 'trial', -- 'trial', 'premium', 'expired' (the free plan)
    trial_ends_at TIMESTAMP WITH TIME ZONE DEFAULT (NOW() + INTERVAL '14 days'),
    premium_ends_at TIMESTAMP WITH TIME ZONE, -- NULL = lifetime/manual premium
    max_teams INTEGER DEFAULT 1, -- war team channels allowed by the plan
    last_order_id TEXT, -- last processed payment order (webhook idempotency)
    last_renewal_ping INTEGER DEFAULT 0, -- 0 none, 3 three-day warning, 1 one-day warning, -1 expired
    required_attacks INTEGER DEFAULT 6, -- legacy; war_settings.attacks_required is authoritative

    -- Channel configurations
    war_channel_id BIGINT,
    maze_channel_id BIGINT,
    absence_channel_id BIGINT,

    -- Role configurations
    leader_role_id BIGINT,
    colead_role_id BIGINT,
    staff_role_id BIGINT,
    member_role_id BIGINT,

    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    name TEXT, -- Discord server name, mirrored by the bot (dashboard server picker)
    icon TEXT, -- Discord icon hash, mirrored by the bot
    owner_discord_id BIGINT -- Discord guild owner id, mirrored by the bot; Discord is the truth
);

-- 2. USERS TABLE (per-player blacklists)
CREATE TABLE users (
    discord_id BIGINT PRIMARY KEY,
    is_blacklisted BOOLEAN DEFAULT FALSE,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

-- 3. ALIASES TABLE (in-game name -> Discord user, used to avoid accidental pings)
CREATE TABLE aliases (
    id BIGSERIAL PRIMARY KEY,
    guild_id BIGINT REFERENCES guilds(guild_id) ON DELETE CASCADE,
    discord_id BIGINT REFERENCES users(discord_id) ON DELETE CASCADE,
    alias_name TEXT NOT NULL,
    managed_by TEXT NOT NULL DEFAULT 'auto'
        CHECK (managed_by IN ('auto', 'staff')),
    UNIQUE(guild_id, alias_name)
);

-- 4. WARNINGS TABLE (persistent warning list + war punishments)
-- A war end forwards every alias still on its missing list as status='pending'
-- (source='war_end'); staff issue the warning from the dashboard, the bot posts
-- the ping and the row becomes status='warned' (warned_at set). Manual warnings
-- recorded from the dashboard/Discord are inserted already 'warned' with
-- channel_id/war_start NULL, so several manual warnings per player stay allowed.
CREATE TABLE warnings (
    id BIGSERIAL PRIMARY KEY,
    guild_id BIGINT REFERENCES guilds(guild_id) ON DELETE CASCADE,
    discord_id BIGINT REFERENCES users(discord_id) ON DELETE CASCADE,
    reason TEXT,
    issued_by BIGINT, -- Discord ID of the staff member
    status TEXT DEFAULT 'warned', -- 'pending' (war-end forward) | 'warned' (issued) | 'cleared' (overturned)
    source TEXT DEFAULT 'manual', -- 'manual' | 'war_end'
    channel_id BIGINT, -- war channel the warning ping goes to
    war_start TIMESTAMP WITH TIME ZONE, -- the war that produced the row
    alias_name TEXT, -- alias snapshot used by the ping
    attacks INTEGER,
    required INTEGER,
    warned_at TIMESTAMP WITH TIME ZONE,
    cleared_at TIMESTAMP WITH TIME ZONE, -- staff overturning the warning
    cleared_by BIGINT, -- discord id of that staff member
    cleared_reason TEXT, -- why (e.g. 'Attacked in game, never reported')
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);
CREATE UNIQUE INDEX warnings_war_player_key
    ON warnings (guild_id, channel_id, war_start, discord_id);
CREATE INDEX warnings_guild_status_idx ON warnings (guild_id, status, created_at DESC);

-- 5. WAR SETTINGS TABLE (per-server attack rules)
CREATE TABLE war_settings (
    guild_id BIGINT PRIMARY KEY REFERENCES guilds(guild_id) ON DELETE CASCADE,
    attacks_required INTEGER DEFAULT 6,
    exempt_absent BOOLEAN DEFAULT TRUE
);

-- 6. WARS TABLE (one active war per war channel; a server can have several teams)
CREATE TABLE wars (
    channel_id BIGINT PRIMARY KEY, -- unique per war/team channel
    guild_id BIGINT REFERENCES guilds(guild_id) ON DELETE CASCADE,
    war_start TIMESTAMP WITH TIME ZONE,
    phase TEXT, -- 'defence' or 'attack' (then 'ended')
    missing_list JSONB DEFAULT '[]'::jsonb, -- [{ "name": "sam" }]; id is optional when known
    missing_excluded JSONB DEFAULT '[]'::jsonb, -- players staff removed; auto-sync keeps them out
    absent_list JSONB DEFAULT '[]'::jsonb, -- excused: [{"name","id","start","end","message_id"}]; no dates = manual !war absent add, always excused
    attack_counts JSONB DEFAULT '{}'::jsonb, -- { "sam": 6 }
    status_message_id BIGINT, -- live war board message; NULL = auto-create, -1 = stopped by staff
    sent_pings JSONB DEFAULT '[]'::jsonb, -- reminder keys already sent, e.g. ["hours_12"]
    team_role_id BIGINT, -- role pinged by announcements in this team's war channel
    is_active BOOLEAN DEFAULT TRUE
);

-- 7. MAZE EVENTS TABLE (the shared maze: one row per event, not per server)
-- The in-game monthly calendar predicts it, the first staff member who sees the
-- maze countdown confirms or corrects it, and every server's discount pings are
-- derived from this one row.  event_start/event_end are the maze open/close
-- times; the discount windows are fixed offsets from event_start.
CREATE TABLE maze_events (
    id BIGSERIAL PRIMARY KEY,
    event_start TIMESTAMP WITH TIME ZONE NOT NULL,
    event_end TIMESTAMP WITH TIME ZONE NOT NULL,
    maze_type TEXT NOT NULL DEFAULT '7d',
    status TEXT NOT NULL DEFAULT 'scheduled', -- 'scheduled' (predicted) | 'confirmed' | 'cancelled'
    source TEXT NOT NULL DEFAULT 'calendar', -- 'calendar' | 'report'
    confirmed_by_guild BIGINT, -- server whose staff reported the in-game countdown
    confirmed_by_user BIGINT, -- staff member who reported it
    note TEXT,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);
CREATE UNIQUE INDEX maze_events_start_key ON maze_events (event_start);

-- 9b. MAZE SCHEDULES TABLE (per-server subscription to the shared maze)
-- One row per server that wants maze alerts.  event_start/event_end/maze_type
-- and discount_schedule are legacy columns from the per-server schedule model;
-- the bot and dashboard read the shared maze_events row instead.
CREATE TABLE maze_schedules (
    id BIGSERIAL PRIMARY KEY,
    guild_id BIGINT UNIQUE REFERENCES guilds(guild_id) ON DELETE CASCADE,
    event_start TIMESTAMP WITH TIME ZONE, -- legacy, unused
    event_end TIMESTAMP WITH TIME ZONE, -- legacy, unused
    maze_type TEXT DEFAULT '7d', -- legacy, unused
    channel_id BIGINT, -- channel the discount pings are sent to
    discount_schedule JSONB, -- legacy, unused
    ping_enabled_global BOOLEAN DEFAULT TRUE,
    ping_mention TEXT DEFAULT 'here', -- 'here', 'everyone', 'role', 'none'
    ping_role_id BIGINT, -- role pinged when ping_mention = 'role'
    sent_pings JSONB DEFAULT '[]'::jsonb -- discount keys already announced (restart dedupe)
);

-- 9c. MAZE SETTINGS (one row). windows = the editable discount ladder, NULL = built-in table.
-- The built-in ladder lives in bot/maze_timing.py and dashboard/lib/constants.ts; staff can
-- replace it from Discord (`!maze windows set ...`) or the dashboard when the game changes it.
CREATE TABLE maze_settings (
    id INTEGER PRIMARY KEY DEFAULT 1 CHECK (id = 1),
    windows JSONB, -- [[start_hour, end_hour, "50%"], ...], NULL = built-in
    updated_by BIGINT,
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);
INSERT INTO maze_settings (id) VALUES (1) ON CONFLICT (id) DO NOTHING;

-- 9d. MAZE PINGS (manual "ping now" requests from the dashboard; the bot drains the queue).
CREATE TABLE maze_pings (
    id BIGSERIAL PRIMARY KEY,
    guild_id BIGINT NOT NULL REFERENCES guilds(guild_id) ON DELETE CASCADE,
    percent TEXT NOT NULL,
    requested_by BIGINT,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);
CREATE INDEX maze_pings_pending_idx ON maze_pings (created_at);

-- 9e. WAR PINGS (dashboard "send warning ping" requests; the bot drains the queue and
-- posts one warning in the team war channel that mentions only that player).
CREATE TABLE war_pings (
    id BIGSERIAL PRIMARY KEY,
    guild_id BIGINT NOT NULL REFERENCES guilds(guild_id) ON DELETE CASCADE,
    channel_id BIGINT NOT NULL,
    discord_id BIGINT NOT NULL REFERENCES users(discord_id) ON DELETE CASCADE,
    alias_name TEXT,
    attacks INTEGER,
    required INTEGER,
    reason TEXT,
    war_start TIMESTAMP WITH TIME ZONE, -- the war the warning belongs to (lets the ping post after it ends)
    requested_by BIGINT,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);
CREATE INDEX war_pings_created_idx ON war_pings (created_at);

-- 8b. GUILD MEMBERS (who may read a server's dashboard rows)
-- One row per (server, Discord user). Filled by the bot with the service role
-- (it knows who is in a server) and by the dashboard's /api/guild/sync route for
-- the caller. The browser never writes this table; the RLS helpers read it.
CREATE TABLE guild_members (
    guild_id BIGINT NOT NULL REFERENCES guilds(guild_id) ON DELETE CASCADE,
    discord_id BIGINT NOT NULL,
    is_staff BOOLEAN NOT NULL DEFAULT FALSE, -- Administrator / Manage Server / configured staff role
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    PRIMARY KEY (guild_id, discord_id)
);
CREATE INDEX guild_members_discord_idx ON guild_members (discord_id);

-- 8b. GUILD STAFF (owner-appointed staff with per-feature checkboxes)
-- One row per appointed staff member. Written only by the service role (dashboard
-- route / SQL editor); the browser can read the appointees of a server it staffs.
-- tier: admin / helper / staff. features: subset of war, race, maze, aliases,
-- teams, server_setup. The server owner (guilds.owner_discord_id), Discord
-- Administrator / Manage Server and platform operators always count as staff.
CREATE TABLE guild_staff (
    id BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
    guild_id BIGINT NOT NULL REFERENCES guilds(guild_id) ON DELETE CASCADE,
    discord_id BIGINT NOT NULL,
    tier TEXT NOT NULL CHECK (tier IN ('admin', 'helper', 'staff')),
    features TEXT[] NOT NULL DEFAULT '{}'
        CHECK (features <@ ARRAY['war', 'race', 'maze', 'aliases', 'teams', 'server_setup']::TEXT[]),
    appointed_by BIGINT,
    appointed_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
    UNIQUE (guild_id, discord_id)
);
CREATE INDEX guild_staff_discord_idx ON guild_staff (discord_id);

-- 8b. PENDING CHANGES (owner approval queue for sensitive actions)
-- Staff/team-lead actions insert one row instead of applying; the bot DMs the
-- server owner Accept/Reject and applies only after Accept (48 h expiry). The
-- rows are the audit trail the owner reads. Writes are service-role only;
-- browsers can SELECT the rows of a server they own (policy in migrations).
CREATE TABLE pending_changes (
    id BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
    guild_id BIGINT NOT NULL REFERENCES guilds(guild_id) ON DELETE CASCADE,
    actor_discord_id BIGINT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN (
        'delete_team', 'roster_wipe', 'remove_staff', 'alias_bulk',
        'reset_war_attacks', 'change_plan', 'change_channels', 'team_mass'
    )),
    payload JSONB NOT NULL DEFAULT '{}'::JSONB,
    summary TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending', 'approved', 'rejected', 'expired', 'failed')),
    created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
    notified_at TIMESTAMP WITH TIME ZONE,
    decided_at TIMESTAMP WITH TIME ZONE,
    decided_by BIGINT,
    applied_at TIMESTAMP WITH TIME ZONE,
    error TEXT
);
CREATE INDEX pending_changes_guild_status_idx
    ON pending_changes (guild_id, status, created_at DESC);

-- 8c. PROCESSED ORDERS (payment webhook idempotency)
-- One row per provider order/transaction id. The payment webhooks insert here
-- with the service role before granting anything, so a captured delivery that is
-- re-sent after another order cannot extend a subscription a second time.
CREATE TABLE processed_orders (
    provider TEXT NOT NULL,        -- 'cashfree' | 'paddle'
    order_id TEXT NOT NULL,
    guild_id BIGINT,
    discord_id BIGINT,
    amount NUMERIC,
    currency TEXT,
    processed_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    PRIMARY KEY (provider, order_id)
);

-- 8. PLAYER PING PREFERENCES (players choose channel @here, DM alerts, or off)
CREATE TABLE player_ping_settings (
    guild_id BIGINT REFERENCES guilds(guild_id) ON DELETE CASCADE,
    discord_id BIGINT REFERENCES users(discord_id) ON DELETE CASCADE,
    maze_pings_enabled BOOLEAN DEFAULT TRUE, -- legacy mirror of maze_alert_mode != 'off'
    maze_alert_mode TEXT DEFAULT 'here', -- 'here' (channel @here), 'dm', 'off'
    PRIMARY KEY (guild_id, discord_id)
);

-- ============================================================================
-- MIGRATIONS for existing databases (safe to run repeatedly)
-- ============================================================================
-- Guild-level staff roles and channels. These exist in the fresh-install CREATE
-- above but older projects can miss the role columns; the bot now reads all
-- three staff roles from the Server setup page, so make the columns explicit.
ALTER TABLE guilds ADD COLUMN IF NOT EXISTS leader_role_id BIGINT;
ALTER TABLE guilds ADD COLUMN IF NOT EXISTS colead_role_id BIGINT;
ALTER TABLE guilds ADD COLUMN IF NOT EXISTS staff_role_id BIGINT;
ALTER TABLE guilds ADD COLUMN IF NOT EXISTS member_role_id BIGINT;
ALTER TABLE guilds ADD COLUMN IF NOT EXISTS owner_discord_id BIGINT;
ALTER TABLE guilds ADD COLUMN IF NOT EXISTS maze_channel_id BIGINT;
ALTER TABLE guilds ADD COLUMN IF NOT EXISTS absence_channel_id BIGINT;

ALTER TABLE wars ADD COLUMN IF NOT EXISTS sent_pings JSONB DEFAULT '[]'::jsonb;
ALTER TABLE wars ADD COLUMN IF NOT EXISTS team_role_id BIGINT;
ALTER TABLE wars ADD COLUMN IF NOT EXISTS name TEXT;
ALTER TABLE wars ADD COLUMN IF NOT EXISTS name_war_start TIMESTAMP WITH TIME ZONE;
ALTER TABLE wars ADD COLUMN IF NOT EXISTS war_end TIMESTAMP WITH TIME ZONE;
ALTER TABLE maze_schedules ADD COLUMN IF NOT EXISTS ping_mention TEXT DEFAULT 'here';
ALTER TABLE maze_schedules ADD COLUMN IF NOT EXISTS ping_role_id BIGINT;
ALTER TABLE maze_schedules ADD COLUMN IF NOT EXISTS sent_pings JSONB DEFAULT '[]'::jsonb;
ALTER TABLE team_captains ADD COLUMN IF NOT EXISTS slot TEXT NOT NULL DEFAULT 'co_lead';

-- MIGRATION 2026-11 (maze): one shared maze event for every server.
-- Before this, each server stored its own maze schedule and had to run
-- `!maze start` itself.  Now the shared row is the truth and maze_schedules is
-- only the per-server alert subscription, so the two legacy time columns above
-- are no longer read (kept so an older bot build can still start).
CREATE TABLE IF NOT EXISTS maze_events (
    id BIGSERIAL PRIMARY KEY,
    event_start TIMESTAMP WITH TIME ZONE NOT NULL,
    event_end TIMESTAMP WITH TIME ZONE NOT NULL,
    maze_type TEXT NOT NULL DEFAULT '7d',
    status TEXT NOT NULL DEFAULT 'scheduled',
    source TEXT NOT NULL DEFAULT 'calendar',
    confirmed_by_guild BIGINT,
    confirmed_by_user BIGINT,
    note TEXT,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS maze_events_start_key ON maze_events (event_start);

CREATE TABLE IF NOT EXISTS maze_settings (
    id INTEGER PRIMARY KEY DEFAULT 1 CHECK (id = 1),
    windows JSONB,
    updated_by BIGINT,
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);
INSERT INTO maze_settings (id) VALUES (1) ON CONFLICT (id) DO NOTHING;

CREATE TABLE IF NOT EXISTS maze_pings (
    id BIGSERIAL PRIMARY KEY,
    guild_id BIGINT NOT NULL REFERENCES guilds(guild_id) ON DELETE CASCADE,
    percent TEXT NOT NULL,
    requested_by BIGINT,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS maze_pings_pending_idx ON maze_pings (created_at);

-- MIGRATION 2026-11 (war warnings): the dashboard's "send warning ping" queue.
-- Same lifecycle as maze_pings: the dashboard inserts a row, the bot posts the
-- warning in the team war channel and deletes the row.
CREATE TABLE IF NOT EXISTS war_pings (
    id BIGSERIAL PRIMARY KEY,
    guild_id BIGINT NOT NULL REFERENCES guilds(guild_id) ON DELETE CASCADE,
    channel_id BIGINT NOT NULL,
    discord_id BIGINT NOT NULL REFERENCES users(discord_id) ON DELETE CASCADE,
    alias_name TEXT,
    attacks INTEGER,
    required INTEGER,
    reason TEXT,
    war_start TIMESTAMP WITH TIME ZONE, -- the war the warning belongs to (lets the ping post after it ends)
    requested_by BIGINT,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS war_pings_created_idx ON war_pings (created_at);

-- MIGRATION 2026-11-18 (persistent warning list): a war end forwards its final
-- missing list into `warnings` as status='pending'; the dashboard's War page
-- shows the table and staff issue the ping. `wars.missing_excluded` stops the
-- bot's auto-sync from re-adding entries staff removed by hand.
-- Run once in the Supabase SQL editor; the whole block is idempotent.
ALTER TABLE warnings ADD COLUMN IF NOT EXISTS status TEXT DEFAULT 'warned';
ALTER TABLE warnings ADD COLUMN IF NOT EXISTS source TEXT DEFAULT 'manual';
ALTER TABLE warnings ADD COLUMN IF NOT EXISTS channel_id BIGINT;
ALTER TABLE warnings ADD COLUMN IF NOT EXISTS war_start TIMESTAMP WITH TIME ZONE;
ALTER TABLE warnings ADD COLUMN IF NOT EXISTS alias_name TEXT;
ALTER TABLE warnings ADD COLUMN IF NOT EXISTS attacks INTEGER;
ALTER TABLE warnings ADD COLUMN IF NOT EXISTS required INTEGER;
ALTER TABLE warnings ADD COLUMN IF NOT EXISTS warned_at TIMESTAMP WITH TIME ZONE;
UPDATE warnings SET status = 'warned' WHERE status IS NULL;
UPDATE warnings SET source = 'manual' WHERE source IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS warnings_war_player_key
    ON warnings (guild_id, channel_id, war_start, discord_id);
CREATE INDEX IF NOT EXISTS warnings_guild_status_idx
    ON warnings (guild_id, status, created_at DESC);
ALTER TABLE war_pings ADD COLUMN IF NOT EXISTS war_start TIMESTAMP WITH TIME ZONE;
ALTER TABLE wars ADD COLUMN IF NOT EXISTS missing_excluded JSONB DEFAULT '[]'::jsonb;

ALTER TABLE player_ping_settings ADD COLUMN IF NOT EXISTS maze_alert_mode TEXT DEFAULT 'here';
UPDATE player_ping_settings
   SET maze_alert_mode = 'off'
 WHERE maze_pings_enabled = FALSE AND maze_alert_mode = 'here';

-- ----------------------------------------------------------------------------
-- MIGRATION 2026-11: teams, team captains and the war attack log.
-- Existing servers keep working without this block; running it enables the
-- one-stop team setup, captains, the "I attacked" button and the activity rating.
-- Every statement is idempotent, so the whole block can be re-run.
-- ----------------------------------------------------------------------------

-- Teams: a team owns one war channel and its captains.
CREATE TABLE IF NOT EXISTS teams (
    id BIGSERIAL PRIMARY KEY,
    guild_id BIGINT REFERENCES guilds(guild_id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    war_channel_id BIGINT,
    team_role_id BIGINT, -- role pinged by this team's war announcements (synced to wars.team_role_id)
    attacks_required INTEGER, -- NULL = inherit war_settings.attacks_required
    exempt_absent BOOLEAN, -- NULL = inherit war_settings.exempt_absent
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    UNIQUE (guild_id, name)
);
ALTER TABLE teams ADD COLUMN IF NOT EXISTS attacks_required INTEGER;
ALTER TABLE teams ADD COLUMN IF NOT EXISTS exempt_absent BOOLEAN;
CREATE UNIQUE INDEX IF NOT EXISTS teams_guild_war_channel_key
    ON teams (guild_id, war_channel_id) WHERE war_channel_id IS NOT NULL;

-- Team roster: which players belong to which team. A player can be on one team
-- per server; the bot moves them when they are added to another team. The roster
-- is what `!war missing add` and the 12h reminder validate against, so a player
-- who left a team stops being treated as an active member of it.
CREATE TABLE IF NOT EXISTS team_players (
    id BIGSERIAL PRIMARY KEY,
    team_id BIGINT REFERENCES teams(id) ON DELETE CASCADE,
    discord_id BIGINT REFERENCES users(discord_id) ON DELETE CASCADE,
    joined_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    UNIQUE (team_id, discord_id)
);
CREATE INDEX IF NOT EXISTS team_players_team_idx ON team_players (team_id);

-- Team captains: a captain is staff for their team channels only.
CREATE TABLE IF NOT EXISTS team_captains (
    team_id BIGINT REFERENCES teams(id) ON DELETE CASCADE,
    discord_id BIGINT REFERENCES users(discord_id) ON DELETE CASCADE,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    slot TEXT NOT NULL DEFAULT 'co_lead'
        CHECK (slot IN ('lead', 'co_lead', 'helper')),
    PRIMARY KEY (team_id, discord_id)
);
CREATE UNIQUE INDEX team_captains_one_lead_per_team
    ON team_captains (team_id) WHERE slot = 'lead';
CREATE UNIQUE INDEX team_captains_one_helper_per_team
    ON team_captains (team_id) WHERE slot = 'helper';

-- War logs: one row per attack report (button = +1, text = delta, staff = correction, undo = negative).
CREATE TABLE IF NOT EXISTS war_logs (
    id BIGSERIAL PRIMARY KEY,
    guild_id BIGINT REFERENCES guilds(guild_id) ON DELETE CASCADE,
    channel_id BIGINT NOT NULL,
    war_start TIMESTAMP WITH TIME ZONE,
    discord_id BIGINT,
    player_name TEXT,
    attacks INTEGER NOT NULL DEFAULT 1, -- signed delta
    source TEXT DEFAULT 'self',         -- 'self' | 'staff' | 'undo'
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS war_logs_channel_idx ON war_logs (channel_id, created_at DESC);
CREATE INDEX IF NOT EXISTS war_logs_guild_idx ON war_logs (guild_id, created_at DESC);

-- ----------------------------------------------------------------------------
-- SECURITY (RLS) IS NOT DEFINED IN THIS FILE.
--
-- The dashboard tables are created with RLS *enabled and no policies*, which is
-- deny-all for the browser: a project that stops after this file is locked, not
-- open. The policies themselves live in one place — `shared/migrations/` applied
-- in filename order. `2026-11-17-tenant-rls.sql` is the current policy set:
-- tenant-scoped reads/writes via `guild_members`, operator-only shared maze
-- writes, and `processed_orders` for webhook idempotency.
--
-- Enabling RLS here (with no policy) means the old permissive `USING (true)`
-- blocks can never be reintroduced by skipping a migration.
-- ----------------------------------------------------------------------------
ALTER TABLE guilds ENABLE ROW LEVEL SECURITY;
ALTER TABLE users ENABLE ROW LEVEL SECURITY;
ALTER TABLE aliases ENABLE ROW LEVEL SECURITY;
ALTER TABLE warnings ENABLE ROW LEVEL SECURITY;
ALTER TABLE war_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE wars ENABLE ROW LEVEL SECURITY;
ALTER TABLE maze_schedules ENABLE ROW LEVEL SECURITY;
ALTER TABLE maze_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE maze_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE maze_pings ENABLE ROW LEVEL SECURITY;
ALTER TABLE war_pings ENABLE ROW LEVEL SECURITY;
ALTER TABLE player_ping_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE teams ENABLE ROW LEVEL SECURITY;
ALTER TABLE team_captains ENABLE ROW LEVEL SECURITY;
ALTER TABLE team_players ENABLE ROW LEVEL SECURITY;
ALTER TABLE war_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE guild_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE guild_staff ENABLE ROW LEVEL SECURITY;
ALTER TABLE pending_changes ENABLE ROW LEVEL SECURITY;
ALTER TABLE processed_orders ENABLE ROW LEVEL SECURITY;

-- The legacy single-team channel column (guilds.war_channel_id) is no
-- longer used by the bot; teams own the war channel now. maze_channel_id and the
-- leader / helper (co-lead) / staff role ids stay guild-level and are edited from the
-- dashboard's Server setup page.

-- ----------------------------------------------------------------------------
-- MIGRATION 2026-12: plan tiers, unlimited Elite, locked subscription columns.
-- Run the whole block in the Supabase SQL editor. Idempotent; safe to re-run.
-- ----------------------------------------------------------------------------
ALTER TABLE guilds ADD COLUMN IF NOT EXISTS plan TEXT; -- 'starter_monthly' | 'pro_monthly' | 'elite_yearly'

-- Backfill legacy paid guilds from the old team cap (99 was Elite).
UPDATE guilds
   SET plan = CASE
         WHEN max_teams IS NULL OR max_teams <= 1 THEN 'starter_monthly'
         WHEN max_teams <= 3 THEN 'pro_monthly'
         ELSE 'elite_yearly'
       END
 WHERE plan IS NULL AND premium_status = 'premium';

-- Elite is sold as unlimited teams. 1e6 is the numeric sentinel the bot and dashboard read.
UPDATE guilds
   SET max_teams = 1000000
 WHERE plan = 'elite_yearly' AND (max_teams IS NULL OR max_teams < 1000000);

-- Subscription columns are written only by the service role (webhooks, bot, SQL
-- editor); the dashboard keeps saving its server-config columns from the browser.
-- Both the column-level grants and the RLS policies live in
-- shared/migrations/2026-11-17-tenant-rls.sql (single source of truth).


-- ----------------------------------------------------------------------------
-- MIGRATION 2026-11-25: bot heartbeat, warning delivery trace, reset audit.
-- Source of truth: shared/migrations/2026-11-25-heartbeat-and-warning-trace.sql
-- Idempotent; safe to re-run.
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.bot_heartbeat (
    id           INTEGER PRIMARY KEY DEFAULT 1,
    last_seen_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
    started_at   TIMESTAMP WITH TIME ZONE,
    commit_sha   TEXT,
    guild_count  INTEGER,
    detail       JSONB,
    CONSTRAINT bot_heartbeat_singleton CHECK (id = 1)
);
ALTER TABLE public.bot_heartbeat ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.bot_heartbeat FROM anon, authenticated;

ALTER TABLE public.warnings ADD COLUMN IF NOT EXISTS ping_status TEXT;
ALTER TABLE public.warnings ADD COLUMN IF NOT EXISTS ping_status_reason TEXT;
ALTER TABLE public.warnings ADD COLUMN IF NOT EXISTS pinged_at TIMESTAMP WITH TIME ZONE;
ALTER TABLE public.war_pings
    ADD COLUMN IF NOT EXISTS warning_id BIGINT REFERENCES public.warnings(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS war_pings_warning_idx ON public.war_pings (warning_id);

-- The dashboard may append staff-sourced audit rows (attack reset, corrections).
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_policies
        WHERE schemaname = 'public' AND tablename = 'war_logs' AND policyname = 'war_logs_insert'
    ) THEN
        CREATE POLICY war_logs_insert ON public.war_logs
            FOR INSERT TO authenticated
            WITH CHECK (public.mla_can_write_guild(guild_id) AND source = 'staff');
    END IF;
END $$;

-- The atomic issue/retry RPCs (public.issue_warning, public.retry_warning_ping)
-- live only in the migration file named above; run it to install them.


-- ============================================================================
-- MIGRATION 2026-11-25 (workflow completion): persistent staff undo, player-pass
-- expiry reminders, per-server time zone, and the schema-migration ledger.
-- Mirrored in shared/migrations/2026-11-25-workflow-completion.sql.
-- ============================================================================
ALTER TABLE public.war_logs ADD COLUMN IF NOT EXISTS message_id BIGINT;
CREATE INDEX IF NOT EXISTS war_logs_message_idx
    ON public.war_logs (message_id) WHERE message_id IS NOT NULL;

ALTER TABLE public.player_passes ADD COLUMN IF NOT EXISTS reminded_at TIMESTAMPTZ;

ALTER TABLE public.guilds ADD COLUMN IF NOT EXISTS timezone TEXT;

CREATE TABLE IF NOT EXISTS public.schema_migrations (
    version    TEXT PRIMARY KEY,
    applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
INSERT INTO public.schema_migrations (version) VALUES
    ('2026-11-11-guild-roles-and-channels.sql'),
    ('2026-11-16-lock-writes-without-premium.sql'),
    ('2026-11-16-player-modes.sql'),
    ('2026-11-16-remove-race.sql'),
    ('2026-11-16-war-warning-pings.sql'),
    ('2026-11-17-island-player-plans.sql'),
    ('2026-11-17-tenant-rls.sql'),
    ('2026-11-18-war-warning-list.sql'),
    ('2026-11-19-retire-race-tables.sql'),
    ('2026-11-21-revoke-public-execute.sql'),
    ('2026-11-25-heartbeat-and-warning-trace.sql'),
    ('2026-11-25-player-pass-stacking.sql'),
    ('2026-12-03T18-30-guild-display.sql')
ON CONFLICT (version) DO NOTHING;

CREATE OR REPLACE FUNCTION public.schema_version()
RETURNS TEXT
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
    SELECT version FROM public.schema_migrations ORDER BY version DESC LIMIT 1;
$$;
REVOKE ALL ON FUNCTION public.schema_version() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.schema_version() TO service_role;

ALTER TABLE public.schema_migrations ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.schema_migrations FROM anon, authenticated;

-- 10. ATOMIC MANUAL WARNING PING ---------------------------------------------
-- The War page bell records the warning and queues its ping in one transaction.
-- Kept in sync with shared/migrations/2026-11-25T09-50-atomic-warning-ping.sql.
CREATE OR REPLACE FUNCTION public.issue_manual_warning(
    p_guild_id BIGINT,
    p_channel_id BIGINT,
    p_war_start TIMESTAMP WITH TIME ZONE,
    p_discord_id BIGINT,
    p_alias_name TEXT,
    p_attacks INTEGER,
    p_required INTEGER,
    p_reason TEXT,
    p_requested_by BIGINT DEFAULT NULL
) RETURNS BIGINT
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
    w public.warnings%ROWTYPE;
    ping_id BIGINT;
    clean_reason TEXT;
BEGIN
    IF p_channel_id IS NULL OR p_war_start IS NULL THEN
        RAISE EXCEPTION 'warning needs a war channel and start'
            USING ERRCODE = '22023', HINT = 'missing_war';
    END IF;

    SELECT * INTO w
      FROM public.warnings
     WHERE guild_id = p_guild_id
       AND channel_id = p_channel_id
       AND war_start = p_war_start
       AND discord_id = p_discord_id
       FOR UPDATE;

    IF w.id IS NOT NULL AND COALESCE(w.ping_status, '') IN ('queued', 'sent') THEN
        RAISE EXCEPTION 'warning % was already issued', w.id
            USING ERRCODE = 'P0002', HINT = 'already_issued';
    END IF;

    clean_reason := NULLIF(BTRIM(COALESCE(p_reason, '')), '');

    IF w.id IS NULL THEN
        INSERT INTO public.warnings (
            guild_id, discord_id, reason, issued_by, status, source,
            channel_id, war_start, alias_name, attacks, required, warned_at
        ) VALUES (
            p_guild_id, p_discord_id,
            COALESCE(clean_reason, 'No reason provided'),
            p_requested_by, 'warned', 'manual',
            p_channel_id, p_war_start,
            COALESCE(p_alias_name, ''), COALESCE(p_attacks, 0), p_required, NOW()
        ) RETURNING * INTO w;
    ELSE
        UPDATE public.warnings
           SET reason = COALESCE(clean_reason, reason, 'No reason provided'),
               issued_by = COALESCE(p_requested_by, issued_by),
               status = 'warned',
               source = 'manual',
               alias_name = COALESCE(p_alias_name, alias_name),
               attacks = COALESCE(p_attacks, attacks, 0),
               required = COALESCE(p_required, required),
               warned_at = COALESCE(warned_at, NOW())
         WHERE id = w.id
        RETURNING * INTO w;
    END IF;

    INSERT INTO public.war_pings (
        guild_id, channel_id, war_start, discord_id, alias_name,
        attacks, required, reason, requested_by, warning_id
    ) VALUES (
        w.guild_id, w.channel_id, w.war_start, w.discord_id, COALESCE(w.alias_name, ''),
        COALESCE(w.attacks, 0), w.required,
        COALESCE(NULLIF(BTRIM(w.reason), ''),
                 FORMAT('Warning ping — %s/%s attacks reported',
                        COALESCE(w.attacks, 0), COALESCE(w.required, w.attacks, 0))),
        p_requested_by, w.id
    ) RETURNING id INTO ping_id;

    UPDATE public.warnings
       SET ping_status = 'queued',
           ping_status_reason = NULL,
           pinged_at = NULL
     WHERE id = w.id;

    RETURN ping_id;
END $$;

REVOKE ALL ON FUNCTION public.issue_manual_warning(
    BIGINT, BIGINT, TIMESTAMP WITH TIME ZONE, BIGINT, TEXT, INTEGER, INTEGER, TEXT, BIGINT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.issue_manual_warning(
    BIGINT, BIGINT, TIMESTAMP WITH TIME ZONE, BIGINT, TEXT, INTEGER, INTEGER, TEXT, BIGINT) TO authenticated;

-- ============================================================================
-- MIGRATION 2026-11-25 (player-pass stacking): one active paid Player Pass per
-- player. A purchase made before the current pass ends stacks by value-proration
-- (see dashboard/lib/stacking.ts); concurrent grants retry against this index.
-- Mirrored in shared/migrations/2026-11-25-player-pass-stacking.sql.
-- ============================================================================
WITH active_paid AS (
    SELECT id,
           discord_id,
           expires_at,
           ROW_NUMBER() OVER (
               PARTITION BY discord_id
               ORDER BY (kind = 'player_yearly') DESC,
                        COALESCE(expires_at, 'infinity'::timestamptz) DESC,
                        id DESC
           ) AS rank
      FROM public.player_passes
     WHERE status = 'active'
       AND kind IN ('player_monthly', 'player_yearly')
       AND (external_ref IS NULL OR external_ref NOT LIKE 'trial:%')
       AND discord_id NOT IN (
           SELECT l.discord_id FROM public.player_passes l
            WHERE l.status = 'active'
              AND l.kind IN ('player_monthly', 'player_yearly')
              AND l.expires_at IS NULL
              AND (l.external_ref IS NULL OR l.external_ref NOT LIKE 'trial:%')
       )
)
UPDATE public.player_passes AS p
   SET expires_at = NOW() + make_interval(secs => m.remaining_seconds)
  FROM (
      SELECT a.id,
             a.rank,
             SUM(GREATEST(EXTRACT(EPOCH FROM (COALESCE(a.expires_at, NOW()) - NOW())), 0))
                 OVER (PARTITION BY a.discord_id) AS remaining_seconds
        FROM active_paid a
  ) AS m
 WHERE p.id = m.id
   AND m.rank = 1
   AND p.expires_at IS NOT NULL
   AND m.remaining_seconds > 0;

WITH active_paid AS (
    SELECT id,
           ROW_NUMBER() OVER (
               PARTITION BY discord_id
               ORDER BY (kind = 'player_yearly') DESC,
                        COALESCE(expires_at, 'infinity'::timestamptz) DESC,
                        id DESC
           ) AS rank
      FROM public.player_passes
     WHERE status = 'active'
       AND kind IN ('player_monthly', 'player_yearly')
       AND (external_ref IS NULL OR external_ref NOT LIKE 'trial:%')
       AND discord_id NOT IN (
           SELECT l.discord_id FROM public.player_passes l
            WHERE l.status = 'active'
              AND l.kind IN ('player_monthly', 'player_yearly')
              AND l.expires_at IS NULL
              AND (l.external_ref IS NULL OR l.external_ref NOT LIKE 'trial:%')
       )
)
UPDATE public.player_passes AS p
   SET status = 'expired'
  FROM active_paid AS a
 WHERE p.id = a.id
   AND a.rank > 1
   AND p.status = 'active';

CREATE UNIQUE INDEX IF NOT EXISTS player_passes_one_active_paid
    ON public.player_passes (discord_id)
    WHERE status = 'active'
      AND kind IN ('player_monthly', 'player_yearly')
      AND (external_ref IS NULL OR external_ref NOT LIKE 'trial:%');

COMMENT ON INDEX public.player_passes_one_active_paid IS
    'One active paid Player Pass per player; a new purchase stacks by value-proration. Trial rows are excluded.';

-- ============================================================================
-- MIGRATION 2026-11-25 (race revival): the Race feature reinstated with tenant
-- RLS. Mirrors shared/migrations/2026-11-25-race-revival.sql; kept here too so a
-- fresh project gets the tables from the schema file. Idempotent.
-- ============================================================================
-- Record the migration for schema_version(); guarded so the mirror also works
-- when the ledger table has not been created yet.
DO $$
BEGIN
    IF to_regclass('public.schema_migrations') IS NOT NULL THEN
        INSERT INTO public.schema_migrations (version)
        VALUES ('2026-11-25-race-revival.sql')
        ON CONFLICT (version) DO NOTHING;
    END IF;
END $$;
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

CREATE TABLE IF NOT EXISTS public.race_ignores (
    guild_id   BIGINT NOT NULL REFERENCES public.guilds(guild_id) ON DELETE CASCADE,
    discord_id BIGINT NOT NULL,
    until      TIMESTAMP WITH TIME ZONE NOT NULL,
    PRIMARY KEY (guild_id, discord_id)
);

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
    USING (
        public.mla_is_guild_staff(guild_id)
        OR public.mla_is_guild_captain(guild_id)
    );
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

-- ============================================================================
-- RACE (2026-11-25 race revival): team race channel + race role, per-player ping queue.
-- Source of truth: shared/migrations/2026-11-25-race-revival.sql
-- ============================================================================
ALTER TABLE public.teams ADD COLUMN IF NOT EXISTS race_channel_id BIGINT;
ALTER TABLE public.teams ADD COLUMN IF NOT EXISTS race_role_id BIGINT;

CREATE UNIQUE INDEX IF NOT EXISTS teams_guild_race_channel_key
    ON public.teams (guild_id, race_channel_id)
    WHERE race_channel_id IS NOT NULL;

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

-- ============================================================================
-- RACE TEAM SCOPE (2026-11-25T17-00): staff all teams, a captain only own team.
-- Source of truth: shared/migrations/2026-11-25T17-00-race-team-scope.sql
-- ============================================================================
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

-- WAR TEAM SCOPE (2026-11-25T17-40): staff anywhere, a captain only their team channel.
-- Source: shared/migrations/2026-11-25T17-40-war-team-scope.sql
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

-- 8e. PLAYER PASS COUPONS -----------------------------------------------
-- One coupon per paid yearly server invoice; each use is one month of the
-- Player Pass. Only a SHA-256 hash of the code is stored, so a code can be
-- shown once and never read back.
-- See shared/migrations/2026-12-03T23-59-player-pass-gift-coupons.sql for the RPCs.

CREATE TABLE IF NOT EXISTS public.player_pass_coupons (
    id                uuid primary key default gen_random_uuid(),
    code_hash         text unique,
    guild_id          bigint,
    provider          text not null check (provider in ('paddle', 'cashfree', 'backfill')),
    order_id          text,
    plan_id           text,
    buyer_discord_id  bigint,
    max_uses          integer not null default 5 check (max_uses between 1 and 100),
    uses              integer not null default 0 check (uses >= 0),
    status            text not null default 'unissued'
                      check (status in ('unissued', 'active', 'exhausted', 'expired', 'disabled')),
    code_version      integer not null default 0,
    issued_at         timestamptz,
    expires_at        timestamptz,
    regenerated_at    timestamptz,
    created_at        timestamptz not null default now(),
    updated_at        timestamptz not null default now(),
    disabled_at       timestamptz,
    constraint player_pass_coupons_order_key unique (provider, order_id),
    constraint player_pass_coupons_uses_within_max check (uses <= max_uses)
);

CREATE INDEX IF NOT EXISTS player_pass_coupons_guild_idx
    ON public.player_pass_coupons (guild_id);

CREATE TABLE IF NOT EXISTS public.player_pass_coupon_uses (
    id             uuid primary key default gen_random_uuid(),
    coupon_id      uuid not null references public.player_pass_coupons(id) on delete cascade,
    discord_id     bigint not null,
    external_ref   text not null,
    pass_id        bigint,
    expires_before timestamptz,
    expires_after  timestamptz,
    revoked_at     timestamptz,
    created_at     timestamptz not null default now(),
    constraint player_pass_coupon_uses_once unique (coupon_id, discord_id)
);

CREATE INDEX IF NOT EXISTS player_pass_coupon_uses_discord_idx
    ON public.player_pass_coupon_uses (discord_id);

CREATE INDEX IF NOT EXISTS player_pass_coupon_uses_year_idx
    ON public.player_pass_coupon_uses (discord_id, created_at)
    WHERE revoked_at IS NULL;

CREATE TABLE IF NOT EXISTS public.player_pass_coupon_attempts (
    id           bigint generated always as identity primary key,
    discord_id   bigint not null,
    attempted_at timestamptz not null default now()
);

CREATE INDEX IF NOT EXISTS player_pass_coupon_attempts_lookup_idx
    ON public.player_pass_coupon_attempts (discord_id, attempted_at desc);

CREATE TABLE IF NOT EXISTS public.player_pass_coupon_events (
    id          bigint generated always as identity primary key,
    coupon_id   uuid references public.player_pass_coupons(id) on delete cascade,
    discord_id  bigint,
    event       text not null
                check (event in ('mint', 'issue', 'regenerate', 'redeem', 'revoke', 'disable', 'expire')),
    detail      jsonb,
    created_at  timestamptz not null default now()
);

CREATE INDEX IF NOT EXISTS player_pass_coupon_events_coupon_idx
    ON public.player_pass_coupon_events (coupon_id, created_at desc);

-- Gifted time a refund could not take back ("Lock the Door"): booked on the
-- buyer (or the server owner) and settled by an operator once paid back. While a
-- row is open the account cannot redeem coupons or start another plan.
CREATE TABLE IF NOT EXISTS public.player_pass_coupon_debt (
    id           bigint generated always as identity primary key,
    discord_id   bigint,
    coupon_id    uuid references public.player_pass_coupons(id) on delete set null,
    external_ref text,
    order_id     text,
    plan_id      text,
    amount_usd   numeric(10, 2) not null check (amount_usd > 0),
    reason       text not null default 'gift_consumed_before_refund',
    detail       jsonb,
    created_at   timestamptz not null default now(),
    settled_at   timestamptz,
    settled_note text,
    constraint player_pass_coupon_debt_use_key unique (coupon_id, external_ref)
);

CREATE INDEX IF NOT EXISTS player_pass_coupon_debt_open_idx
    ON public.player_pass_coupon_debt (discord_id)
    WHERE settled_at IS NULL;

ALTER TABLE public.player_pass_coupons ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.player_pass_coupon_uses ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.player_pass_coupon_attempts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.player_pass_coupon_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.player_pass_coupon_debt ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS player_pass_coupon_debt_operator_read ON public.player_pass_coupon_debt;
CREATE POLICY player_pass_coupon_debt_operator_read
    ON public.player_pass_coupon_debt
    FOR SELECT
    TO authenticated
    USING (public.is_player_admin());

REVOKE ALL ON TABLE public.player_pass_coupons FROM anon, authenticated;
REVOKE ALL ON TABLE public.player_pass_coupon_uses FROM anon, authenticated;
REVOKE ALL ON TABLE public.player_pass_coupon_attempts FROM anon, authenticated;
REVOKE ALL ON TABLE public.player_pass_coupon_events FROM anon, authenticated;
REVOKE ALL ON TABLE public.player_pass_coupon_debt FROM anon, authenticated;
GRANT SELECT ON TABLE public.player_pass_coupon_debt TO authenticated;
GRANT ALL ON TABLE public.player_pass_coupon_debt TO service_role;


-- ============================================================================
-- 2026-12-24 · FREE-TIER DASHBOARD WRITES
-- Source: shared/migrations/2026-12-24-free-tier-writes.sql
-- ============================================================================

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


-- ============================================================================
-- 2026-12-26 · TRIAL ABUSE PROTECTION
-- Source: shared/migrations/2026-12-26-trial-abuse-protection.sql
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.guild_trials (
    guild_id BIGINT PRIMARY KEY,
    owner_discord_id BIGINT,
    claimed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.owner_trials (
    owner_discord_id BIGINT PRIMARY KEY,
    guild_id BIGINT,
    claimed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.guild_trials ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.owner_trials ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.guild_trials FROM anon, authenticated;
REVOKE ALL ON public.owner_trials FROM anon, authenticated;
GRANT ALL ON public.guild_trials TO service_role;
GRANT ALL ON public.owner_trials TO service_role;


-- ============================================================================
-- 2026-12-26 · LOCK PLAYER BLACKLIST
-- Source: shared/migrations/2026-12-26T00-50-lock-users-blacklist.sql
-- ============================================================================

DROP POLICY IF EXISTS users_select ON public.users;
DROP POLICY IF EXISTS users_insert ON public.users;
ALTER TABLE public.users ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.users FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.users TO service_role;
