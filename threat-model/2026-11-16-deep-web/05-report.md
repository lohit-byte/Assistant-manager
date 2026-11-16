# Stage 05 — TM_REPORT

Run: `threat-model/2026-11-16-deep-web/` · model `monster-legends-assistant-web` revision `r05` (parent `r04`)

Mode `deep` · architecture `web` · review scope `security` · methods `[]` · privacy profiles `[]` · project revision `c1ceeda`

> **Inspection coverage (required).** Project revision c1ceeda, working tree clean. Read fully: schema + both migrations, middleware, Next config, auth callback, all three API routes, supabase/data/plans/pricing/discord/setup/constants libs, guild shell, server picker, landing, app layout, overview/billing/settings/setup/aliases pages, bot database/main/billing. Read partially: maze page, team-setup, aliases page, bot maze/team/admin/war. Not read: war page (search only), most UI components and lib utilities, tests, scripts, docs. Secret files (`.env`, `dashboard/.env.local`) and build/log output excluded. No live exploit, authenticated request, webhook replay or browser test was executed. Unmapped/unknown: deployed RLS/grant state, Paddle SDK replay window, GoTrue metadata-write behaviour, edge headers. Full ledger: `processed_inputs` / `unprocessed_inputs` in `00-context.json` (carried in every envelope) and `SYSTEM_UNDER_REVIEW.md`.

This is the machine envelope for the final report. The readable report, action register and inspection coverage are in [`report.md`](report.md).

Scope: Deep web security threat model of the Monster Legends Assistant: Next.js 14 App Router dashboard, Discord bot and Supabase Postgres backend, reviewed at commit c1ceeda (working tree clean).

Threat count: 11 records (7 evidenced weaknesses, 4 design hypotheses); 13 controls, 11 unrated risks, 11 proposed treatments, 11 not_run verification plans, 9 open gaps, 1 unresolved conflict.

Counts describe records, never severity or assurance. No verification was executed.
