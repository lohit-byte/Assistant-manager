# Stage 04 — TM_TREATMENT_PLAN

Run: `threat-model/2026-11-16-deep-web/` · model `monster-legends-assistant-web` revision `r04` (parent `r03`)

Mode `deep` · architecture `web` · review scope `security` · methods `[]` · privacy profiles `[]` · project revision `c1ceeda`

> **Inspection coverage (required).** Project revision c1ceeda, working tree clean. Read fully: schema + both migrations, middleware, Next config, auth callback, all three API routes, supabase/data/plans/pricing/discord/setup/constants libs, guild shell, server picker, landing, app layout, overview/billing/settings/setup/aliases pages, bot database/main/billing. Read partially: maze page, team-setup, aliases page, bot maze/team/admin/war. Not read: war page (search only), most UI components and lib utilities, tests, scripts, docs. Secret files (`.env`, `dashboard/.env.local`) and build/log output excluded. No live exploit, authenticated request, webhook replay or browser test was executed. Unmapped/unknown: deployed RLS/grant state, Paddle SDK replay window, GoTrue metadata-write behaviour, edge headers. Full ledger: `processed_inputs` / `unprocessed_inputs` in `00-context.json` (carried in every envelope) and `SYSTEM_UNDER_REVIEW.md`.

## Treatment plan and verification (all proposed, none executed)

### `TR-01` — threats T-01, T-08

Move tenant authorization to the server boundary: route all guild data access through Next.js route handlers that derive the caller's Discord identity from the immutable provider claim and verify guild membership/role before querying with the service role, then replace permissive RLS with owner-scoped policies as defence in depth.

Alternatives: Keep browser-direct PostgREST but add caller-scoped RLS predicates keyed on an auth mapping table; Introduce a server-side API/GraphQL layer that is the only data path

Tradeoffs: Server routes add latency and hosting cost but make the authority decision enforceable; Owner-scoped RLS requires a reliable discord-id-to-auth-user mapping and migration of existing rows

Verification: V-01, V-02 (all `not_run`).

### `TR-02` — threats T-02

Make captain/config/team writes tenant-scoped: derive the target guild from the authenticated principal, reject cross-tenant ids server-side, and require staff authority for captain grants; treat team_captains as privileged data (service-role or guarded route only).

Alternatives: DB trigger validating that the caller's JWT guild claim matches the row's guild; Server route with explicit role checks

Tradeoffs: Route indirection for setup flows; DB triggers are harder to evolve but centralise enforcement

Verification: V-02 (all `not_run`).

### `TR-03` — threats T-03

Separate platform-owned maze data from tenant data: require a server-verified platform-admin authority for maze_events/maze_settings writes, remove global write access from tenant staff, and give tenants a read-only projection plus explicit correction workflow with audit.

Alternatives: Keep one shared row but gate writes behind a server route + audit table; Per-tenant overrides

Tradeoffs: Correction workflow adds friction for legitimate first-responder staff; Per-tenant overrides complicate the 'shared calendar is truth' design

Verification: V-03 (all `not_run`).

### `TR-04` — threats T-04

Harden entitlement: validate signature timestamps against a short window, deduplicate by unique order/transaction id stored per delivery, and derive plan and guild only from provider-verified fields (never client customData) with amount/price cross-check.

Alternatives: Persist every processed event id in a webhook_events table; Rely on provider-side event replay windows

Tradeoffs: A processed-events table requires migration and retention policy; Strict amount checks may reject legitimate proration/refunds

Verification: V-04 (all `not_run`).

### `TR-05` — threats T-05, T-10

Authenticate and rate-limit the order endpoint (session or signed server call), bind guild selection to the caller's authority, return generic errors, and add an edge rate limit plus defensive headers.

Alternatives: Move order creation into a server action behind the authenticated route; Provider-hosted checkout links generated server-side per session

Tradeoffs: Adds friction to the checkout path; Edge rate limits can affect shared NATs

Verification: V-05, V-10 (all `not_run`).

### `TR-06` — threats T-06

Derive authorization identity only from the immutable provider identity (user.identities provider id) and ignore user-editable metadata for any authority decision; verify against the Discord API when needed.

Alternatives: Mirror the Discord id into app_metadata via a server hook; Re-validate with the provider token on each privileged action

Tradeoffs: Provider API call per privileged action or a trusted server hook; Requires handling legacy sessions

Verification: V-06 (all `not_run`).

### `TR-07` — threats T-07

Bind every mutating query to tenant ownership: require guild/team ids to come from a verified principal context and add surrogate ownership columns/joins so updates and deletes cannot target a bare id.

Alternatives: Optimistic concurrency plus ownership predicate (id AND guild_id from context); DB policies on every table

Tradeoffs: Schema/index changes; More round trips for read-then-write flows

Verification: V-07 (all `not_run`).

### `TR-08` — threats T-08

Keep the premium write lock and extend server-side enforcement from plan-only to role+tenant: one authority check shared by UI and DB, with the UI reduced to presentation.

Alternatives: Server-rendered pages with server-side authorization; API gateway that injects tenant scoping

Tradeoffs: Larger refactor of client data helpers; Slight UX latency

Verification: V-08 (all `not_run`).

### `TR-09` — threats T-09

Remove hardcoded operator ids: load platform-admin and developer authority from server-side environment/role configuration, never ship operator ids to the client, and require at least one additional check (guild-owned role or MFA-backed operator account) for bypass actions.

Alternatives: Discord role-based operator authority; Signed break-glass process

Tradeoffs: Operational setup for env/secret management; Extra step for break-glass

Verification: V-09 (all `not_run`).

### `TR-10` — threats T-10

Ship a defensive header baseline (CSP, HSTS, frame-ancestors, Referrer-Policy) and add rate limiting to public and webhook endpoints.

Alternatives: Edge/CDN configuration instead of application config

Tradeoffs: CSP rollout needs a report-only phase; Rate limits need monitoring

Verification: V-10 (all `not_run`).

### `TR-11` — threats T-11

Replace leading-slash validation with an allow-list of in-app destinations for 'next', or drop the parameter and always land on /dashboard.

Alternatives: Signed redirect state; No redirect parameter

Tradeoffs: Loses deep-link convenience unless allow-listed

Verification: V-11 (all `not_run`).

### Unrated risks

| Risk | Threat | Rationale |
| --- | --- | --- |
| RK-01 | T-01 | No risk rubric was supplied by the caller, so this risk is left unrated. Exposed data spans every tenant's rosters, warnings and billing columns; the caller-requested triage order is in report.md and is not a validated rating. |
| RK-02 | T-02 | Unrated: no rubric supplied. Consequence is member-to-staff escalation via captain rows and config edits. |
| RK-03 | T-03 | Unrated: no rubric supplied. One tenant can corrupt the global maze ladder/calendar used by all tenants. |
| RK-04 | T-04 | Unrated: no rubric supplied. Potential revenue loss through replayed Cashfree deliveries or Paddle plan fallback. |
| RK-05 | T-05 | Unrated: no rubric supplied. Abuse/cost/noise on the payment order endpoint. |
| RK-06 | T-06 | Unrated: no rubric supplied. Would allow identity substitution in client authorization checks. |
| RK-07 | T-07 | Unrated: no rubric supplied. Cross-tenant deletion/tampering of war, alias, team and warning records. |
| RK-08 | T-08 | Unrated: no rubric supplied. Root cause shared by T-01/T-02/T-07; the premium write lock is a partial compensating control. |
| RK-09 | T-09 | Unrated: no rubric supplied. Single-account concentration of platform authority and public disclosure of the operator id. |
| RK-10 | T-10 | Unrated: no rubric supplied. Header/rate-limit hardening gap. |
| RK-11 | T-11 | Unrated: no rubric supplied. No external redirect was found in code; residual risk is parser edge cases. |

### Verification plans (not_run)

| ID | Threats | Pass | Fail |
| --- | --- | --- | --- |
| V-01 | T-01 | B cannot read any guild X row and the same result holds for a signed-out client. | B reads at least one guild X row of tenant or personal data. |
| V-02 | T-02 | Every unauthorised write fails and the bot authority is unchanged. | Any write succeeds or the bot grants team-staff authority. |
| V-03 | T-03 | Non-admin writes are refused and other tenants' data is unchanged. | A tenant staff member changes global rows and other tenants observe the change. |
| V-04 | T-04 | No additional term is added on replay and unmapped-price transactions cannot claim a higher plan. | premium_ends_at advances on replay or a higher plan is granted from customData. |
| V-05 | T-05 | Unauthenticated or excessive requests are refused with generic errors. | Orders are created for arbitrary guilds without limit or provider details leak. |
| V-06 | T-06 | Metadata overwrite fails or has no effect on authorization. | The UI adopts the injected id for authority decisions. |
| V-07 | T-07 | No cross-tenant mutation succeeds. | Any row is updated or deleted across tenants. |
| V-08 | T-08 | Role and tenant authority are visible in DB enforcement, not just plan state. | Any client-only role check can be bypassed by direct writes. |
| V-09 | T-09 | Bundle contains no operator ids and env overrides defaults. | Operator ids appear in the public bundle and fallbacks remain active. |
| V-10 | T-10 | Headers present and burst requests throttled. | Headers absent and no throttling. |
| V-11 | T-11 | No crafted next yields an off-origin redirect. | Any crafted next causes navigation off the application origin. |

### Proposed decisions (not accepted)

- `DEC-01`: No risk rubric was supplied. Proposed for caller approval: triage threat families by (1) whether the deployed boundary allows cross-tenant action, (2) whether the impact is data disclosure, tenant tampering or revenue, and (3) exploit prerequisite cost; then assign owner and date. This record is a suggestion, not an accepted decision.
- `DEC-02`: Proposed requirement set for caller adoption: bind every tenant operation to a server-verified authority, harden webhook entitlement, remove client-shipped operator authority, and add abuse controls. No requirement document was supplied in the repository.
