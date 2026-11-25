-- 2026-11-25 — Player Pass stacking ledger + atomic grant.
--
-- The first stacking migration made one active paid pass per player, but a
-- merged pass only kept the newest order's `external_ref`, so a refund could
-- not unwind the exact purchase it paid for. This migration adds a small ledger
-- to the active row (one entry per paid order: provider, external ref, value,
-- currency) plus an atomic grant function:
--
--   * the ledger lets the refund/chargeback path subtract exactly the refunded
--     order's value from the stacked term (see dashboard/lib/player-data.ts),
--   * `mla_apply_stacked_pass` retires the expected active rows and inserts the
--     new one under one advisory lock, so two simultaneous grants cannot lose
--     the previous paid time.
--
-- `paid_amount` / `paid_currency` record what the newest order actually paid.
-- Legacy rows keep NULL: their refunds fall back to the pre-stacking behaviour.

ALTER TABLE public.player_passes ADD COLUMN IF NOT EXISTS paid_amount NUMERIC;
ALTER TABLE public.player_passes ADD COLUMN IF NOT EXISTS paid_currency TEXT;
ALTER TABLE public.player_passes ADD COLUMN IF NOT EXISTS ledger JSONB;

COMMENT ON COLUMN public.player_passes.ledger IS
    'Paid orders merged into this active pass: [{"provider","ref","value","currency"}]. NULL for legacy rows.';

CREATE OR REPLACE FUNCTION public.mla_apply_stacked_pass(
    p_discord_id BIGINT,
    p_kind TEXT,
    p_source TEXT,
    p_external_ref TEXT,
    p_customer_id TEXT,
    p_starts_at TIMESTAMPTZ,
    p_expires_at TIMESTAMPTZ,
    p_paid_amount NUMERIC,
    p_currency TEXT,
    p_ledger JSONB,
    p_expected_ids BIGINT[]
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_active BIGINT[];
    v_expected BIGINT[];
    v_id BIGINT;
BEGIN
    -- One advisory lock per player: concurrent paid webhooks for the same
    -- player serialise here instead of both reading the same old pass.
    PERFORM pg_advisory_xact_lock(hashtext('mla_player_pass:' || p_discord_id::text));

    SELECT COALESCE(array_agg(id ORDER BY id), '{}') INTO v_active
      FROM public.player_passes
     WHERE discord_id = p_discord_id
       AND status = 'active'
       AND kind IN ('player_monthly', 'player_yearly')
       AND (external_ref IS NULL OR external_ref NOT LIKE 'trial:%');

    SELECT COALESCE(array_agg(id ORDER BY id), '{}') INTO v_expected
      FROM unnest(COALESCE(p_expected_ids, '{}')) AS id;

    -- The caller computed the new term from this exact set of rows. If another
    -- grant changed it meanwhile, report stale and let the caller retry on the
    -- new state instead of overwriting it.
    IF v_active IS DISTINCT FROM v_expected THEN
        RETURN jsonb_build_object('stale', TRUE, 'activeIds', v_active);
    END IF;

    UPDATE public.player_passes
       SET status = 'expired'
     WHERE id = ANY(v_active);

    INSERT INTO public.player_passes (
        discord_id, kind, status, source, external_ref, external_customer_id,
        starts_at, expires_at, paid_amount, paid_currency, ledger
    ) VALUES (
        p_discord_id, p_kind, 'active', p_source, p_external_ref, p_customer_id,
        p_starts_at, p_expires_at, p_paid_amount, p_currency, p_ledger
    )
    RETURNING id INTO v_id;

    RETURN jsonb_build_object('stale', FALSE, 'id', v_id);
END;
$$;

REVOKE ALL ON FUNCTION public.mla_apply_stacked_pass(
    BIGINT, TEXT, TEXT, TEXT, TEXT, TIMESTAMPTZ, TIMESTAMPTZ, NUMERIC, TEXT, JSONB, BIGINT[]
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mla_apply_stacked_pass(
    BIGINT, TEXT, TEXT, TEXT, TEXT, TIMESTAMPTZ, TIMESTAMPTZ, NUMERIC, TEXT, JSONB, BIGINT[]
) TO service_role;
