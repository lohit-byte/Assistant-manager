-- ============================================================================
-- 2026-11-25 — Bot heartbeat + warning delivery trace + reset audit policy.
--
-- Additive and idempotent: safe to re-run in the Supabase SQL editor.
-- Applied to project htsujoalhtyofskrrwec on 2026-11-25 as part of the
-- workflow-improvements pass (see WORKFLOW.md section 4.11 / 4.6).
-- ============================================================================

-- 1. Bot heartbeat (one singleton row, rewritten by the bot every minute) ----
-- Nothing else can answer "is the bot alive, and which commit is it running?":
-- the dashboard has a health route, the bot process did not. The operator page
-- reads this row through the service role and flags a stale heartbeat.
CREATE TABLE IF NOT EXISTS public.bot_heartbeat (
    id           INTEGER PRIMARY KEY DEFAULT 1,
    last_seen_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
    started_at   TIMESTAMP WITH TIME ZONE,
    commit_sha   TEXT,
    guild_count  INTEGER,
    detail       JSONB,
    CONSTRAINT bot_heartbeat_singleton CHECK (id = 1)
);

COMMENT ON TABLE public.bot_heartbeat IS
    'Singleton heartbeat written by the bot process every minute; read by the dashboard operator page and /api/health.';

ALTER TABLE public.bot_heartbeat ENABLE ROW LEVEL SECURITY;
-- Service role only: no policies, and the browser roles are denied outright.
REVOKE ALL ON TABLE public.bot_heartbeat FROM anon, authenticated;

-- 2. Warning delivery trace --------------------------------------------------
-- A queued warning used to be deleted before sending and then vanished: a
-- missing channel permission or a crash lost the ping while the warning row
-- already said "warned". The bot now records what actually happened.
ALTER TABLE public.warnings ADD COLUMN IF NOT EXISTS ping_status TEXT;
ALTER TABLE public.warnings ADD COLUMN IF NOT EXISTS ping_status_reason TEXT;
ALTER TABLE public.warnings ADD COLUMN IF NOT EXISTS pinged_at TIMESTAMP WITH TIME ZONE;
COMMENT ON COLUMN public.warnings.ping_status IS
    'queued | sent | skipped | failed — last delivery outcome of the issued warning ping. NULL for manual rows and legacy rows.';
COMMENT ON COLUMN public.warnings.ping_status_reason IS
    'Human-readable reason a ping was skipped or failed (channel gone, no plan, no war, Discord error).';

-- The queue row carries its warning so the bot can write the outcome back.
ALTER TABLE public.war_pings
    ADD COLUMN IF NOT EXISTS warning_id BIGINT REFERENCES public.warnings(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS war_pings_warning_idx ON public.war_pings (warning_id);

-- 3. Attack-log audit policy for the dashboard -------------------------------
-- The live project already has this policy (staff may append staff-sourced
-- audit rows); it was missing from the repo, so a fresh install could not
-- record the dashboard attack reset. Recreated idempotently here.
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

-- 4. Issue / retry a warning in one transaction ------------------------------
-- "Queue the ping" and "mark the warning issued" used to be two browser writes
-- that could half-succeed. These functions do both under the caller's RLS in a
-- single transaction; an exception rolls everything back.
CREATE OR REPLACE FUNCTION public.issue_warning(
    p_warning_id BIGINT,
    p_requested_by BIGINT DEFAULT NULL
) RETURNS BIGINT
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
    w public.warnings%ROWTYPE;
    ping_id BIGINT;
BEGIN
    UPDATE public.warnings
       SET status = 'warned',
           warned_at = COALESCE(warned_at, NOW()),
           ping_status = 'queued',
           ping_status_reason = NULL,
           pinged_at = NULL
     WHERE id = p_warning_id
       AND status = 'pending'
    RETURNING * INTO w;

    IF w.id IS NULL THEN
        RAISE EXCEPTION 'warning % is not pending', p_warning_id
            USING ERRCODE = 'P0002', HINT = 'already_issued';
    END IF;
    IF w.channel_id IS NULL OR w.war_start IS NULL THEN
        RAISE EXCEPTION 'warning % has no war channel', p_warning_id
            USING ERRCODE = '22023', HINT = 'missing_war';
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
    )
    RETURNING id INTO ping_id;

    RETURN ping_id;
END $$;

COMMENT ON FUNCTION public.issue_warning(BIGINT, BIGINT) IS
    'Atomically marks a pending warning issued and queues its one-player ping. Returns the war_pings id.';

CREATE OR REPLACE FUNCTION public.retry_warning_ping(
    p_warning_id BIGINT,
    p_requested_by BIGINT DEFAULT NULL
) RETURNS BIGINT
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
    w public.warnings%ROWTYPE;
    ping_id BIGINT;
BEGIN
    SELECT * INTO w
      FROM public.warnings
     WHERE id = p_warning_id
       AND status = 'warned'
       AND COALESCE(ping_status, '') IN ('skipped', 'failed')
       FOR UPDATE;

    IF w.id IS NULL THEN
        RAISE EXCEPTION 'warning % cannot be retried', p_warning_id
            USING ERRCODE = 'P0002', HINT = 'not_retryable';
    END IF;
    IF w.channel_id IS NULL OR w.war_start IS NULL THEN
        RAISE EXCEPTION 'warning % has no war channel', p_warning_id
            USING ERRCODE = '22023', HINT = 'missing_war';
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
    )
    RETURNING id INTO ping_id;

    UPDATE public.warnings
       SET ping_status = 'queued',
           ping_status_reason = NULL,
           pinged_at = NULL
     WHERE id = p_warning_id;

    RETURN ping_id;
END $$;

COMMENT ON FUNCTION public.retry_warning_ping(BIGINT, BIGINT) IS
    'Re-queues a warning ping whose last delivery was skipped or failed. Returns the war_pings id.';

REVOKE ALL ON FUNCTION public.issue_warning(BIGINT, BIGINT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.retry_warning_ping(BIGINT, BIGINT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.issue_warning(BIGINT, BIGINT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.retry_warning_ping(BIGINT, BIGINT) TO authenticated;

-- PostgREST caches the schema; pick up the new columns/functions immediately.
NOTIFY pgrst, 'reload schema';
