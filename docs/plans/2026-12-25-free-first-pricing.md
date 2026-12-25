# Product-first landing and all-plan pricing page: Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox syntax for tracking.

**Goal:** Keep the landing product-first in the order what the bot is -> what it can do -> who it is for -> how to get it, show the free tier at the get-started stage, and provide a separate `/pricing` page with every plan, feature availability and on-page checkout.
**Architecture:** Shared comparison data; landing copy and section order; a client-rendered `/pricing` page with a four-plan comparison matrix and existing checkout APIs.
**Spec:** docs/design/2026-12-25-free-first-pricing.md

### Task 1: Shared plan comparison data
- Create: `dashboard/lib/plan-comparison.ts`
- Create: `dashboard/tests/plan-comparison.test.ts`
- Export free plan bullets, three server comparison groups with a `player` column, and the all-plan `PLAN_COMPARISON`; read prices from existing catalogues.
- [x] Test asserts the free/paid split, team limits, Player Pass exclusivity and plan id mapping.
- [x] Implement and run the tests.

### Task 2: Landing hero, narrative order and pricing
- Modify: `dashboard/lib/marketing.ts` (original hero strings, corrected trial FAQ and pricing note)
- Modify: `dashboard/components/landing.tsx`
- [x] Restore the original hero catchphrase, lede, CTAs and trust strip; remove the hero free strip.
- [x] Order the page: hero -> audience/features -> how it works -> pricing.
- [x] Keep the free baseline panel at the get-started stage and the paid summary cards linking to `/pricing`; keep the Individual Pass trial sign-in.
- [x] Leave the other sections' information unchanged.

### Task 3: Premium page with all plans and on-page billing
- Create: `dashboard/app/pricing/page.tsx`, `dashboard/components/premium-pricing.tsx`
- Modify: `dashboard/components/player/buy-button.tsx` (optional sign-in return path), `dashboard/app/auth/callback/route.ts` (safe `/pricing` next)
- [x] Header, hero, cadence/currency controls, server plan cards, all-plan comparison matrix (Free, Team, Alliance, Player Pass) and player pass section.
- [x] Mobile comparison rows show every plan without clipping.
- [x] Server checkout: server picker, Paddle/Cashfree, plan-change confirmation, inline errors.
- [x] Player trial link and Buy buttons with return path.

### Task 4: Documentation, verification and ship
- Update README/docs.
- [x] `npm test` and `npm run build` pass.
- [x] Browser smoke `/` and `/pricing` (light/dark, mobile/desktop) and check prices.
- [x] Commit only needed files, push, deploy and run `ship-check.sh all`.