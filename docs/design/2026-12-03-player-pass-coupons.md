# Gift coupons for the Player Pass (v2, 2026-12-03)

Supersedes the first coupon design of the same day (10 readable codes, no expiry).
The Legend Coins idea is dead: no coin balance, no cash value, no server upgrades.
A coupon is a gift: one free month of the Player Pass per use, with no billing,
no auto-renewal and no payment provider involved in redeeming.

## Rules

| Event | Result |
| --- | --- |
| Paid **yearly** server invoice (Team, Alliance, legacy `elite*`) | one coupon row, idempotent on `(provider, order_id)` |
| Monthly plan or trial | no coupon, ever |
| Uses | Team = 5, Alliance = 10 (legacy yearly = 5) |
| One use | +1 month Player Pass (`player_monthly`, its current USD price of value), no billing |
| Limit reached | coupon becomes `exhausted` (dead) |
| 90 days after the code is issued | coupon expires (`expired`) |
| Refund / chargeback (verified webhook) | coupon `disabled`, its redeemed passes revoked |
| Refund request / pending / failed refund | nothing changes |
| Same Discord user twice on one coupon | refused (`already_used`) |
| Same Discord user, more than 3 gifted months in a rolling 365 days | refused (`yearly_limit`) |
| Player already has an active **paid** pass (or a lifetime manual grant) | refused (`active_pass`) |
| Buyer regenerates a leaked code | old code dies, a new code is issued, used count carries over |

## Security model

* **Only a SHA-256 hash is stored.** `player_pass_coupons.code_hash` is
  `sha256(upper(normalized code))` in lowercase hex. The plaintext exists only in
  the HTTP response that issues/regenerates it. A database dump cannot be turned
  back into working codes.
* **Codes are never listed.** The Billing page shows remaining uses, status and
  expiry. The buyer presses "Get code" / "New code" and sees the value once,
  with a copy button and a "we cannot show it again" warning.
* **Hashing happens in Node** (`node:crypto`), never in SQL and never in the client.
* **Redemption is one transaction.** `mla_redeem_pass_coupon` takes a per-player
  advisory lock, then locks the coupon row `FOR UPDATE`, re-checks status / uses /
  expiry / per-user / yearly cap / active paid pass, and grants the pass through
  `mla_apply_stacked_pass` in the same transaction. Concurrent redemptions of the
  last use serialise: exactly one wins.
* **Rate limits twice:** 5 redemption requests/minute per signed-in Discord user
  in the route (in-process), plus a durable database limit of 10 attempts per
  10 minutes. Issue/regenerate is limited to 10/minute per staff user.
* **Audit trail:** `player_pass_coupon_events` records `issue`, `regenerate`,
  `redeem`, `revoke`, `disable` and `expire` with coupon id, discord id and a
  small JSON detail. Every redemption and revocation is logged. Route handlers
  also `console.log` the coupon id (never the code).
* **Access:** all three coupon tables have RLS on, no client policies, and
  `revoke all` from `anon`/`authenticated`. All RPCs are `SECURITY DEFINER`,
  `service_role` only. The Billing route checks `guild_members.is_staff` (the
  same check checkout uses) before listing, issuing or regenerating.

## Data

```sql
player_pass_coupons
  id uuid pk, guild_id bigint, provider text, order_id text, plan_id text,
  buyer_discord_id bigint, max_uses int, uses int,
  status text check (unissued|active|exhausted|expired|disabled),
  code_hash text unique,            -- null until the buyer presses "Get code"
  code_version int default 0,       -- 1 on first issue, +1 per regeneration
  issued_at timestamptz,            -- first issue; regeneration does NOT reset it
  expires_at timestamptz,           -- issued_at + 90 days
  regenerated_at timestamptz,
  created_at, updated_at, disabled_at
  unique (provider, order_id)       -- webhook idempotency

player_pass_coupon_uses
  id, coupon_id, discord_id, external_ref, pass_id,
  expires_before, expires_after, revoked_at, created_at
  unique (coupon_id, discord_id)    -- one use per player per coupon

player_pass_coupon_attempts        -- durable rate limit, pruned lazily
player_pass_coupon_events          -- audit log
```

Migration of the shipped v1 rows: `code_hash := sha256(upper(code))`,
`issued_at := created_at`, `expires_at := created_at + 90 days`,
`max_uses := per plan`, then the plaintext `code` column is dropped. A code a
player already copied keeps working; the buyer cannot re-read it and must
regenerate if lost.

## RPCs (`service_role` only)

| Function | Purpose |
| --- | --- |
| `mla_pass_coupon_max_uses(p_plan_id)` | 10 for `alliance*`, else 5 |
| `mla_create_pass_coupon(guild, provider, order, plan, buyer)` | idempotent mint, `status='unissued'`, no code |
| `mla_issue_pass_coupon(coupon_id, code_hash)` | issue or regenerate; old hash replaced; `uses` untouched; 90-day expiry anchored at first issue |
| `mla_redeem_pass_coupon(code_hash, discord, ref, starts, expires, amount, currency, ledger, expected_ids, expires_before)` | atomic redeem with every rule above |
| `mla_disable_pass_coupon(provider, order)` | disable after refund, return the pass refs to revoke |
| `mla_finish_coupon_revocation(coupon_id, refs)` | mark uses revoked + log, after the values were revoked |

The pass preview (stacked expiry + ledger) is still computed in TypeScript with
`stackedPassWindow`/`buildLedger`; a stale preview aborts the transaction
without recording a use and the caller retries. Because the redemption refuses an
active paid pass, coupon value only ever stacks on coupon value.

## Webhooks

Paddle `AdjustmentCreated/AdjustmentUpdated` (settled refund/chargeback) and a
successful Cashfree `REFUND_STATUS_WEBHOOK` call
`revokePaddleEntitlement`/`revokeCashfreeOrder`, which expire the guild and call
`disablePassCouponForOrder` before the order claim is released. The coupon side
is idempotent: a replayed refund re-disables, finds nothing to revoke and
returns. A coupon failure fails the delivery so the provider retries. Pending
refunds and refund requests never reach this path.

## UI

* `ServerPassCoupons` (Billing, staff only): one row per coupon with status,
  remaining uses, expiry date, and an "issue"/"regenerate" action. The plaintext
  code is shown once in a copyable panel. Regenerate asks for confirmation
  because the old code stops working immediately.
* `RedeemCouponCard` (Player Hub): code entry + the refusal messages for
  expired, exhausted, already used, yearly limit and active paid pass.
* No mention of coins, cash value, upgrades or auto-renewal anywhere.

## Tests (`dashboard/tests`)

Redemption limit (Team/Alliance), 90-day expiry, concurrency of the last use,
duplicate webhook deliveries, refund/chargeback revocation and its idempotency,
hash-only storage (the RPC never receives plaintext; mint returns no code),
per-player yearly cap, active paid pass refusal, one use per player, regeneration
keeps the used count. Local `node --test` cannot run Postgres, so the RPC is
faked with row-lock semantics; the staging checklist below covers the real
database.

## Staging checklist (needs a database; migration is NOT applied by this change)

1. Apply the migration, then apply it a second time: no error, no duplicate
   coupon, legacy codes still redeem, plaintext column gone.
2. Replay a yearly order webhook: plan unchanged, no second coupon.
3. Issue a Team coupon: 5 uses; Alliance: 10 uses. Monthly invoice mints none.
4. 11th/last+1 redemption returns `exhausted`.
5. Two parallel redemptions of the last use: exactly one pass granted.
6. Same player twice: `already_used`. Fourth redemption in a year:
   `yearly_limit`. Player with an active paid pass: `active_pass`.
7. Backdate `expires_at`: redemption returns `expired`, status flips.
8. Regenerate: old code `not_found`, new code works, `uses` unchanged.
9. Refund: coupon `disabled`, its pass months gone, paid time untouched,
   replayed refund is a no-op.
10. `select event, count(*) from player_pass_coupon_events group by 1` shows
    issue/regenerate/redeem/revoke/disable/expire.
