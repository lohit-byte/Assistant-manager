export type Id = string | number

export type PremiumStatus = 'trial' | 'premium' | 'expired'

export interface Guild {
  guild_id: Id
  /** Discord server owner id, mirrored from Discord (null before the bot's first sync). */
  owner_discord_id: Id | null
  /** Discord server name, mirrored by the bot. */
  name: string | null
  /** Discord server icon hash, mirrored by the bot. */
  icon: string | null
  is_blacklisted: boolean | null
  premium_status: PremiumStatus | string | null
  premium_ends_at: string | null
  last_order_id: string | null
  trial_ends_at: string | null
  required_attacks: number | null
  war_channel_id: Id | null
  maze_channel_id: Id | null
  absence_channel_id: Id | null
  /** IANA zone used to read absence dates; null/unset means UTC. */
  timezone?: string | null
  /**
   * Legacy role-id columns. Phase 1 of the owner/staff model no longer reads or
   * writes them (staff is now owner + guild_staff appointments); they are kept
   * optional until the drop migration removes the columns from the database.
   */
  leader_role_id?: Id | null
  colead_role_id?: Id | null
  staff_role_id?: Id | null
  member_role_id: Id | null
  max_teams: number | null
  plan: string | null
  created_at: string | null
}

export interface WarSettings {
  guild_id: Id
  attacks_required: number
  exempt_absent: boolean
}

export interface WarEntry {
  name: string
  id?: Id
  /** Dated absence window (UTC ISO); absent on manual `!war absent add` rows. */
  start?: string | null
  end?: string | null
  /** Original absence-channel text, for display only. */
  raw?: string | null
  /** Discord message that carries this absence (null for manual/dashboard rows). */
  message_id?: Id | null
}

export interface War {
  guild_id: Id
  channel_id: Id
  war_start: string | null
  /** Real war end; absent on old rows, which fall back to war_start + 48h. */
  war_end?: string | null
  phase: 'defence' | 'defense' | 'attack' | 'ended' | string | null
  missing_list: WarEntry[] | null
  /** Players staff removed by hand; the bot's auto-sync keeps them off the missing list. */
  missing_excluded: WarEntry[] | null
  absent_list: WarEntry[] | null
  attack_counts: Record<string, number> | null
  is_active: boolean | null
  status_message_id: Id | null
  team_role_id: Id | null
  /** Dashboard label for this war; the Discord clock stays authoritative. */
  name: string | null
  /** The `war_start` this name was typed for; a rebased war hides the old label. */
  name_war_start: string | null
}

/** Who the automatic maze discount pings mention (`maze_schedules.ping_mention`). */
export type MazePingMention = 'here' | 'everyone' | 'role' | 'none'

/**
 * One real maze event, shared by every server: the in-game calendar predicts it
 * (`scheduled`) and the first staff member who sees the in-game countdown confirms
 * or corrects it (`confirmed`). Discount times are offsets from `event_start`.
 */
export interface MazeEvent {
  id: Id
  event_start: string
  event_end: string
  maze_type: string
  status: 'scheduled' | 'confirmed' | 'cancelled' | string
  source: 'calendar' | 'report' | string
  confirmed_by_guild: Id | null
  confirmed_by_user: Id | null
  note: string | null
  created_at: string | null
  updated_at: string | null
}

export interface MazeSchedule {
  id: Id
  guild_id: Id
  event_start: string | null
  event_end: string | null
  maze_type: '7d' | '3d' | string | null
  channel_id: Id | null
  ping_enabled_global: boolean | null
  ping_mention: MazePingMention | string | null
  ping_role_id: Id | null
  discount_schedule?: unknown
}

export interface Alias {
  id: number
  guild_id: Id
  discord_id: Id
  alias_name: string
  /** 'staff' = pinned by a staff edit (!alias rename/add or this editor); 'auto' = follows the Discord name. */
  managed_by?: 'auto' | 'staff'
}

/**
 * The persistent warning list. Rows forwarded from a war's missing list at war end are
 * `pending` (`source='war_end'`) until staff issue the warning; manual records are `warned`.
 */
export interface Warning {
  id: number
  guild_id: Id
  discord_id: Id
  reason: string | null
  issued_by: Id | null
  /**
   * `pending` = waiting for staff; `warned` = the warning (ping) has been issued;
   * `cleared` = staff overturned it (e.g. the player attacked in the game but never reported).
   */
  status: 'pending' | 'warned' | 'cleared' | string | null
  /** `war_end` = auto-forwarded from a finished war; `manual` = recorded by staff. */
  source: 'manual' | 'war_end' | string | null
  /** War channel the warning ping goes to (NULL for legacy manual warnings). */
  channel_id: Id | null
  /** The war that produced the row (NULL for legacy manual warnings). */
  war_start: string | null
  /** Alias snapshot used by the ping. */
  alias_name: string | null
  /** Progress snapshot at war end / issue time. */
  attacks: number | null
  required: number | null
  /** When the warning ping was issued. */
  warned_at: string | null
  /** When staff cleared the row (null until then). */
  cleared_at: string | null
  /** Discord id of the staff member who cleared it. */
  cleared_by: Id | null
  /** Why it was cleared — kept next to the original reason. */
  cleared_reason: string | null
  /**
   * Delivery state of the warning ping written by the bot:
   * `queued` after issue, then `sent` / `skipped` / `failed`.
   */
  ping_status: 'queued' | 'sent' | 'skipped' | 'failed' | string | null
  /** Why the last delivery was skipped or failed (NULL otherwise). */
  ping_status_reason: string | null
  /** When the bot last delivered the ping. */
  pinged_at: string | null
  created_at: string | null
}

/**
 * A team is one war channel and owns its captains. The channel may be null (a team
 * created before its channel is known).
 */
export interface Team {
  id: number
  guild_id: Id
  name: string
  war_channel_id: Id | null
  team_role_id: Id | null
  /** Optional dedicated race channel; falls back to the war channel. */
  race_channel_id?: Id | null
  /** Optional race member role; falls back to the team role. */
  race_role_id?: Id | null
  created_at: string | null
}

/**
 * A captain is staff for their team only (assigned by Discord user id). The slot is the
 * Phase 3 label: one Lead, three Co-leads and one Helper per team. Optional so a deploy
 * before the team-captain-slots migration keeps compiling and reading rows: a row without
 * the column (or with null) behaves as a Co-lead, the column default.
 */
export interface TeamCaptain {
  team_id: number
  discord_id: Id
  slot?: 'lead' | 'co_lead' | 'helper' | null
  created_at: string | null
}

/** One row per attack report: button = +1, text = delta, staff undo = negative. */
export interface WarLog {
  id: number
  guild_id: Id
  channel_id: Id
  war_start: string | null
  discord_id: Id | null
  player_name: string | null
  attacks: number
  source: string
  created_at: string | null
}

/* ------------------------------------------------------------------- race */

/** The three task texts of one race node. */
export interface RaceSheetNode {
  ofa: string
  dyp: string
  je: string
}

/**
 * One live Race board, keyed by its race channel. Discord ids stay strings so a
 * 16+ digit snowflake survives the JSON round-trip unchanged.
 */
export interface RaceState {
  guild_id: string
  channel_id: string
  team_id: number | null
  is_active: boolean
  lap: number
  node: number
  node_started_at: string | null
  sheet_name: string | null
  ofa_task: string | null
  ofa_target: string | null
  ofa_holder_id: string | null
  ofa_done: boolean
  dyp_task: string | null
  dyp_target: number
  dyp_progress: number
  dyp_contributors: string[]
  je_task: string | null
  je_target: string | null
  je_progress: string
  je_done: boolean
  ping_enabled: boolean
  ping_interval_minutes: number
  quiet_start_hour: number
  quiet_end_hour: number
  ping_ofa: boolean
  ping_je: boolean
  timezone_roles: Record<string, number>
  ping_requested_at: string | null
  updated_at: string | null
}

/** A per-server node sheet: {"lap.node": {ofa,dyp,je}} task text. */
export interface RaceSheet {
  guild_id: string
  name: string
  nodes: Record<string, RaceSheetNode>
  updated_at: string | null
}

/** Last DYP ping per player per lap.node (the bot caps 2 pings per node). */
export interface RacePingState {
  guild_id: string
  channel_id: string
  discord_id: string
  node_key: string
  last_ping_at: string
  ping_count: number
}

/** A player who muted Race pings with !ignore until the given time. */
export interface RaceIgnore {
  guild_id: string
  discord_id: string
  until: string
}

/** A staff "ping this player" request; the bot drains the queue on its next tick. */
export interface RacePing {
  id: number
  guild_id: string
  channel_id: string
  discord_id: string
  kind: string
  requested_by: string | null
  created_at: string | null
}

/**
 * One human-facing Race command the bot answered, newest first on the Overview
 * feed. `command` is the message the player typed with the bot prefix stripped;
 * `reply` is the bot's reply text (newlines collapsed, capped by the bot).
 */
export interface RaceEvent {
  id: number
  guild_id: string
  channel_id: string | null
  discord_id: string | null
  player_name: string
  command: string
  reply: string | null
  created_at: string | null
}
