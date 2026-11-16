# Stage 02 — TM_ANALYSIS

Run: `threat-model/2026-11-16-deep-web/` · model `monster-legends-assistant-web` revision `r02` (parent `r01`)

Mode `deep` · architecture `web` · review scope `security` · methods `[]` · privacy profiles `[]` · project revision `c1ceeda`

> **Inspection coverage (required).** Project revision c1ceeda, working tree clean. Read fully: schema + both migrations, middleware, Next config, auth callback, all three API routes, supabase/data/plans/pricing/discord/setup/constants libs, guild shell, server picker, landing, app layout, overview/billing/settings/setup/aliases pages, bot database/main/billing. Read partially: maze page, team-setup, aliases page, bot maze/team/admin/war. Not read: war page (search only), most UI components and lib utilities, tests, scripts, docs. Secret files (`.env`, `dashboard/.env.local`) and build/log output excluded. No live exploit, authenticated request, webhook replay or browser test was executed. Unmapped/unknown: deployed RLS/grant state, Paddle SDK replay window, GoTrue metadata-write behaviour, edge headers. Full ledger: `processed_inputs` / `unprocessed_inputs` in `00-context.json` (carried in every envelope) and `SYSTEM_UNDER_REVIEW.md`.

## Threat analysis (STRIDE-style lenses, not a registered method)

| ID | Confidence | Type | Scenario |
| --- | --- | --- | --- |
| T-01 | high | evidenced_weakness | Any Discord-authenticated user (public OAuth, no guild membership needed) can read every tenant's guild row, teams, captains, aliases, warnings, war state and maze subscription by calling Supabase PostgREST directly with the publicly shipped anon key and their own JWT. The dashboard's own browser client performs the same unfiltered queries and they run before the Discord permission check in GuildShell, so even the UI path fetches the data before deciding whether the viewer may see it. |
| T-02 | high | evidenced_weakness | A signed-in user, including an ordinary member of a target guild, can insert themselves into team_captains, rewrite the guild's staff-role/channel configuration, or edit and delete another tenant's teams, aliases and warnings through PostgREST. Because the bot treats a team_captains row as team-staff authority and the dashboard grants captain write access, this converts a low-privilege member into tenant staff for the dashboard and for team war commands. |
| T-03 | high | evidenced_weakness | One tenant can corrupt platform-wide maze data for every other tenant: any guild staff member can save the shared discount ladder from the dashboard or with !maze windows set, and any authenticated user can rewrite or cancel maze_events and maze_settings through PostgREST because those tables are deliberately not write-locked. All servers' discount pings and the bot's timers are derived from these single global rows. |
| T-04 | medium | evidenced_weakness | Paid entitlement can be extended or selected from untrusted input. (a) Cashfree webhooks are signed over a timestamp that the handler never checks for freshness, and idempotency compares only the single guilds.last_order_id, so a captured valid delivery can be replayed after a later order and buildSubscriptionUpsert stacks another paid term each time. (b) Paddle falls back to browser-supplied transaction.customData.planId when the paid price id is not in PRICING_PLANS, so a transaction for an unmapped price could claim a more expensive plan. |
| T-05 | high | evidenced_weakness | POST /api/cashfree/create-order accepts unauthenticated requests, trusts the body's guildId, and has no rate limiting or anti-automation control, so anyone can create orders for arbitrary guild ids, generate provider-side noise/cost, and probe verbose provider error messages returned to the client. |
| T-06 | low | design_hypothesis | Dashboard authorization identity is taken from Supabase user_metadata (provider_id/sub) with the immutable Discord provider identity only as a later fallback. If GoTrue allows a user to overwrite those metadata fields, a user can present another Discord id to the captain, read-only-member and platform-admin checks in GuildShell, the server picker and the maze page. |
| T-07 | high | evidenced_weakness | Several client helpers update or delete records by bare identifier with no tenant binding: deleteAlias by alias id, deleteTeam by team id, updateWar by channel id, saveWarTeamRole by channel/team id, and deleteWarning by an id plus a caller-supplied guild id. With permissive RLS this lets any authenticated user who learns an id modify or destroy another tenant's records. |
| T-08 | high | evidenced_weakness | Staff, captain, read-only and page-access decisions all happen in React from the Discord guild list and DB rows; the database enforces only plan activity (guild_is_active), and even that lock is plan-scoped rather than role-scoped. The premium lock is the one server-side enforcement and its applied state is unverified, so the system's authorization rests on a bypassable client. |
| T-09 | medium | design_hypothesis | Privileged Discord identities are hardcoded source defaults and shipped to the browser: the developer premium bypass in bot/main.py and the platform-admin list in dashboard/lib/constants.ts plus the bot's MAZE_ADMIN_IDS default. Anyone with the repo or the JS bundle can identify the single operator account that bypasses billing and controls the global calendar, enabling targeted phishing/account takeover, and compromise of that one account yields platform-wide control with no second check. |
| T-10 | medium | design_hypothesis | The origin configures no security headers (no CSP, HSTS, frame-ancestors, Referrer-Policy) and neither the public order endpoint nor the webhooks have rate limiting, leaving clickjacking of billing/setup UI, missing transport pinning and endpoint flooding/automation unmitigated at the application layer. |
| T-11 | low | design_hypothesis | The OAuth callback consumes a caller-supplied 'next' parameter and redirects to origin+next after exchanging the code; validation only requires a leading '/'. A crafted value is intended to be prevented from becoming an external redirect, but the parameter is not checked against an allow-list and the redirect normalisation was not tested. |

### Controls present in the code

| ID | Status | Description |
| --- | --- | --- |
| C-01 | implemented | Supabase SSR OAuth (PKCE) sign-in plus a middleware session refresh and redirect for /dashboard paths. |
| C-02 | implemented | Service-role Supabase client is instantiated only in server-side webhook route handlers (grep found SUPABASE_SERVICE_ROLE_KEY in exactly two files); no NEXT_PUBLIC service-role reference exists. |
| C-03 | implemented | Paddle webhook signature verification via paddle.webhooks.unmarshal(rawBody, secret, signature) before any processing. |
| C-04 | implemented | Cashfree webhook HMAC-SHA256 over timestamp+body with a length check and crypto.timingSafeEqual comparison. |
| C-05 | implemented | Webhook idempotency via guilds.last_order_id / transaction.id before applying an entitlement update. |
| C-06 | designed | Premium write lock: guild_is_active() SECURITY DEFINER predicate plus plan-gated RLS write policies, designed so expired/blacklisted guilds are view-only even when the browser is used directly. |
| C-07 | implemented | Bot-side premium gate and guild blacklist check before any command runs, with help and developer bypass exempt. |
| C-08 | implemented | Bot staff/captain authorization from Discord permissions plus the guild's configured staff role ids, and team captains for team-scoped commands. |
| C-09 | implemented | Bot allowed_mentions suppresses @everyone and role pings on ordinary sends, while announcement paths opt in explicitly. |
| C-10 | designed | Database-level REVOKE of INSERT/UPDATE/DELETE on guilds from authenticated/anon, then GRANT UPDATE only on the server-config columns, keeping subscription columns service-role-only. |
| C-11 | implemented | Auth callback constrains the post-login target: any 'next' value not starting with '/' becomes /dashboard, and origin is always prepended. |
| C-12 | implemented | React escaping throughout the dashboard; the only dangerouslySetInnerHTML instances are a static theme script and JSON-LD with '<' escaped. |
| C-13 | designed | war_logs has RLS enabled with only a SELECT policy, so the browser has no policy authorising INSERT/UPDATE/DELETE on the audit log. |

### Requirements proposed from the analysis

- `RQ-01` Every guild-scoped read and write must bind the authenticated principal to the tenant and required role at the server or database boundary, not only in the UI.
- `RQ-02` Payment webhooks must enforce signature freshness, remember more than the last order id, and derive the plan and target guild from provider-verified data only.
- `RQ-03` Operator and platform-admin authority must come from server-side configuration and immutable identity claims, never from source-code defaults or client-shipped constants.
- `RQ-04` Public and machine endpoints must have explicit abuse controls, and the origin must ship a defensive header baseline.

### Evidence gaps

- `G-01` (evidence): Whether the committed RLS/GRANT/premium-lock migrations are actually applied to the live Supabase project is unknown; the review saw only repository SQL.
- `G-02` (evidence): No live exploit execution was performed: no raw PostgREST request with a session JWT, no webhook replay, no browser test. All findings are code/migration observations.
- `G-03` (technology): Whether this Supabase/GoTrue version lets a user overwrite reserved user_metadata fields (provider_id/sub) is unverified; the SDK and hosted project were not exercised.
- `G-04` (technology): Paddle SDK webhook unmarshal was not inspected for timestamp tolerance or replay cache; only the call site was read.
- `G-05` (evidence): The caller brief named unauthenticated /player public pages, /player/admin and an /api/paddle/create-order route; none exist at c1ceeda (only /api/cashfree/create-order and /api/paddle/webhook). Those focus areas could not be assessed on this revision.
- `G-06` (coverage): In-scope files were not all fully read: war page, most UI components and lib utilities, large parts of bot war.py/maze.py and all tests/scripts/docs.
- `G-07` (evidence): The review assumes standard Supabase default table privileges for the anon/authenticated roles; repository SQL does not show the baseline GRANT statements, only the guilds REVOKE/GRANT.
- `G-08` (evidence): The live Paddle price catalogue is unknown; the customData fallback only matters if the account can complete a transaction with a price id not in PRICING_PLANS.
- `G-09` (evidence): Production environment configuration and secrets were excluded from evidence (root .env, dashboard/.env.local); deployment headers and provider modes are unknown.

No threat is rated: no risk rubric was supplied. Severity ordering appears only in `report.md` as the caller-requested triage.
