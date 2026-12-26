# Product-first landing and all-plan pricing page

Date: 2026-12-25. Revised after review: the hero stays product-first; the free plan is shown at the get-started stage.

## Goal

A visitor should learn what the bot is, what it can do, who it is for, and how to get it, in that order. The free plan is shown when the page explains how to get the bot, not in the hero. All premium plans and their full feature availability live on `/pricing`, where checkout happens on the same page.

## What is actually free (source of truth)

- Free server plan, forever: war clock and war board, scheduled war reminders (phase and missing-attack pings), attack log and history, aliases, one team, basic commands (`!war`, `!help`, `!pass`, `!island`), and player-trial commands. Free reminders need only `!war defence ends`/`!war attack ends` and `!alias sync` (no dashboard).
- Paid server plan: dashboard, server setup and war channels, live-board refreshes, absence exemptions, warnings, `!maze`, `!race`, extra teams on Alliance.
- Team is a paid upgrade for one team; Alliance adds unlimited teams. Both add the paid dashboard and automations.
- Player Pass has no free tier. It starts with its own 14-day trial, then is paid monthly or yearly.

## Landing page (`components/landing.tsx`)

### Hero

- Restore the original product-first hero: `Run your team wars and mazes without spreadsheets.`, the original lede, `Start 14-day free trial` primary, `Add to Discord` text link, and the original trust strip.
- Remove the hero free-plan strip and free-first headline. Keep the interactive war timer / race / maze preview and the product stats.

### Narrative order

1. Hero: what the bot is, plus the live preview of what it does.
2. `AudienceAndWalkthrough` (`#features`): capabilities and who it is for.
3. How it works: the three steps for getting it.
4. Pricing: the free tier first, then the paid summary cards that open `/pricing`.
5. Questions, final CTA and footer stay where they are.

### Pricing section

- Keep the free baseline panel: `$0`, `No card. No expiry.`, the four free features, and the `Add to Discord — free` CTA. It sits at the get-started stage so a visitor can be satisfied before looking at prices.
- Keep the paid summary cards with their prices, capacity lines, tags and Monthly/Yearly toggle. Server plan cards open `/pricing?plan=<id>&cadence=<month|year>`; the Individual Pass card keeps its direct trial sign-in.
- Pricing intro states that war tracking is free and paid plans/trials start with a 14-day trial.

### Copy

- Only stale copy that contradicts the free plan is corrected: the trial FAQ answer and the pricing note. The rest of the page content is unchanged.

## Premium page `/pricing`

- Public route `app/pricing/page.tsx` wrapping `components/premium-pricing.tsx`.
- Public header: Wordmark -> `/`, theme toggle, Sign in / Open app.
- Plan cards for Free, Team and Alliance with prices and CTAs, plus the Player Pass section with prices, trial and buy actions.
- One comparison matrix with four plan columns: Free, Team, Alliance, Player Pass. Rows are grouped into Tracking, Automations and Player Pass. Every row is marked included or not included for every plan, so server-only features show as unavailable on Player Pass and personal DMs show as unavailable on server plans.
- Free CTA opens the bot invite. Team/Alliance CTA opens a `Which server?` dialog; signed-out visitors go through Discord sign-in and return to `/pricing` with plan and cadence preserved. Cashfree (INR) or Paddle (USD) checkout opens on the same page. A 409 plan-change confirmation closes the server picker and asks for confirmation, then retries with `confirmPlanChange: true`.
- Player Pass section keeps the trial link to `/player` and Buy buttons using the existing Player Pass checkout.
- Mobile: instead of a clipped or horizontally scrolling table, each feature row shows its label and a four-column included/not-included row under it.
- Prices come from `PRICING_PLANS` and `PLAYER_PLANS`; comparison rows live in `lib/plan-comparison.ts`.

## Billing constraints

- Existing APIs stay the money boundary: `/api/paddle/guild-intent`, `/api/cashfree/create-order`, `/api/paddle/checkout`, `/api/cashfree/player-order`.
- The auth callback allows safe `/pricing` return paths and keeps `/choose` as the default.
- The server picker uses `/api/guild/mine`; if the visitor has no server with the bot, the dialog offers the invite link.
- `BuyButton` accepts an optional sign-in return path so player purchases stay on `/pricing`.

## Non-goals

- No new free tier for Player Pass.
- No changes to plan prices, features, coupons, webhooks or stacking rules.
- No redesign of the dashboard billing page.
- The visual reference screenshots only informed the plan/comparison structure; the implementation uses this site's existing design system.

## Verification

- `npm test` in `dashboard/`.
- `npm run build` in `dashboard/`.
- Browser smoke on `/` and `/pricing` in light and dark themes at mobile and desktop widths.
- Ship through the repo release pipeline.
