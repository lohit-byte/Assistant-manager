# Lock the Door: coupon debt (2026-12-09)

Extends the gift-coupon design (`2026-12-03-player-pass-coupons.md`). A refund or
chargeback keeps its coupons disabled, but gifted Player Pass time a player has
already used cannot be clawed back. This rule books that missing value against
the payer and closes the door until it is settled.

## Rules

| Event | Result |
| --- | --- |
| Refund/chargeback on a yearly invoice with unused gifted time | pass time is revoked (existing behaviour), no debt |
| Refund/chargeback on a yearly invoice whose gifted time was partly/fully used | debt = gift price minus the value actually recovered |
| Debt row | one per coupon use, USD, idempotent per (coupon, use ref) |
| Debtor account | coupon buyer (`buyer_discord_id`); server owner when the coupon predates buyer capture; unattributed row when neither is known |
| While a debt is open | account cannot start a Player Pass or server plan checkout, cannot redeem a coupon, and gets no new coupon minted on renewal |
| Settlement | operator console: debt marked settled with a note once the money was recovered by hand |
| Unsettled debt | blocks purchases only; it is not a ban and does not touch the player's current pass |

Value: one gift month is one monthly Player Pass priced in USD
(`PLAYER_PLANS.player_monthly.prices.USD`, currently 1.99). Gift time is always
the monthly pass, so a month's worth is `price`; a partial month is prorated by
the days a revocation actually removed from the active pass.

## Why the buyer, not the redeemer

The fraud is the payer taking the money back after the benefit was consumed. Gift
recipients are usually other players and must not be punished. The buyer is
signed into the guild purchase intent (Paddle) and recorded on the coupon; for
older coupons or the Cashfree rail the server owner is the fallback. When no
account can be attributed the row is still stored (discord_id NULL) so an
operator sees it.

## Data

`player_pass_coupon_debt`: id, discord_id, coupon_id, external_ref, order_id,
plan_id, amount_usd, reason, detail jsonb, created_at, settled_at, settled_note.
Unique (coupon_id, external_ref) makes webhook retries idempotent.

Functions: `mla_record_coupon_debt` (service role), `mla_coupon_debt_balance`
(service role, read by the checkout/redemption gates), `mla_settle_coupon_debt`
(authenticated, re-checks `is_player_admin()`).

## Hardening in the same migration

* `mla_redeem_pass_coupon` derives the pass window from the ledger it is handed
  instead of trusting the caller's expiry/amount; the gift rate is fixed in SQL
  and capped at three gifted months.
* `player_pass_coupons.status` now defaults to `unissued`.

## Blocking points

`/api/paddle/checkout`, `/api/cashfree/player-order`,
`/api/paddle/guild-intent`, `/api/cashfree/create-order`,
`/api/coupons/redeem`, and coupon minting in both webhooks.

## Operator console

`/operator/passes` gains a "Coupon debts" card: open balances, the order and
coupon they came from, and a settle action with a confirmation and note.

## Residual

* Cashfree guild orders do not carry a buyer id, so their debts fall back to the
  server owner.
* An account can dodge the block by paying from another Discord account; the
  settlement record still names the debtor. **Accepted 2026-12-09:** we are not
  building IP/device/payment-instrument tracking for this. The limitation is
  marked with a TODO in `dashboard/lib/coupon-debt.ts`; revisit only if
  alt-account refund abuse appears in the debt list.
* Pre-2026-12-09 coupons have no buyer and may end up unattributed.
