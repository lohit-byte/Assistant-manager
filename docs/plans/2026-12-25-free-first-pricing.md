# Free-first pricing Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox syntax for tracking.

**Goal:** Put the free server plan first on the landing page and add a `/pricing` page with a feature comparison and on-page billing.
**Architecture:** Shared comparison/free-plan data module; landing edits; a client-rendered premium page; two small auth/checkout component extensions. Existing checkout APIs and catalogs remain the source of prices and money movement.
**Spec:** docs/design/2026-12-25-free-first-pricing.md

### Task 1: Shared plan comparison data
- Create: `dashboard/lib/plan-comparison.ts`
- Create: `dashboard/tests/plan-comparison.test.ts`
- Export free plan bullets, server comparison sections, and player pass features; read prices from existing catalogs.
- [ ] Write failing test asserting Free includes tracking/setup/aliases/1 team, automations are paid-only, Team is 1 team, Alliance is unlimited, and prices match `PRICING_PLANS`.
- [ ] Implement the module; run that test.

### Task 2: Landing hero and pricing reframe
- Modify: `dashboard/lib/marketing.ts` (hero strings, trial FAQ answer, pricing note)
- Modify: `dashboard/components/landing.tsx`
- [ ] Rebuild hero copy/CTAs and add the free plan strip; keep preview, stats, and error handling.
- [ ] Add free baseline panel above the toggle; paid cards link to `/pricing`; keep all prices/capacity/tags.
- [ ] Leave all other sections unchanged; run landing-facing typecheck via `npm run build` later.

### Task 3: Premium page shell and player purchases
- Create: `dashboard/app/pricing/page.tsx`, `dashboard/components/premium-pricing.tsx`
- Modify: `dashboard/components/player/buy-button.tsx` (optional sign-in return path), `dashboard/app/auth/callback/route.ts` (safe `/pricing` next)
- [ ] Build header, hero, cadence/currency controls, server plan header cards, comparison table, and player pass section.
- [ ] Wire player trial link and BuyButton with return path.

### Task 4: In-page server billing
- In `premium-pricing.tsx`, add server picker dialog, Paddle initialization, Cashfree load, checkout calls, plan-change confirmation and inline errors.
- [ ] Signed-in: choose server then Pay opens provider modal on `/pricing`.
- [ ] Signed-out: OAuth with plan/cadence in `next`, returning to `/pricing`.
- [ ] No-server and API-error paths are usable.

### Task 5: Copy, docs, verification, ship
- Update README/docs references to free pricing and `/pricing` where applicable.
- [ ] `npm test` and `npm run build` pass.
- [ ] Smoke `/` and `/pricing` locally (light/dark, mobile/desktop) and check all prices match.
- [ ] Commit only needed files, push, deploy, and run `ship-check.sh all`.