# Free-first pricing and premium plans page

Date: 2026-12-25. Approved approach: plan B, extended with a dedicated premium page.

## Goal

Someone landing on drlohithealth.com should see that the server war tracker is free before they meet a price. All prices stay visible. Paid plans move behind a dedicated `/pricing` page where the features are compared in a table and the purchase can be completed without going to the server billing page.

## What is actually free (source of truth)

- Free server plan, forever: war clock and war board, attack log and history, server setup and war channels, aliases, one team, dashboard access, basic commands (`!war`, `!help`, `!pass`, `!island`), and player-trial commands.
- Paid server automations: automatic war phase pings, missing-attack reminders, live-board refreshes, absence exemptions, warnings, `!maze`, `!race`.
- Team is a paid upgrade for one team; Alliance is a paid upgrade for unlimited teams. Both add every automations.
- Player Pass has no free tier. It starts with its own 14-day trial, then is paid monthly or yearly.

## Landing page (`components/landing.tsx`)

### Hero

- Keep the interactive war timer / race / maze preview on the right; do not remove information.
- New free-first headline (`War tracking is free. Automations are optional.`), lede naming what is free, and a compact `$0` Free plan strip with the four kept items (war board, setup, aliases, 1 team).
- Primary CTA for signed-out visitors becomes `Add to Discord — free` (bot invite, no card). Secondary CTA is `Compare paid plans` -> `/pricing`. Signed-in visitors keep `Open dashboard` plus `Compare paid plans`.
- Trust strip: free war tracking forever, no card, automations and Player Pass have a 14-day trial.
- The three product stats and preview tabs stay.

### Pricing section

- Intro says war tracking is free forever; automations and Player Pass have a 14-day trial with no card.
- A full-width Free baseline panel sits above the billing toggle: name, `$0`, `No card. No expiry.`, four features, and the primary `Add to Discord — free` CTA. It does not change when Monthly/Yearly is toggled.
- Below it: `Need it on autopilot?` + short line, then the existing Monthly/Yearly toggle and three price cards with their prices, capacity lines and tags intact.
- Every paid card CTA now links to `/pricing?plan=<id>&cadence=<month|year>` instead of starting sign-in on the landing page.
- Add one quiet link from the free panel to `/pricing` (`Compare all plans`).

### Everything else

- Features, how-it-works, audience walkthrough, questions, final CTA and footer are unchanged.
- Only stale copy that contradicts the free plan is corrected: the trial FAQ answer and the pricing note.

## Premium page `/pricing`

- New public route `app/pricing/page.tsx` wrapping a client component `components/premium-pricing.tsx`.
- Public header: Wordmark -> `/`, theme toggle, `Add to Discord`, Sign in / Open app.
- Hero: `Free war tracking. Paid autopilot.` plus a short explanation and the free `Add to Discord — free` action.
- Controls: Monthly/Yearly and USD/INR.
- Server section: three plan columns (Free, Team, Alliance) at the top with price and CTA, followed by a comparison table grouped into Tracking and Automations. Free is marked as the baseline.
  - Free CTA opens the bot invite.
  - Team/Alliance CTA opens a `Which server?` dialog. Signed-out visitors are sent through Discord sign-in and return to `/pricing` with their plan and cadence preserved.
  - Selecting a server starts the existing Paddle (USD) or Cashfree (INR) checkout. A 409 plan-change confirmation shows a confirm dialog and retries with `confirmPlanChange: true`. Errors appear inline.
- Player section: Individual Pass features, both prices, `Start 14-day free trial` -> `/player`, and Buy buttons that use the existing Player Pass checkout (sign-in returns to `/pricing`).
- No prices are hardcoded in the new page; they come from `PRICING_PLANS` and `PLAYER_PLANS`. The comparison rows live in one new data module shared by the landing panel and the premium page.
- Mobile: plan columns stack above the table; the feature table scrolls horizontally with the feature column readable.

## Billing constraints

- Existing APIs stay the money boundary: `/api/paddle/guild-intent`, `/api/cashfree/create-order`, `/api/paddle/checkout`, `/api/cashfree/player-order`. No new checkout API.
- The auth callback currently ignores `next` unless it starts with `/player`. It will allow safe `/pricing` paths and keep `/choose` as the default for everything else.
- The server picker uses `/api/guild/mine`; if the visitor has no server with the bot, the dialog offers the invite link.
- Player Pass purchase buttons get an optional sign-in return path so the visitor stays on `/pricing`.

## Non-goals

- No new free tier for Player Pass.
- No changes to plan prices, features, coupons, webhooks or stacking rules.
- No redesign of the dashboard billing page.

## Verification

- `npm test` in `dashboard/` (new comparison data test).
- `npm run build` in `dashboard/`.
- Browser smoke on `/` and `/pricing` in light and dark themes at mobile and desktop widths; pricing values match the billing page.
- Ship through the repo release pipeline.