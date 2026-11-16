# Stage 03 — TM_REVIEWED_MODEL

Run: `threat-model/2026-11-16-deep-web/` · model `monster-legends-assistant-web` revision `r03` (parent `r02`)

Mode `deep` · architecture `web` · review scope `security` · methods `[]` · privacy profiles `[]` · project revision `c1ceeda`

> **Inspection coverage (required).** Project revision c1ceeda, working tree clean. Read fully: schema + both migrations, middleware, Next config, auth callback, all three API routes, supabase/data/plans/pricing/discord/setup/constants libs, guild shell, server picker, landing, app layout, overview/billing/settings/setup/aliases pages, bot database/main/billing. Read partially: maze page, team-setup, aliases page, bot maze/team/admin/war. Not read: war page (search only), most UI components and lib utilities, tests, scripts, docs. Secret files (`.env`, `dashboard/.env.local`) and build/log output excluded. No live exploit, authenticated request, webhook replay or browser test was executed. Unmapped/unknown: deployed RLS/grant state, Paddle SDK replay window, GoTrue metadata-write behaviour, edge headers. Full ledger: `processed_inputs` / `unprocessed_inputs` in `00-context.json` (carried in every envelope) and `SYSTEM_UNDER_REVIEW.md`.

## Challenge and consolidation

Every open threat was challenged against prerequisites, actor capability and claimed controls. Counterevidence coverage is recorded as CV-10..CV-14; the one modification made this stage links T-02 to T-09 (same operator-identity weakness context). No threat was closed or retired.

| Threat | Challenge outcome |
| --- | --- |
| T-01 | No ownership predicate in any read helper or policy; middleware blocks anonymous only. Partial counterevidence: RLS enabled everywhere, guilds INSERT/DELETE revoked. Stays open, high. |
| T-02 | Writes are client-helper driven and policy is plan-scoped only. Counterevidence: subscription columns revoked, war_logs write-denied. Stays open, high. |
| T-03 | Global maze ladder save is staff-gated only and global tables are intentionally unlocked; admin-only calendar card is UI only. Stays open, high. |
| T-04 | Signatures verified correctly (counterevidence), but no timestamp window and single-order idempotency remain; Paddle fallback needs an unmapped price. Stays open, medium. |
| T-05 | No auth/rate-limit code and middleware does not cover /api. Amount is server-derived so price tampering not found. Stays open, medium. |
| T-06 | Depends on GoTrue metadata-write behaviour not testable from repo; identity preference order is a real design flaw. Stays open, low. |
| T-07 | Bare-id mutations with no tenant join; UI guards only. Stays open, high (family root shared with T-01). |
| T-08 | Premium write lock is the only server-side control and is plan-only; UI authority is bypassable. Stays open, high (root cause). |
| T-09 | Hardcoding and client exposure are observed; impact depends on account compromise. MAZE_ADMIN_IDS override is partial counterevidence. Stays open, medium. |
| T-10 | No headers/rate limits in repo; edge may compensate. Stays open, medium (low impact). |
| T-11 | Origin prefix blocks the obvious open redirect; no allow-list and no test. Stays open but low. |

### Conflict preserved

`CF-01`: Two committed comments disagree about where tenant enforcement lives: schema.sql says staff/captain scoping is enforced by the UI and calls that the documented trust model, while the 2026-11-16 migration says hiding buttons would not stop a determined user and that Postgres itself refuses writes. Both statements are design claims in the same repository.

### Gaps still open

- `G-01` Whether the committed RLS/GRANT/premium-lock migrations are actually applied to the live Supabase project is unknown; the review saw only repository SQL.
- `G-02` No live exploit execution was performed: no raw PostgREST request with a session JWT, no webhook replay, no browser test. All findings are code/migration observations.
- `G-03` Whether this Supabase/GoTrue version lets a user overwrite reserved user_metadata fields (provider_id/sub) is unverified; the SDK and hosted project were not exercised.
- `G-04` Paddle SDK webhook unmarshal was not inspected for timestamp tolerance or replay cache; only the call site was read.
- `G-05` The caller brief named unauthenticated /player public pages, /player/admin and an /api/paddle/create-order route; none exist at c1ceeda (only /api/cashfree/create-order and /api/paddle/webhook). Those focus areas could not be assessed on this revision.
- `G-06` In-scope files were not all fully read: war page, most UI components and lib utilities, large parts of bot war.py/maze.py and all tests/scripts/docs.
- `G-07` The review assumes standard Supabase default table privileges for the anon/authenticated roles; repository SQL does not show the baseline GRANT statements, only the guilds REVOKE/GRANT.
- `G-08` The live Paddle price catalogue is unknown; the customData fallback only matters if the account can complete a transaction with a price id not in PRICING_PLANS.
- `G-09` Production environment configuration and secrets were excluded from evidence (root .env, dashboard/.env.local); deployment headers and provider modes are unknown.
