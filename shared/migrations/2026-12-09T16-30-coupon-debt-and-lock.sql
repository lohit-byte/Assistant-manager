-- 2026-12-09T16-30-coupon-debt-and-lock.sql
--
-- Hardening for the coupon v2 feature, plus the "Lock the Door" debt rule:
--
--   1. A redeemed gift pass can never be longer than its ledger is worth: the
--      database derives the pass window and paid amount from the ledger it is
--      handed instead of trusting the caller. (Gift passes are always the
--      monthly Player Pass in USD, and the yearly cap allows 3 gifted months.)
--   2. A coupon row with no code now defaults to 'unissued'.
--   3. Gifted time that a refund/chargeback cannot claw back is booked as a debt
--      on the buyer (coupon.buyer_discord_id, else the server owner, else
--      unattributed). While a debt is unsettled the account cannot redeem
--      coupons or start another plan, and no new coupon is minted for it. An
--      operator settles the debt in the operator console once it is paid back.
--
-- NOT applied by the deploy: the operator pastes this into the Supabase SQL
-- Editor (or it is applied through the Supabase MCP).

-- ------------------------------------------------ 1. status-only default ----

ALTER TABLE public.player_pass_coupons
    ALTER COLUMN status SET DEFAULT 'unissued';

-- ------------------------------------- 2. ledger-derived redemption window --
CREATE OR REPLACE FUNCTION public.mla_redeem_pass_coupon(
    p_code_hash TEXT,
    p_discord_id BIGINT,
    p_external_ref TEXT,
    p_starts_at TIMESTAMPTZ,
    p_expires_at TIMESTAMPTZ,
    p_paid_amount NUMERIC,
    p_currency TEXT,
    p_ledger JSONB,
    p_expected_ids BIGINT[]
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_coupon   public.player_pass_coupons%rowtype;
    v_result   JSONB;
    v_uses     INTEGER;
    v_attempts INTEGER;
    v_year     INTEGER;
    v_value    NUMERIC;
    v_expires  TIMESTAMPTZ;
    -- Keep in sync with PLAYER_PLANS.player_monthly.prices.USD in
    -- dashboard/lib/player-pricing.ts: one gift is one monthly Player Pass.
    v_month_price CONSTANT NUMERIC := 1.99;
BEGIN
    IF p_discord_id IS NULL
       OR p_external_ref IS NULL OR btrim(p_external_ref) = ''
       OR p_code_hash IS NULL OR p_code_hash !~ '^[0-9a-f]{64}$' THEN
        RETURN jsonb_build_object('error', 'invalid');
    END IF;

    -- Durable rate limit: at most 10 attempts per Discord user per 10 minutes.
    -- Recorded before validation so guessing hashes is limited too.
    DELETE FROM public.player_pass_coupon_attempts
     WHERE discord_id = p_discord_id AND attempted_at < now() - INTERVAL '1 day';

    INSERT INTO public.player_pass_coupon_attempts (discord_id) VALUES (p_discord_id);

    SELECT count(*) INTO v_attempts
      FROM public.player_pass_coupon_attempts
     WHERE discord_id = p_discord_id
       AND attempted_at > now() - INTERVAL '10 minutes';

    IF v_attempts > 10 THEN
        RETURN jsonb_build_object('error', 'rate_limited');
    END IF;

    -- Same per-player lock the paid grant takes: a gift redemption and a paid
    -- grant for one player serialise instead of racing each other.
    PERFORM pg_advisory_xact_lock(hashtext('mla_player_pass:' || p_discord_id::text));

    -- The row lock serialises every redemption of this coupon: uses can never
    -- exceed max_uses and one player cannot slip two uses through.
    SELECT * INTO v_coupon
      FROM public.player_pass_coupons
     WHERE code_hash = p_code_hash
     FOR UPDATE;

    IF NOT FOUND THEN
        RETURN jsonb_build_object('error', 'not_found');
    END IF;
    IF v_coupon.status = 'disabled' THEN
        RETURN jsonb_build_object('error', 'disabled');
    END IF;
    IF v_coupon.status = 'unissued' OR v_coupon.code_hash IS NULL THEN
        RETURN jsonb_build_object('error', 'not_issued');
    END IF;
    IF v_coupon.status = 'expired'
       OR (v_coupon.expires_at IS NOT NULL AND v_coupon.expires_at <= now()) THEN
        UPDATE public.player_pass_coupons
           SET status = 'expired', updated_at = now()
         WHERE id = v_coupon.id AND status <> 'expired';
        IF FOUND THEN
            INSERT INTO public.player_pass_coupon_events (coupon_id, event)
            VALUES (v_coupon.id, 'expire');
        END IF;
        RETURN jsonb_build_object('error', 'expired');
    END IF;
    IF v_coupon.status = 'exhausted' OR v_coupon.uses >= v_coupon.max_uses THEN
        RETURN jsonb_build_object('error', 'exhausted');
    END IF;
    IF EXISTS (
        SELECT 1 FROM public.player_pass_coupon_uses u
         WHERE u.coupon_id = v_coupon.id AND u.discord_id = p_discord_id
    ) THEN
        RETURN jsonb_build_object('error', 'already_used');
    END IF;

    -- At most 3 gifted months per player in a rolling 365 days. Revoked grants do
    -- not count: the refund took the benefit back.
    SELECT count(*) INTO v_year
      FROM public.player_pass_coupon_uses u
     WHERE u.discord_id = p_discord_id
       AND u.revoked_at IS NULL
       AND u.created_at > now() - INTERVAL '365 days';

    IF v_year >= 3 THEN
        RETURN jsonb_build_object('error', 'yearly_limit');
    END IF;

    -- No stacking on an active paid pass (a gift may only extend gift time).
    IF EXISTS (
        SELECT 1 FROM public.player_passes p
         WHERE p.discord_id = p_discord_id
           AND p.status = 'active'
           AND p.kind IN ('player_monthly', 'player_yearly')
           AND COALESCE(p.external_ref, '') NOT LIKE 'trial:%'
           AND COALESCE(p.external_ref, '') NOT LIKE 'passcoupon:%'
    ) THEN
        RETURN jsonb_build_object('error', 'active_pass');
    END IF;

    -- The window is derived from the ledger, never taken from the caller: a bug
    -- in Node cannot grant more time than the gifted months are worth. A gift
    -- pass is always the monthly Player Pass in USD, and the yearly cap allows
    -- at most three gifted months per player.
    SELECT COALESCE(sum((entry ->> 'value')::numeric), 0)
      INTO v_value
      FROM jsonb_array_elements(COALESCE(p_ledger, '[]'::jsonb)) AS entry
     WHERE COALESCE(entry ->> 'currency', 'USD') = 'USD';

    IF v_value <= 0 OR v_value > v_month_price * 3 + 0.01 THEN
        RETURN jsonb_build_object('error', 'invalid');
    END IF;

    v_expires := now() + make_interval(secs => (v_value / v_month_price) * 30 * 86400);

    v_result := public.mla_apply_stacked_pass(
        p_discord_id,
        'player_monthly',
        'manual',
        p_external_ref,
        NULL,
        now(),
        v_expires,
        v_value,
        'USD',
        p_ledger,
        p_expected_ids
    );

    IF v_result ? 'stale' THEN
        RETURN jsonb_build_object('stale', TRUE, 'activeIds', v_result -> 'activeIds');
    END IF;

    v_uses := v_coupon.uses + 1;

    INSERT INTO public.player_pass_coupon_uses
        (coupon_id, discord_id, external_ref, pass_id, expires_before, expires_after)
    VALUES
        (v_coupon.id, p_discord_id, p_external_ref, (v_result ->> 'id')::bigint,
         NULL, v_expires);

    UPDATE public.player_pass_coupons
       SET uses = v_uses,
           status = CASE WHEN v_uses >= max_uses THEN 'exhausted' ELSE 'active' END,
           updated_at = now()
     WHERE id = v_coupon.id;

    INSERT INTO public.player_pass_coupon_events (coupon_id, discord_id, event, detail)
    VALUES (v_coupon.id, p_discord_id, 'redeem',
            jsonb_build_object(
                'uses', v_uses,
                'uses_left', GREATEST(v_coupon.max_uses - v_uses, 0),
                'pass_id', v_result ->> 'id',
                'gifted_months_this_year', v_year + 1
            ));

    RETURN jsonb_build_object(
        'ok', TRUE,
        'coupon_id', v_coupon.id,
        'uses_left', GREATEST(v_coupon.max_uses - v_uses, 0),
        'expires_at', v_expires,
        'pass_id', v_result ->> 'id'
    );
END;
$$;
REVOKE ALL ON FUNCTION public.mla_redeem_pass_coupon(TEXT, BIGINT, TEXT, TIMESTAMPTZ, TIMESTAMPTZ, NUMERIC, TEXT, JSONB, BIGINT[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mla_redeem_pass_coupon(TEXT, BIGINT, TEXT, TIMESTAMPTZ, TIMESTAMPTZ, NUMERIC, TEXT, JSONB, BIGINT[]) TO service_role;

-- ------------------------------------------- 3. disable returns attribution --

CREATE OR REPLACE FUNCTION public.mla_disable_pass_coupon(
    p_provider TEXT,
    p_order_id TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_coupon public.player_pass_coupons%rowtype;
    v_uses   JSONB;
    v_event  BOOLEAN := FALSE;
BEGIN
    SELECT * INTO v_coupon
      FROM public.player_pass_coupons
     WHERE provider = p_provider AND order_id = p_order_id
     FOR UPDATE;

    IF NOT FOUND THEN
        RETURN jsonb_build_object('found', FALSE);
    END IF;

    IF v_coupon.status <> 'disabled' THEN
        v_event := TRUE;
    END IF;

    UPDATE public.player_pass_coupons
       SET status = 'disabled',
           disabled_at = COALESCE(disabled_at, now()),
           updated_at = now()
     WHERE id = v_coupon.id;

    IF v_event THEN
        INSERT INTO public.player_pass_coupon_events (coupon_id, event, detail)
        VALUES (v_coupon.id, 'disable', jsonb_build_object('provider', p_provider));
    END IF;

    SELECT COALESCE(jsonb_agg(jsonb_build_object(
               'external_ref', u.external_ref,
               'discord_id', u.discord_id::text
           )), '[]'::jsonb)
      INTO v_uses
      FROM public.player_pass_coupon_uses u
     WHERE u.coupon_id = v_coupon.id
       AND u.revoked_at IS NULL;

    RETURN jsonb_build_object(
        'found', TRUE,
        'id', v_coupon.id,
        'coupon_id', v_coupon.id,
        'guild_id', v_coupon.guild_id::text,
        'order_id', v_coupon.order_id,
        'plan_id', v_coupon.plan_id,
        'buyer_discord_id', v_coupon.buyer_discord_id::text,
        'uses', v_uses
    );
END;
$$;
REVOKE ALL ON FUNCTION public.mla_disable_pass_coupon(TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mla_disable_pass_coupon(TEXT, TEXT) TO service_role;

-- ------------------------------------------------------------ debt table ----
-- One row per coupon use whose gifted time a refund could not take back. The
-- unique key makes the provider's webhook retries idempotent; amount_usd keeps
-- the largest shortfall seen for that use.

CREATE TABLE IF NOT EXISTS public.player_pass_coupon_debt (
    id          bigint generated always as identity primary key,
    discord_id  bigint,
    coupon_id   uuid references public.player_pass_coupons(id) on delete set null,
    external_ref text,
    order_id    text,
    plan_id     text,
    amount_usd  numeric(10, 2) not null check (amount_usd > 0),
    reason      text not null default 'gift_consumed_before_refund',
    detail      jsonb,
    created_at  timestamptz not null default now(),
    settled_at  timestamptz,
    settled_note text,
    constraint player_pass_coupon_debt_use_key unique (coupon_id, external_ref)
);

CREATE INDEX IF NOT EXISTS player_pass_coupon_debt_open_idx
    ON public.player_pass_coupon_debt (discord_id)
    WHERE settled_at IS NULL;

ALTER TABLE public.player_pass_coupon_debt ENABLE ROW LEVEL SECURITY;

-- Operators read the debt list in the console; every write goes through the
-- functions below, so there is no client INSERT/UPDATE policy.
DROP POLICY IF EXISTS player_pass_coupon_debt_operator_read ON public.player_pass_coupon_debt;
CREATE POLICY player_pass_coupon_debt_operator_read
    ON public.player_pass_coupon_debt
    FOR SELECT
    TO authenticated
    USING (public.is_player_admin());

REVOKE ALL ON TABLE public.player_pass_coupon_debt FROM anon, authenticated;
GRANT SELECT ON TABLE public.player_pass_coupon_debt TO authenticated;
GRANT ALL ON TABLE public.player_pass_coupon_debt TO service_role;

-- Current open balance for one account. Service-role only: the server gates
-- checkout/redemption with it.
CREATE OR REPLACE FUNCTION public.mla_coupon_debt_balance(p_discord_id BIGINT)
RETURNS NUMERIC
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
    SELECT COALESCE(sum(amount_usd), 0)
      FROM public.player_pass_coupon_debt
     WHERE discord_id = p_discord_id
       AND settled_at IS NULL;
$$;

REVOKE ALL ON FUNCTION public.mla_coupon_debt_balance(BIGINT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mla_coupon_debt_balance(BIGINT) TO service_role;

-- Book one shortfall. Idempotent per (coupon, use ref): a retried refund keeps
-- the larger amount instead of doubling it.
CREATE OR REPLACE FUNCTION public.mla_record_coupon_debt(
    p_discord_id BIGINT,
    p_amount_usd NUMERIC,
    p_coupon_id UUID,
    p_external_ref TEXT,
    p_order_id TEXT DEFAULT NULL,
    p_plan_id TEXT DEFAULT NULL,
    p_detail JSONB DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_amount NUMERIC;
BEGIN
    IF p_amount_usd IS NULL OR p_amount_usd <= 0 THEN
        RETURN jsonb_build_object('ok', FALSE, 'error', 'invalid_amount');
    END IF;
    IF p_external_ref IS NULL OR btrim(p_external_ref) = '' THEN
        RETURN jsonb_build_object('ok', FALSE, 'error', 'invalid_ref');
    END IF;

    INSERT INTO public.player_pass_coupon_debt
        (discord_id, coupon_id, external_ref, order_id, plan_id, amount_usd, detail)
    VALUES
        (p_discord_id, p_coupon_id, p_external_ref, p_order_id, p_plan_id,
         round(p_amount_usd, 2), p_detail)
    ON CONFLICT (coupon_id, external_ref) DO UPDATE
        SET amount_usd = GREATEST(public.player_pass_coupon_debt.amount_usd, EXCLUDED.amount_usd),
            discord_id = COALESCE(public.player_pass_coupon_debt.discord_id, EXCLUDED.discord_id),
            order_id   = COALESCE(public.player_pass_coupon_debt.order_id, EXCLUDED.order_id),
            plan_id    = COALESCE(public.player_pass_coupon_debt.plan_id, EXCLUDED.plan_id)
    RETURNING amount_usd INTO v_amount;

    RETURN jsonb_build_object('ok', TRUE, 'amount_usd', v_amount);
END;
$$;

REVOKE ALL ON FUNCTION public.mla_record_coupon_debt(BIGINT, NUMERIC, UUID, TEXT, TEXT, TEXT, JSONB) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mla_record_coupon_debt(BIGINT, NUMERIC, UUID, TEXT, TEXT, TEXT, JSONB) TO service_role;

-- Operator action: mark every open debt of one account settled (after the money
-- was recovered by hand). The console calls this as the signed-in operator, so
-- the function itself re-checks is_player_admin().
CREATE OR REPLACE FUNCTION public.mla_settle_coupon_debt(
    p_discord_id BIGINT,
    p_note TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_count  INTEGER := 0;
    v_amount NUMERIC := 0;
BEGIN
    IF NOT public.is_player_admin() THEN
        RETURN jsonb_build_object('ok', FALSE, 'error', 'forbidden');
    END IF;
    IF p_discord_id IS NULL THEN
        RETURN jsonb_build_object('ok', FALSE, 'error', 'invalid');
    END IF;

    UPDATE public.player_pass_coupon_debt
       SET settled_at = now(),
           settled_note = NULLIF(btrim(COALESCE(p_note, '')), '')
     WHERE discord_id = p_discord_id
       AND settled_at IS NULL;

    GET DIAGNOSTICS v_count = ROW_COUNT;

    SELECT COALESCE(sum(amount_usd), 0) INTO v_amount
      FROM public.player_pass_coupon_debt
     WHERE discord_id = p_discord_id
       AND settled_at = now();

    RETURN jsonb_build_object('ok', TRUE, 'settled', v_count, 'amount_usd', v_amount);
END;
$$;

REVOKE ALL ON FUNCTION public.mla_settle_coupon_debt(BIGINT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.mla_settle_coupon_debt(BIGINT, TEXT) TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';

-- Record this migration in the ledger so public.schema_version() reports it.
DO $$
BEGIN
    IF to_regclass('public.schema_migrations') IS NOT NULL THEN
        INSERT INTO public.schema_migrations (version)
        VALUES ('2026-12-09T16-30-coupon-debt-and-lock.sql')
        ON CONFLICT (version) DO NOTHING;
    END IF;
END;
$$;
