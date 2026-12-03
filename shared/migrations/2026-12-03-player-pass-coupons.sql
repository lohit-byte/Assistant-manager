-- 2026-12-03-player-pass-coupons.sql
--
-- Player Pass coupons replace the Legend Coins draft (which was never applied
-- to any database). One coupon is created per paid YEARLY server invoice (Team,
-- Alliance or legacy yearly); monthly plans get none. A coupon holds 10 uses of
-- one monthly Player Pass. Each Discord user may use a coupon once.
--
-- Safety model:
--   * (provider, order_id) is UNIQUE, so a replayed/duplicated webhook creates
--     nothing new and a failed creation can be retried.
--   * uses are counted under a row lock inside mla_redeem_pass_coupon together
--     with the pass grant, so the 10th use is the last one even under a race.
--   * (coupon_id, discord_id) is UNIQUE: one use per Discord user per coupon.
--   * the pass grant runs through mla_apply_stacked_pass in the same
--     transaction, so a failed grant records no use and never shortens a pass.
--   * RLS is on with no client policies; tables and functions are service_role
--     only (the dashboard reads/writes through the service client).
--   * redemption needs a signed-in Discord user; there is no checkout, payment
--     provider or order involved in redeeming.

-- ---------------------------------------------------------------- tables ----

create table if not exists public.player_pass_coupons (
  id                uuid primary key default gen_random_uuid(),
  -- 20 random hex characters, shown grouped for reading. Regenerable in place
  -- only by staff SQL; the dashboard never stores a hash (the buyer must be
  -- able to read the code again, so the value is kept and access is enforced
  -- by RLS + service-role-only routes).
  code              text not null unique,
  guild_id          bigint,
  provider          text not null check (provider in ('paddle', 'cashfree', 'backfill')),
  order_id          text,
  plan_id           text,
  buyer_discord_id  bigint,
  max_uses          integer not null default 10 check (max_uses between 1 and 100),
  uses              integer not null default 0 check (uses >= 0),
  status            text not null default 'active'
                    check (status in ('active', 'exhausted', 'disabled')),
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  disabled_at       timestamptz,
  constraint player_pass_coupons_order_key unique (provider, order_id),
  constraint player_pass_coupons_uses_within_max check (uses <= max_uses)
);

create index if not exists player_pass_coupons_guild_idx
  on public.player_pass_coupons (guild_id);

create table if not exists public.player_pass_coupon_uses (
  id             uuid primary key default gen_random_uuid(),
  coupon_id      uuid not null references public.player_pass_coupons(id) on delete cascade,
  discord_id     bigint not null,
  -- The pass row's external_ref, so a refund can remove exactly this grant's
  -- value from the stacked pass instead of cutting the whole term.
  external_ref   text not null,
  pass_id        bigint,
  expires_before timestamptz,
  expires_after  timestamptz,
  created_at     timestamptz not null default now(),
  constraint player_pass_coupon_uses_once unique (coupon_id, discord_id)
);

create index if not exists player_pass_coupon_uses_discord_idx
  on public.player_pass_coupon_uses (discord_id);

-- Redemption attempts, used for the durable rate limit (a serverless instance's
-- in-memory limiter is best effort only). One row per attempt, pruned lazily.
create table if not exists public.player_pass_coupon_attempts (
  id          bigint generated always as identity primary key,
  discord_id  bigint not null,
  attempted_at timestamptz not null default now()
);

create index if not exists player_pass_coupon_attempts_lookup_idx
  on public.player_pass_coupon_attempts (discord_id, attempted_at desc);

-- ------------------------------------------------------------------- RLS ----

alter table public.player_pass_coupons enable row level security;
alter table public.player_pass_coupon_uses enable row level security;

revoke all on table public.player_pass_coupons from anon, authenticated;
revoke all on table public.player_pass_coupon_uses from anon, authenticated;
revoke all on table public.player_pass_coupon_attempts from anon, authenticated;

alter table public.player_pass_coupon_attempts enable row level security;

-- --------------------------------------------------------------- helpers ----

-- 20 hex characters (80 random bits). pgcrypto lives in the `extensions`
-- schema on Supabase; the md5 fallback keeps the migration runnable where the
-- extension is installed elsewhere.
create or replace function public.mla_generate_pass_coupon_code()
returns text
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  value text;
begin
  begin
    value := upper(encode(extensions.gen_random_bytes(16), 'hex'));
  exception when others then
    value := upper(md5(random()::text || clock_timestamp()::text || gen_random_uuid()::text));
  end;
  return substr(value, 1, 20);
end;
$$;

-- Create the coupon for one paid yearly order. Idempotent on (provider, order):
-- re-running the webhook returns the existing coupon instead of a second one.
create or replace function public.mla_create_pass_coupon(
  p_guild_id bigint,
  p_provider text,
  p_order_id text,
  p_plan_id text default null,
  p_buyer_discord_id bigint default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_coupon public.player_pass_coupons%rowtype;
  v_created boolean := false;
begin
  if p_order_id is null or btrim(p_order_id) = '' then
    return jsonb_build_object('error', 'missing_order');
  end if;

  insert into public.player_pass_coupons
    (code, guild_id, provider, order_id, plan_id, buyer_discord_id)
  values
    (public.mla_generate_pass_coupon_code(), p_guild_id, p_provider, p_order_id,
     p_plan_id, p_buyer_discord_id)
  on conflict (provider, order_id) do nothing;

  if found then
    v_created := true;
  end if;

  select * into v_coupon
  from public.player_pass_coupons
  where provider = p_provider and order_id = p_order_id
  for update;

  if not found then
    return jsonb_build_object('error', 'not_created');
  end if;

  return jsonb_build_object(
    'created', v_created,
    'id', v_coupon.id,
    'code', v_coupon.code,
    'status', v_coupon.status,
    'uses', v_coupon.uses,
    'max_uses', v_coupon.max_uses
  );
end;
$$;

-- Redeem one use: lock the coupon, enforce status/uses/per-user, then grant the
-- monthly Player Pass in the SAME transaction. The caller passes a prepared
-- stacked pass (expiry + ledger + expected active row ids); if another grant
-- changed those rows in the meantime mla_apply_stacked_pass reports stale and
-- this function returns stale without recording a use, so the caller can retry.
create or replace function public.mla_redeem_pass_coupon(
  p_code text,
  p_discord_id bigint,
  p_external_ref text,
  p_starts_at timestamptz,
  p_expires_at timestamptz,
  p_paid_amount numeric,
  p_currency text,
  p_ledger jsonb,
  p_expected_ids bigint[],
  p_expires_before timestamptz default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_coupon public.player_pass_coupons%rowtype;
  v_result jsonb;
  v_uses integer;
  v_attempts integer;
begin
  if p_discord_id is null or p_external_ref is null or btrim(p_external_ref) = '' then
    return jsonb_build_object('error', 'invalid');
  end if;

  -- Durable rate limit: at most 10 attempts per Discord user per 10 minutes.
  -- Recorded before validation so guessing codes is limited too.
  delete from public.player_pass_coupon_attempts
  where discord_id = p_discord_id and attempted_at < now() - interval '1 day';

  insert into public.player_pass_coupon_attempts (discord_id) values (p_discord_id);

  select count(*) into v_attempts
  from public.player_pass_coupon_attempts
  where discord_id = p_discord_id and attempted_at > now() - interval '10 minutes';

  if v_attempts > 10 then
    return jsonb_build_object('error', 'rate_limited');
  end if;

  -- The row lock serialises every redemption of this coupon: uses can never
  -- exceed max_uses, and the same user cannot slip two uses through.
  select * into v_coupon
  from public.player_pass_coupons
  where code = upper(btrim(p_code))
  for update;

  if not found then
    return jsonb_build_object('error', 'not_found');
  end if;
  if v_coupon.status = 'disabled' then
    return jsonb_build_object('error', 'disabled');
  end if;
  if v_coupon.status = 'exhausted' or v_coupon.uses >= v_coupon.max_uses then
    return jsonb_build_object('error', 'exhausted');
  end if;
  if exists (
    select 1 from public.player_pass_coupon_uses u
    where u.coupon_id = v_coupon.id and u.discord_id = p_discord_id
  ) then
    return jsonb_build_object('error', 'already_used');
  end if;

  v_result := public.mla_apply_stacked_pass(
    p_discord_id,
    'player_monthly',
    'manual',
    p_external_ref,
    null,
    p_starts_at,
    p_expires_at,
    p_paid_amount,
    p_currency,
    p_ledger,
    p_expected_ids
  );

  if v_result ? 'stale' then
    return jsonb_build_object('stale', true, 'activeIds', v_result -> 'activeIds');
  end if;

  v_uses := v_coupon.uses + 1;

  insert into public.player_pass_coupon_uses
    (coupon_id, discord_id, external_ref, pass_id, expires_before, expires_after)
  values
    (v_coupon.id, p_discord_id, p_external_ref, (v_result ->> 'id')::bigint,
     p_expires_before, p_expires_at);

  update public.player_pass_coupons
  set uses = v_uses,
      status = case when v_uses >= max_uses then 'exhausted' else 'active' end,
      updated_at = now()
  where id = v_coupon.id;

  return jsonb_build_object(
    'ok', true,
    'coupon_id', v_coupon.id,
    'uses_left', v_coupon.max_uses - v_uses,
    'expires_at', p_expires_at,
    'pass_id', v_result ->> 'id'
  );
end;
$$;

-- Disable a coupon after a refund/chargeback and return the pass refs to
-- revoke. The caller removes exactly those refs' value from each stacked pass
-- (never the whole term), then the coupon stays dead.
create or replace function public.mla_disable_pass_coupon(
  p_provider text,
  p_order_id text
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_coupon public.player_pass_coupons%rowtype;
  v_uses jsonb;
begin
  select * into v_coupon
  from public.player_pass_coupons
  where provider = p_provider and order_id = p_order_id
  for update;

  if not found then
    return jsonb_build_object('found', false);
  end if;

  update public.player_pass_coupons
  set status = 'disabled',
      disabled_at = coalesce(disabled_at, now()),
      updated_at = now()
  where id = v_coupon.id;

  select coalesce(jsonb_agg(jsonb_build_object(
           'external_ref', u.external_ref,
           'discord_id', u.discord_id::text
         )), '[]'::jsonb)
  into v_uses
  from public.player_pass_coupon_uses u
  where u.coupon_id = v_coupon.id;

  return jsonb_build_object(
    'found', true,
    'id', v_coupon.id,
    'uses', v_uses
  );
end;
$$;

-- --------------------------------------------------------------- grants ----

revoke all on function public.mla_generate_pass_coupon_code() from public, anon, authenticated;
revoke all on function public.mla_create_pass_coupon(bigint, text, text, text, bigint) from public, anon, authenticated;
revoke all on function public.mla_redeem_pass_coupon(text, bigint, text, timestamptz, timestamptz, numeric, text, jsonb, bigint[], timestamptz) from public, anon, authenticated;
revoke all on function public.mla_disable_pass_coupon(text, text) from public, anon, authenticated;

grant execute on function public.mla_generate_pass_coupon_code() to service_role;
grant execute on function public.mla_create_pass_coupon(bigint, text, text, text, bigint) to service_role;
grant execute on function public.mla_redeem_pass_coupon(text, bigint, text, timestamptz, timestamptz, numeric, text, jsonb, bigint[], timestamptz) to service_role;
grant execute on function public.mla_disable_pass_coupon(text, text) to service_role;

-- --------------------------------------------------------------- backfill ---
--
-- Every guild that is on an active, paid, yearly plan today gets ONE coupon,
-- linked to its most recent recorded order, exactly once: the unique
-- (provider, order_id) key plus this guard makes a rerun a no-op.
-- Guilds on a yearly plan with no processed order (manual/comped grants) get
-- nothing: there is no payment to link, and the rule covers paid plans only.

do $$
declare
  r record;
begin
  for r in
    select distinct on (o.guild_id)
           o.guild_id, o.provider, o.order_id, o.discord_id, g.plan
    from public.processed_orders o
    join public.guilds g on g.guild_id = o.guild_id
    where o.guild_id is not null
      and (g.plan like '%\_yearly' escape '\' or g.plan = 'elite')
      and g.premium_status = 'premium'
      and (g.premium_ends_at is null or g.premium_ends_at > now())
    order by o.guild_id, o.processed_at desc
  loop
    if not exists (
      select 1 from public.player_pass_coupons c
      where c.provider = r.provider and c.order_id = r.order_id
    ) then
      insert into public.player_pass_coupons
        (code, guild_id, provider, order_id, plan_id, buyer_discord_id)
      values
        (public.mla_generate_pass_coupon_code(), r.guild_id, r.provider,
         r.order_id, r.plan, r.discord_id);
    end if;
  end loop;
end;
$$;

notify pgrst, 'reload schema';

-- Record this migration in the ledger so public.schema_version() reports it.
do $$
begin
    if to_regclass('public.schema_migrations') is not null then
        insert into public.schema_migrations (version)
        values ('2026-12-03-player-pass-coupons.sql')
        on conflict (version) do nothing;
    end if;
end;
$$;
