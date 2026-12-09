-- 2026-12-03T23-59-player-pass-gift-coupons.sql
--
-- Gift coupons, v2. Replaces the first coupon design (readable code column, 10
-- uses, no expiry) with the gift rules:
--
--   * one coupon per paid YEARLY server invoice; monthly plans and trials get
--     none. Team (and legacy yearly) = 5 uses, Alliance = 10 uses.
--   * each use grants one month of Player Pass, no billing, no auto-renewal.
--   * a code dies when its uses run out, 90 days after it was first issued, or
--     when the yearly subscription is refunded/charged back.
--   * the buyer can issue the code from Billing and regenerate a leaked one;
--     the old code stops working at once and the used count carries over.
--   * one player per coupon; at most 3 gifted months per player per rolling
--     year; never stacked on an active paid pass.
--
-- Security model:
--   * only SHA-256 hashes are stored (`code_hash`), never a plaintext code; the
--     legacy plaintext `code` column is hashed once and then dropped.
--   * `mla_redeem_pass_coupon` takes the same per-player advisory lock the paid
--     grant uses, then locks the coupon row FOR UPDATE, so concurrent
--     redemptions of the last use cannot both win.
--   * RLS on for every table, no client policies, all functions service_role.
--   * `player_pass_coupon_events` is the audit trail for issue / regenerate /
--     redeem / revoke / disable / expire.
--
-- NOT applied by the deploy: the operator pastes this into the Supabase SQL
-- Editor. The app degrades to "Coupons are not available yet" until then.

-- ------------------------------------------------------- coupons: columns ----

ALTER TABLE public.player_pass_coupons
    ADD COLUMN IF NOT EXISTS code_hash      TEXT,
    ADD COLUMN IF NOT EXISTS issued_at      TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS expires_at     TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS code_version   INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS regenerated_at TIMESTAMPTZ;

-- Hash the legacy plaintext codes before the column goes away, so a code a
-- player already copied keeps working. sha256(bytea) is a Postgres built-in, so
-- this does not need pgcrypto.
DO $$
BEGIN
    IF EXISTS (
        SELECT 1 FROM information_schema.columns
         WHERE table_schema = 'public'
           AND table_name = 'player_pass_coupons'
           AND column_name = 'code'
    ) THEN
        EXECUTE $sql$
            UPDATE public.player_pass_coupons
               SET code_hash = encode(sha256(convert_to(upper(btrim(code)), 'UTF8')), 'hex'),
                   issued_at = COALESCE(issued_at, created_at),
                   expires_at = COALESCE(expires_at, created_at + INTERVAL '90 days'),
                   code_version = GREATEST(code_version, 1)
             WHERE code_hash IS NULL
               AND code IS NOT NULL
        $sql$;
    END IF;
END;
$$;

ALTER TABLE public.player_pass_coupons DROP COLUMN IF EXISTS code;

CREATE UNIQUE INDEX IF NOT EXISTS player_pass_coupons_code_hash_key
    ON public.player_pass_coupons (code_hash)
    WHERE code_hash IS NOT NULL;

-- Per-plan gift limits. Existing v1 rows all had the flat 10 default; clamp so
-- an already-used coupon never ends up with max_uses < uses.
UPDATE public.player_pass_coupons
   SET max_uses = GREATEST(
         CASE WHEN plan_id ILIKE 'alliance%' THEN 10 ELSE 5 END,
         uses
       )
 WHERE max_uses = 10
   AND (plan_id IS NULL OR plan_id NOT ILIKE 'alliance%' OR uses > 10);

ALTER TABLE public.player_pass_coupons
    ALTER COLUMN max_uses SET DEFAULT 5;

ALTER TABLE public.player_pass_coupons
    DROP CONSTRAINT IF EXISTS player_pass_coupons_status_check;
ALTER TABLE public.player_pass_coupons
    ADD CONSTRAINT player_pass_coupons_status_check
    CHECK (status IN ('unissued', 'active', 'exhausted', 'expired', 'disabled'));

-- A coupon row from v1 always had a code, so this only touches rows minted
-- before anything was issued (there are none yet, but keep it correct).
UPDATE public.player_pass_coupons
   SET status = 'unissued'
 WHERE status = 'active'
   AND code_hash IS NULL
   AND uses = 0;

-- Exhausted status must follow the (possibly lowered) use limit.
UPDATE public.player_pass_coupons
   SET status = 'exhausted'
 WHERE status = 'active'
   AND uses >= max_uses;

-- ---------------------------------------------------------- uses: revoke ----

ALTER TABLE public.player_pass_coupon_uses
    ADD COLUMN IF NOT EXISTS revoked_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS player_pass_coupon_uses_year_idx
    ON public.player_pass_coupon_uses (discord_id, created_at)
    WHERE revoked_at IS NULL;

-- --------------------------------------------------------------- events -----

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

ALTER TABLE public.player_pass_coupon_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.player_pass_coupon_events FROM anon, authenticated;

-- --------------------------------------------------------------- helpers ----

CREATE OR REPLACE FUNCTION public.mla_pass_coupon_max_uses(p_plan_id TEXT)
RETURNS INTEGER
LANGUAGE sql
IMMUTABLE
SET search_path = pg_catalog, pg_temp
AS $$
    SELECT CASE WHEN p_plan_id ILIKE 'alliance%' THEN 10 ELSE 5 END;
$$;

REVOKE ALL ON FUNCTION public.mla_pass_coupon_max_uses(TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mla_pass_coupon_max_uses(TEXT) TO service_role;

-- The old database-side code generator is gone: codes are born in Node and only
-- their hash ever reaches the database.
DROP FUNCTION IF EXISTS public.mla_generate_pass_coupon_code();

-- ---------------------------------------------------------------- mint ------

CREATE OR REPLACE FUNCTION public.mla_create_pass_coupon(
    p_guild_id BIGINT,
    p_provider TEXT,
    p_order_id TEXT,
    p_plan_id TEXT DEFAULT NULL,
    p_buyer_discord_id BIGINT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_coupon public.player_pass_coupons%rowtype;
    v_created BOOLEAN := FALSE;
BEGIN
    IF p_order_id IS NULL OR btrim(p_order_id) = '' THEN
        RETURN jsonb_build_object('error', 'missing_order');
    END IF;

    INSERT INTO public.player_pass_coupons
        (guild_id, provider, order_id, plan_id, buyer_discord_id, max_uses, status)
    VALUES
        (p_guild_id, p_provider, p_order_id, p_plan_id, p_buyer_discord_id,
         public.mla_pass_coupon_max_uses(p_plan_id), 'unissued')
    ON CONFLICT (provider, order_id) DO NOTHING;

    IF FOUND THEN
        v_created := TRUE;
    END IF;

    SELECT * INTO v_coupon
      FROM public.player_pass_coupons
     WHERE provider = p_provider AND order_id = p_order_id
     FOR UPDATE;

    IF NOT FOUND THEN
        RETURN jsonb_build_object('error', 'not_created');
    END IF;

    IF v_created THEN
        INSERT INTO public.player_pass_coupon_events (coupon_id, event, detail)
        VALUES (v_coupon.id, 'mint',
                jsonb_build_object('provider', p_provider, 'plan', p_plan_id));
    END IF;

    RETURN jsonb_build_object(
        'created', v_created,
        'id', v_coupon.id,
        'status', v_coupon.status,
        'uses', v_coupon.uses,
        'max_uses', v_coupon.max_uses,
        'expires_at', v_coupon.expires_at
    );
END;
$$;

REVOKE ALL ON FUNCTION public.mla_create_pass_coupon(BIGINT, TEXT, TEXT, TEXT, BIGINT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mla_create_pass_coupon(BIGINT, TEXT, TEXT, TEXT, BIGINT) TO service_role;

-- ------------------------------------------------------- issue / regenerate ---

CREATE OR REPLACE FUNCTION public.mla_issue_pass_coupon(
    p_coupon_id UUID,
    p_code_hash TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_coupon   public.player_pass_coupons%rowtype;
    v_version  INTEGER;
    v_event    TEXT;
    v_expires  TIMESTAMPTZ;
BEGIN
    IF p_code_hash IS NULL OR p_code_hash !~ '^[0-9a-f]{64}$' THEN
        RETURN jsonb_build_object('error', 'invalid_hash');
    END IF;

    SELECT * INTO v_coupon
      FROM public.player_pass_coupons
     WHERE id = p_coupon_id
     FOR UPDATE;

    IF NOT FOUND THEN
        RETURN jsonb_build_object('error', 'not_found');
    END IF;
    IF v_coupon.status = 'disabled' THEN
        RETURN jsonb_build_object('error', 'disabled');
    END IF;
    IF v_coupon.status = 'exhausted' THEN
        RETURN jsonb_build_object('error', 'exhausted');
    END IF;

    -- Expiry is anchored at the first issue; regenerating a code never extends it.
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

    v_event   := CASE WHEN v_coupon.code_hash IS NULL THEN 'issue' ELSE 'regenerate' END;
    v_version := v_coupon.code_version + 1;
    v_expires := COALESCE(v_coupon.expires_at, now() + INTERVAL '90 days');

    BEGIN
        UPDATE public.player_pass_coupons
           SET code_hash      = p_code_hash,
               code_version   = v_version,
               issued_at      = COALESCE(issued_at, now()),
               expires_at     = v_expires,
               regenerated_at = CASE WHEN v_coupon.code_hash IS NULL
                                     THEN v_coupon.regenerated_at
                                     ELSE now() END,
               status         = 'active',
               updated_at     = now()
         WHERE id = v_coupon.id;
    EXCEPTION WHEN unique_violation THEN
        RETURN jsonb_build_object('error', 'collision');
    END;

    INSERT INTO public.player_pass_coupon_events (coupon_id, event, detail)
    VALUES (v_coupon.id, v_event, jsonb_build_object('code_version', v_version));

    RETURN jsonb_build_object(
        'ok', TRUE,
        'id', v_coupon.id,
        'event', v_event,
        'code_version', v_version,
        'status', 'active',
        'uses', v_coupon.uses,
        'max_uses', v_coupon.max_uses,
        'uses_left', GREATEST(v_coupon.max_uses - v_coupon.uses, 0),
        'expires_at', v_expires
    );
END;
$$;

REVOKE ALL ON FUNCTION public.mla_issue_pass_coupon(UUID, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mla_issue_pass_coupon(UUID, TEXT) TO service_role;

-- -------------------------------------------------------------- redeem ------

-- The v1 signature took the plaintext code; drop it so no caller can redeem by
-- plaintext any more.
DROP FUNCTION IF EXISTS public.mla_redeem_pass_coupon(
    TEXT, BIGINT, TEXT, TIMESTAMPTZ, TIMESTAMPTZ, NUMERIC, TEXT, JSONB, BIGINT[], TIMESTAMPTZ
);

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

    v_result := public.mla_apply_stacked_pass(
        p_discord_id,
        'player_monthly',
        'manual',
        p_external_ref,
        NULL,
        p_starts_at,
        p_expires_at,
        p_paid_amount,
        p_currency,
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
         NULL, p_expires_at);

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
        'expires_at', p_expires_at,
        'pass_id', v_result ->> 'id'
    );
END;
$$;

REVOKE ALL ON FUNCTION public.mla_redeem_pass_coupon(TEXT, BIGINT, TEXT, TIMESTAMPTZ, TIMESTAMPTZ, NUMERIC, TEXT, JSONB, BIGINT[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mla_redeem_pass_coupon(TEXT, BIGINT, TEXT, TIMESTAMPTZ, TIMESTAMPTZ, NUMERIC, TEXT, JSONB, BIGINT[]) TO service_role;

-- ------------------------------------------------------- refund / revoke ----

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
        'uses', v_uses
    );
END;
$$;

REVOKE ALL ON FUNCTION public.mla_disable_pass_coupon(TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mla_disable_pass_coupon(TEXT, TEXT) TO service_role;

-- Called after the caller revoked the pass value of each ref, so a crash in
-- between leaves the refs visible for the provider's retry. Idempotent.
CREATE OR REPLACE FUNCTION public.mla_finish_coupon_revocation(
    p_coupon_id UUID,
    p_refs TEXT[]
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_count INTEGER := 0;
BEGIN
    IF p_refs IS NULL OR cardinality(p_refs) = 0 THEN
        RETURN jsonb_build_object('ok', TRUE, 'revoked', 0);
    END IF;

    UPDATE public.player_pass_coupon_uses
       SET revoked_at = now()
     WHERE coupon_id = p_coupon_id
       AND revoked_at IS NULL
       AND external_ref = ANY(p_refs);

    GET DIAGNOSTICS v_count = ROW_COUNT;

    IF v_count > 0 THEN
        INSERT INTO public.player_pass_coupon_events (coupon_id, event, detail)
        VALUES (p_coupon_id, 'revoke', jsonb_build_object('revoked', v_count));
    END IF;

    RETURN jsonb_build_object('ok', TRUE, 'revoked', v_count);
END;
$$;

REVOKE ALL ON FUNCTION public.mla_finish_coupon_revocation(UUID, TEXT[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mla_finish_coupon_revocation(UUID, TEXT[]) TO service_role;

-- ------------------------------------------------------------ backfill ------

-- Coupons already minted by v1 keep their (now hashed) code and their used
-- count. Nothing else to do. Yearly guilds that never had a v1 coupon are not
-- backfilled here: coupons require a recorded provider order and the v1
-- migration already covered those.

NOTIFY pgrst, 'reload schema';

-- Record this migration in the ledger so public.schema_version() reports it.
DO $$
BEGIN
    IF to_regclass('public.schema_migrations') IS NOT NULL THEN
        INSERT INTO public.schema_migrations (version)
        VALUES ('2026-12-03T23-59-player-pass-gift-coupons.sql')
        ON CONFLICT (version) DO NOTHING;
    END IF;
END;
$$;
