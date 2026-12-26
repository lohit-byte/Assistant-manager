export const BOT_CLIENT_ID = '1567228271915962499'

/**
 * The bot invite URL. Pass a guild id whenever the dashboard already knows the
 * server: Discord then preselects it and hides the server picker, so an invite
 * started from a server's page can never land the bot in a different server.
 * Without an id the visitor has to pick the server themselves (landing page,
 * where no server is known yet).
 */
export function botInviteUrl(guildId?: string | null): string {
  const base =
    `https://discord.com/oauth2/authorize?client_id=${BOT_CLIENT_ID}` +
    '&permissions=224320&integration_type=0&scope=bot'
  if (!guildId) return base
  return `${base}&guild_id=${encodeURIComponent(guildId)}&disable_guild_select=true`
}

export const BOT_INVITE_URL = botInviteUrl()

export const SUPPORT_EMAIL = 'warbot.support@gmail.com'

export const TRIAL_DAYS = 14
/** Day of the trial when the renewal reminder fires: two days before it ends. */
export const TRIAL_REMINDER_DAY = TRIAL_DAYS - 2
const DAY_MS = 24 * 60 * 60 * 1000
/** The instant the renewal reminder fires for a trial that started at `trialStart`. */
export function trialReminderAt(trialStart: Date): Date {
  return new Date(trialStart.getTime() + TRIAL_REMINDER_DAY * DAY_MS)
}
export const DEFAULT_ATTACKS_REQUIRED = 6
/** ML wars allow 1..6 attacks per player, so the requirement can never leave this range. */
export const MIN_ATTACKS_REQUIRED = 1
export const MAX_ATTACKS_REQUIRED = 6

export const PERMISSION_ADMINISTRATOR = BigInt(0x8)
export const PERMISSION_MANAGE_GUILD = BigInt(0x20)

/**
 * Maze Island discount windows. Each entry is (start, end, percent) in hours after the maze
 * start, so the times move with the maze instead of being fixed clock times.
 *
 * Derived from the 5-12 Nov 2026 maze (every in-game banner countdown agrees to ~30 s):
 * 50 % for 5 h, 20 % for 8 h, then 10 % for the first 12 h of each of the three limited-time
 * paths (+24 h, +72 h, +120 h), then 20 % again for the last 4 h. There is no discount at all
 * in between, and 30 % never appears. Mirrors bot/maze_timing.py - change both together.
 */
export interface MazeWindow {
  start: number
  end: number
  percent: string
}

export const MAZE_DURATION_DAYS = 7

export const MAZE_WINDOWS: MazeWindow[] = [
  { start: 0, end: 5, percent: '50%' },
  { start: 5, end: 13, percent: '20%' },
  { start: 24, end: 36, percent: '10%' },
  { start: 72, end: 84, percent: '10%' },
  { start: 120, end: 132, percent: '10%' },
  { start: 164, end: 168, percent: '20%' },
]

/** Percentages offered by the manual ping and the schedule editor. */
export const MAZE_WINDOW_PERCENTS = ['10%', '20%', '30%', '40%', '50%']

export const MAZE_DURATION_HOURS = MAZE_DURATION_DAYS * 24

export const PLAN_META: Record<
  string,
  { label: string; tone: 'green' | 'purple' | 'red' | 'slate'; description: string }
> = {
  trial: {
    label: 'Free trial',
    tone: 'green',
    description: 'Every feature is available while the trial runs.',
  },
  premium: {
    label: 'Premium',
    tone: 'slate',
    description: 'Premium is active for this server.',
  },
  expired: {
    label: 'Free',
    tone: 'slate',
    description: 'War tracking, reminders, aliases and one team are free in Discord. Paid plans add the dashboard, live board refreshes and race/maze alerts.',
  },
}

export const DISCORD_GUILD_ICON = (guildId: string, icon: string, size = 128) =>
  `https://cdn.discordapp.com/icons/${guildId}/${icon}.png?size=${size}`

export const NAV_ITEMS = [
  { name: 'Overview', href: '', icon: 'overview' as const },
  { name: 'War', href: '/war', icon: 'war' as const },
  { name: 'Maze', href: '/maze', icon: 'maze' as const },
  { name: 'Aliases', href: '/aliases', icon: 'aliases' as const },
  { name: 'Billing', href: '/billing', icon: 'billing' as const },
]
