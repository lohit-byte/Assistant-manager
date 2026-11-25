-- ============================================================================
-- 2026-11-25T09-50 — Atomic manual warning ping (War page bell / "Warn player").
--
-- The bell used to do two browser writes: INSERT warnings, then INSERT
-- war_pings. A failure between them recorded a warning the player never
-- received, a double-click created duplicate rows (the unique index could not
-- help because channel_id/war_start were NULL), and the queue row carried no
-- warning_id, so delivery could never be traced on the warning row.
--
-- This function records the warning and queues its ping in ONE transaction,
-- stores the war snapshot (channel + start) the index and the bot need, and
-- links the queue row to the warning so the existing delivery trace works.
-- Manual record-only warnings (dashboard "Record warning", no ping) stay a
-- plain insert and do NOT call this function.
--
-- Filename note: the migration ledger reports the newest file by string order,
-- so this same-day follow-up carries a T-time to sort after
-- 2026-11-25-workflow-completion.sql.
-- Idempotent: safe to re-run in the Supabase SQL editor.
-- ============================================================================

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

    -- One warning per (guild, channel, war, player): a second click must not
    -- queue a second @mention. The row lock serialises concurrent clicks.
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

COMMENT ON FUNCTION public.issue_manual_warning(
    BIGINT, BIGINT, TIMESTAMP WITH TIME ZONE, BIGINT, TEXT, INTEGER, INTEGER, TEXT, BIGINT) IS
    'Atomically records a manual warning and queues its one-player ping (with warning_id). Returns the war_pings id; raises already_issued for a duplicate ping.';

REVOKE ALL ON FUNCTION public.issue_manual_warning(
    BIGINT, BIGINT, TIMESTAMP WITH TIME ZONE, BIGINT, TEXT, INTEGER, INTEGER, TEXT, BIGINT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.issue_manual_warning(
    BIGINT, BIGINT, TIMESTAMP WITH TIME ZONE, BIGINT, TEXT, INTEGER, INTEGER, TEXT, BIGINT) TO authenticated;

-- PostgREST caches the schema; pick up the new function immediately.
NOTIFY pgrst, 'reload schema';
