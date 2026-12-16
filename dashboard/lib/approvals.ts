/**
 * Owner approval queue — Phase 2 of the approved owner/staff/team permission
 * model (docs/design/2026-12-06-owner-staff-permissions.md).
 *
 * Sensitive actions never apply for staff/team leads. They insert a
 * `pending_changes` row; the bot DMs the server owner Accept/Reject and applies
 * the change through the normal code path only after Accept. The rows are the
 * audit trail the owner reads in Server setup -> Approvals.
 *
 * Pure functions and constants only (safe on client, route handler and tests).
 * The bot mirrors APPROVAL_KINDS/payload shapes in bot/approvals.py; keep both
 * in sync.
 */

export const APPROVAL_KINDS = [
  'delete_team',
  'roster_wipe',
  'remove_staff',
  'alias_bulk',
  'reset_war_attacks',
  'change_plan',
  'change_channels',
  'team_mass',
] as const
export type ApprovalKind = (typeof APPROVAL_KINDS)[number]

export const APPROVAL_KIND_LABELS: Record<ApprovalKind, string> = {
  delete_team: 'Delete team',
  roster_wipe: 'Wipe or rename roster',
  remove_staff: 'Remove server staff',
  alias_bulk: 'Bulk alias rename/remove',
  reset_war_attacks: 'Reset war attacks',
  change_plan: 'Change or cancel plan',
  change_channels: 'Change server channels',
  team_mass: 'Mass team action',
}

export const APPROVAL_STATUSES = [
  'pending',
  'approved',
  'rejected',
  'expired',
  'failed',
] as const
export type ApprovalStatus = (typeof APPROVAL_STATUSES)[number]

export const APPROVAL_STATUS_LABELS: Record<ApprovalStatus, string> = {
  pending: 'Waiting for the owner',
  approved: 'Approved',
  rejected: 'Rejected',
  expired: 'Expired (48 h)',
  failed: 'Could not be applied',
}

const KIND_SET = new Set<string>(APPROVAL_KINDS)
const STATUS_SET = new Set<string>(APPROVAL_STATUSES)

export function isApprovalKind(value: unknown): value is ApprovalKind {
  return typeof value === 'string' && KIND_SET.has(value)
}

export function isApprovalStatus(value: unknown): value is ApprovalStatus {
  return typeof value === 'string' && STATUS_SET.has(value)
}

export function normalizeDiscordId(value: unknown): string | null {
  const text =
    typeof value === 'string' ? value.trim() : typeof value === 'number' ? String(value) : ''
  return /^[0-9]{5,25}$/.test(text) ? text : null
}

/** One `pending_changes` row in the shape the dashboard renders. */
export interface PendingChange {
  id: number
  guildId: string
  actorDiscordId: string
  kind: ApprovalKind
  payload: Record<string, unknown>
  summary: string
  status: ApprovalStatus
  createdAt: string | null
  notifiedAt: string | null
  decidedAt: string | null
  decidedBy: string | null
  appliedAt: string | null
  error: string | null
}

function timestampOf(value: unknown): string | null {
  return typeof value === 'string' ? value : null
}

export function parsePendingChange(row: unknown): PendingChange | null {
  if (!row || typeof row !== 'object') return null
  const record = row as Record<string, unknown>
  const guildId = normalizeDiscordId(record.guild_id ?? record.guildId)
  const id = Number(record.id)
  if (!guildId || !Number.isFinite(id) || id <= 0) return null
  if (!isApprovalKind(record.kind)) return null
  const status = isApprovalStatus(record.status) ? record.status : null
  if (!status) return null
  const payload =
    record.payload && typeof record.payload === 'object' && !Array.isArray(record.payload)
      ? (record.payload as Record<string, unknown>)
      : {}
  return {
    id,
    guildId,
    actorDiscordId: normalizeDiscordId(record.actor_discord_id ?? record.actorDiscordId) ?? '',
    kind: record.kind,
    payload,
    summary: typeof record.summary === 'string' ? record.summary : APPROVAL_KIND_LABELS[record.kind],
    status,
    // Rows come from PostgREST as snake_case and from our own route as camelCase;
    // accept both so the client and the tests share one parser.
    createdAt: timestampOf(record.created_at ?? record.createdAt),
    notifiedAt: timestampOf(record.notified_at ?? record.notifiedAt),
    decidedAt: timestampOf(record.decided_at ?? record.decidedAt),
    decidedBy: normalizeDiscordId(record.decided_by ?? record.decidedBy),
    appliedAt: timestampOf(record.applied_at ?? record.appliedAt),
    error: typeof record.error === 'string' ? record.error : null,
  }
}

/** Pending rows first (newest decision first), then the settled history. */
export function splitApprovals(changes: readonly PendingChange[]): {
  pending: PendingChange[]
  history: PendingChange[]
} {
  const pending = changes
    .filter((change) => change.status === 'pending')
    .sort((a, b) => (a.createdAt ?? '').localeCompare(b.createdAt ?? ''))
  const history = changes
    .filter((change) => change.status !== 'pending')
    .sort((a, b) => (b.decidedAt ?? b.createdAt ?? '').localeCompare(a.decidedAt ?? a.createdAt ?? ''))
  return { pending, history }
}

/** Owner-level: only the server owner and the creator may decide. */
export function canDecideApprovals(access: {
  isOwner: boolean
  isCreator: boolean
} | null | undefined): boolean {
  return Boolean(access && (access.isOwner || access.isCreator))
}

export interface ApprovalRequest {
  guildId: string
  kind: ApprovalKind
  payload: Record<string, unknown>
  /** Sentence the owner reads in the DM and the audit list. */
  summary: string
}

/* ------------------------------------------------ queue request rules */

/**
 * The capabilities a requester actually holds, resolved by the route from
 * `guild_staff` (features), `team_captains` + `teams` (team scope) and the
 * Discord Manage Server mirror. Pure so the route, the UI and the tests agree.
 */
export interface ApprovalRequester {
  isOwner: boolean
  isCreator: boolean
  /** Feature ticks; owner/creator and the Discord Manage safety net hold every feature. */
  features: readonly string[]
  /** Team ids the person captains. */
  captainTeamIds?: readonly number[]
  /** Channel ids owned by the teams the person captains (war and race channels). */
  captainChannelIds?: readonly string[]
}

/** Owner-level means "never queued": the UI writes directly and the route 409s. */
export function isOwnerLevel(
  requester: { isOwner: boolean; isCreator: boolean } | null | undefined,
): boolean {
  return Boolean(requester && (requester.isOwner || requester.isCreator))
}

/** True when the action must go to the owner instead of applying directly. */
export function needsOwnerApproval(
  requester: { isOwner: boolean; isCreator: boolean } | null | undefined,
): boolean {
  return !isOwnerLevel(requester)
}

function teamIdOf(value: unknown): number | null {
  const parsed = typeof value === 'number' ? value : Number(value)
  return Number.isInteger(parsed) && parsed > 0 ? parsed : null
}

/**
 * Which harmful actions a NON-owner may request. The route enforces this on
 * insert; the bot re-checks the payload before applying it. Owner/creator never
 * request (their UI applies directly) and `remove_staff` is owner/creator-only.
 *
 * Team scope: delete_team / roster_wipe / team_mass need the Teams feature OR a
 * captaincy of that team; reset_war_attacks needs the War feature OR a
 * captaincy of the team owning the channel; channel/plan changes need Server
 * setup.
 */
export function canRequestApproval(
  requester: ApprovalRequester | null | undefined,
  kind: ApprovalKind,
  payload: Record<string, unknown> = {},
): boolean {
  if (!requester || isOwnerLevel(requester)) return false
  const features = new Set(requester.features)
  switch (kind) {
    case 'delete_team':
    case 'roster_wipe':
    case 'team_mass': {
      if (features.has('teams')) return true
      const teamId = teamIdOf(payload.team_id)
      return teamId !== null && (requester.captainTeamIds ?? []).includes(teamId)
    }
    case 'alias_bulk':
      return features.has('aliases')
    case 'reset_war_attacks': {
      if (features.has('war')) return true
      const channelId = String(payload.channel_id ?? '').trim()
      return channelId !== '' && (requester.captainChannelIds ?? []).includes(channelId)
    }
    case 'change_channels':
    case 'change_plan':
      return features.has('server_setup')
    case 'remove_staff':
      return false
  }
}

/** Payloads are JSONB written by the service role; keep them small and serializable. */
export const APPROVAL_PAYLOAD_MAX_CHARS = 16_000

/**
 * JSON text for the payload, or null when it cannot be serialized (circular,
 * BigInt, undefined). The route rejects both oversized and unserializable input.
 */
export function serializeApprovalPayload(payload: unknown): string | null {
  try {
    const text = JSON.stringify(payload)
    return typeof text === 'string' ? text : null
  } catch {
    return null
  }
}

export function approvalPayloadTooLarge(payload: unknown): boolean {
  const text = serializeApprovalPayload(payload)
  return text === null || text.length > APPROVAL_PAYLOAD_MAX_CHARS
}

export type ValidatedApprovalRequest =
  | { ok: true; value: ApprovalRequest }
  | { ok: false; error: string }

/**
 * Validate the request body on the route (the component builds the payload, the
 * server validates it). The bot re-validates each payload before applying it.
 */
export function validateApprovalRequest(input: {
  guildId?: unknown
  kind?: unknown
  payload?: unknown
  summary?: unknown
}): ValidatedApprovalRequest {
  const guildId = normalizeDiscordId(input.guildId)
  if (!guildId) return { ok: false, error: 'Missing server id.' }
  if (!isApprovalKind(input.kind)) return { ok: false, error: 'Unknown approval action.' }
  const payload =
    input.payload && typeof input.payload === 'object' && !Array.isArray(input.payload)
      ? (input.payload as Record<string, unknown>)
      : null
  if (!payload) return { ok: false, error: 'Missing the action details.' }
  const summary =
    typeof input.summary === 'string' ? input.summary.trim().slice(0, 400) : ''
  if (!summary) return { ok: false, error: 'Missing the action summary.' }
  return { ok: true, value: { guildId, kind: input.kind, payload, summary } }
}
