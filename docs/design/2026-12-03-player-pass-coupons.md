# Player Pass coupons (2026-12-03)

Replaces the Legend Coins draft, which was never applied to any database. One
coupon per paid **yearly** server invoice; each coupon is worth **10 monthly
Player Passes**, one per Discord user, redeemed with no checkout.

## Rules

| Event | Result |
| --- | --- |
| Paid yearly invoice (Team, Alliance, legacy `elite_yearly`/`elite`) | 1 coupon, idempotent on `(provider, order_id)` |
| Monthly invoice | no coupon |
| Renewal (each yearly invoice) | new coupon |
| Coupon use | +1 monthly Player Pass, stacked by value (never shortens an active pass) |
| 10th use | coupon becomes `exhausted` |
| Same Discord user again | `already_used` |
| Refund / chargeback | coupon `disabled`; only the pass time it granted is removed |
| Backfill | one coupon per active paid yearly guild, linked to its latest order, once |

Codes are 20 random hex characters (80 bits), stored so the buyer/admins can
read them again, and only reachable through service-role routes guarded by the
guild staff check (`guild_members.is_staff`, same check as checkout).

## Data

- `player_pass_coupons` — `code` unique, `(provider, order_id)` unique, `uses`/
  `max_uses`, `status` active/exhausted/disabled, guild, plan, buyer.
- `player_pass_coupon_uses` — one row per use, `(coupon_id, discord_id)` unique,
  plus the pass `external_ref` and expiry before/after so a refund can remove
  exactly that grant.
- `player_pass_coupon_attempts` — durable rate limit (10 attempts / 10 min /
  Discord user), pruned lazily.

All three have RLS on, no client policies, and all grants revoked from `anon` /
`authenticated`.

## RPCs (SECURITY DEFINER, service_role only)

| Function | Purpose |
| --- | --- |
| `mla_generate_pass_coupon_code()` | 20-char random code (pgcrypto, md5 fallback) |
| `mla_create_pass_coupon(guild, provider, order, plan, buyer)` | idempotent mint; returns existing on replay |
| `mla_redeem_pass_coupon(code, discord, ref, starts, expires, amount, currency, ledger, expected_ids, expires_before)` | row-locks the coupon, checks status/uses/per-user, calls `mla_apply_stacked_pass` **in the same transaction**, records the use; returns `stale` without writing if another grant moved the pass |
| `mla_disable_pass_coupon(provider, order)` | disable after refund; returns the pass refs to revoke |

The stacking pre-computation happens in TypeScript (`previewCouponPass`) using
the same `stackedPassWindow`/`buildLedger` helpers as paid grants; a stale
preview is retried by the caller, exactly like the paid webhook path.

## Webhooks

After the plan is applied (and on the duplicate-delivery branch), Paddle and
Cashfree call `ensureYearlyPassCoupon`. It is outside the release-on-error
block, so a coupon failure returns 500 without releasing the order claim: the
provider retries, the plan is not extended twice, and the replay branch mints
the coupon. Refund/chargeback paths call `disablePassCouponForOrder` before
expiring the guild; a write failure releases the adjustment claim so the
provider retries.

## Backfill

The migration creates one coupon for every guild with `premium_status =
'premium'`, an unexpired `premium_ends_at`, a `*_yearly` (or legacy `elite`)
plan, and a recorded `processed_orders` row — linked to that guild's latest
order. Yearly guilds with no order (manual/comped grants) get nothing. The
unique `(provider, order_id)` key makes a rerun a no-op.

## Verification

Local (no Postgres can run in this PRoot environment):

- `npx tsc --noEmit` — clean.
- `npm test` — 153 tests pass, including: replay returns the same coupon;
  monthly mints nothing; same user twice; last use cannot be handed out twice;
  stale preview retried; failed grant records nothing; refund disables and
  removes only the coupon pass value; refund with no coupon is a no-op;
  deploy-before-migration is skipped.
- `pglast` parses the migration (26 statements) and all 4 PL/pgSQL bodies.

Staging checklist (requires a database):

1. Apply `2026-12-03-player-pass-coupons.sql`; apply it a second time — no error,
   no duplicate coupon.
2. Replay a yearly order webhook — plan unchanged, no second coupon.
3. Redeem with 10 different Discord ids; the 11th returns `exhausted`.
4. Redeem the same coupon twice as one Discord id — second returns `already_used`.
5. Run two redemptions of the last use in parallel — exactly one pass is granted.
6. Revoke the pass write mid-redemption — no use row, coupon count unchanged.
7. Refund the yearly order — coupon `disabled`, pass shortened by exactly the
   coupon value, paid time untouched.
8. Re-run the backfill block — no new coupons.

## Known limits

- Backfill links to a recorded provider order; legacy/comped yearly guilds have
  no order and get no coupon by design.
- The buyer is the staff member who checked out and views the code on Billing;
  no buyer id is stored (the v2 Paddle intent / `_u<id>` order suffix from the
  coins draft were removed with the rest of the coin plumbing).
- `processed_orders` has no plan column, so the backfill uses the guild's
  current `plan`; ongoing invoices use the paid price's plan id.
