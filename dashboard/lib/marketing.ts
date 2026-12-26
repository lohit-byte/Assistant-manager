/**
 * Every public-facing string for the landing page lives here so the copy can be replaced
 * without touching markup. All facts come from the bot and dashboard code in this repo
 * (14-day trial in lib/constants.ts, war clock in bot/cogs/war.py (48h, or 72h in Legendary), 6 attacks per player,
 * Discord identify + guilds scopes in components/landing.tsx).
 *
 * Sample board values are fictional and marked as sample in the UI.
 */

export const site = {
  name: 'Legends Assistant',
  url: 'https://drlohithealth.com',
  description:
    'Discord bot for Monster Legends teams: Team War boards, race tracking, maze alerts, player aliases and Player Pass DMs. 14-day free trial.',
  supportEmail: 'warbot.support@gmail.com',
} as const

export const hero = {
  stamp: 'Team War operations, tracked',
  title: 'Run your team wars and mazes without spreadsheets.',
  // Rendered in the accent colour inside the headline.
  titleAccent: 'without spreadsheets.',
  lede:
    'War board with live timers, race node tracking, maze discount alerts and player aliases. Players report attacks in Discord; the bot keeps the board, timers and warnings in sync so staff can focus on strategy.',
  primaryCta: 'Start 14-day free trial',
  loginCta: 'Sign in',
  loginNote:
    'Already tracking a server? Sign in with Discord to open your dashboard — same account, same server, trial unchanged.',
  secondaryCta: 'See features',
  trustStrip:
    '14-day free trial • No card required • Team War, race and maze tracking in Discord.',
} as const

export const heroPreview = {
  stamp: 'Sample preview',
  tabs: [
    { id: 'war', label: 'War Board', description: 'Live war clock, missing attacks and defence/attack phases.' },
    { id: 'race', label: 'Race Tracker', description: 'DYP node counter with scheduled pings during each player\'s awake window.' },
    { id: 'maze', label: 'Maze Alerts', description: 'Island discount windows and skip timers.' },
  ],
} as const

export const howitworks = {
  stamp: 'Get started in 3 steps',
  title: 'From invite to live tracking',
  steps: [
    { number: '1', title: 'Add bot to Discord', description: 'Invite Legends Assistant to your server in one click.' },
    { number: '2', title: 'Start a war timer', description: 'In your war channel run !war defence ends 2d or !war attack ends 24h. No dashboard is needed for free reminders.' },
    { number: '3', title: 'Play your war', description: 'Players report attacks; reminders ping the players who still owe. Paid plans add the live board, warnings, race and maze.' },
  ],
} as const

export const pricingNote =
  'Every server starts on the Free plan with war tracking, reminders, aliases and one team. The paid dashboard adds server setup, live board refreshes, absence and warning automations, and race or maze tracking; Alliance adds unlimited teams. Player Pass is the individual plan for maze and island alerts.'

export const FAQ = [
  {
    q: 'How does the 14-day free trial work?',
    a: 'A new server gets a 14-day trial with every server feature, and no card is required. A Player Pass has its own 14-day trial, once per Discord account. When a server trial ends and no plan is paid, the server moves to the Free plan: war tracking, reminders, aliases, one team and history keep working, while the dashboard, live board refreshes, warnings, absence exemptions, race and maze pause. A Player Pass needs a paid plan after its trial.',
  },
  {
    q: 'Can I pause my plan?',
    a: 'No. A plan runs for its full term from the day it is paid, and idle time is not credited. If you renew or change plan before it ends, the remaining value converts into extra days on the new term, so no paid time is lost.',
  },
  {
    q: 'What is the difference between Team and Alliance?',
    a: 'Team and Alliance both unlock every server feature. Team tracks one team; Alliance tracks unlimited teams. Each team gets its own war channel, while the maze and absence channels are one per server. Player Pass is separate: it covers individual maze and island alerts, not the server dashboard.',
  },
  {
    q: 'How fast is setup?',
    a: 'Invite the bot, sign in with Discord, then choose your team role and war channel in Server setup. You can add the maze and absence channels there too. You need Manage Server or Administrator to invite it.',
  },
  {
    q: 'Does the bot need my game account login?',
    a: 'No. Legends Assistant works through Discord commands and team tracking you configure. We never ask for game credentials.',
  },
] as const

export const clock = {
  stamp: '02 / War clock',
  title: 'Defence first. Then attack. The board switches for you.',
  body:
    'The in-game war clock runs to 0h: 48h normally, 72h in Legendary League (48h defence, then 24h attack). The bot moves the board from defence to attack on its own, pings the channel at the switch, and keeps the missing list in front of the people who can fix it.',
  facts: [
    { value: '48h / 72h', label: 'war clock, start to end' },
    { value: '24h / 48h', label: 'defence holds the first phase' },
    { value: '24h', label: 'attack takes the last phase' },
    { value: '6', label: 'attacks per player by default' },
  ],
  localTimeLabel: 'Your local time, used for maze discounts',
  rail: {
    start: '48h left',
    mid: '24h left',
    end: '0h',
    defence: 'Defence',
    attack: 'Attack',
  },
} as const

export const features = {
  stamp: '03 / On the board',
  title: 'Everything the alliance argues about, in one place.',
  lede:
    'Five tools, one source of truth. No pinned spreadsheet, no guessing which timer is current.',
  items: [
    {
      id: '01',
      name: 'War phase timers',
      tag: 'War / live',
      description:
        'Defence and attack countdowns that follow the war clock (48h, or 72h in Legendary), with automatic phase switches and channel pings.',
    },
    {
      id: '02',
      name: 'Missing attacks',
      tag: 'War / attendance',
      description:
        'The missing and excused lists, player by player, with reminders while there is still time to fix them.',
    },
    {
      id: '03',
      name: 'Attack log',
      tag: 'War / log',
      description:
        'Players report attacks in Discord. Staff can undo or correct a count without losing the record.',
    },
    {
      id: '04',
      name: 'Maze discounts',
      tag: 'Maze',
      description:
        'Every discount moment on the maze schedule, converted to your local time, with pings straight to the channel.',
    },
    {
      id: '05',
      name: 'Aliases',
      tag: 'Roster',
      description:
        'Map in-game names to Discord members once. No accidental mentions and no duplicate records.',
    },
  ],
} as const

export type StartStep = {
  id: string
  title: string
  body: string
  command?: string
  altCommand?: string
}

export const start: { stamp: string; title: string; steps: StartStep[] } = {
  stamp: '04 / Start',
  title: 'Three steps, one command.',
  steps: [
    {
      id: '01',
      title: 'Put the bot in the server',
      body:
        'You need Manage Server or Administrator. After inviting it, choose your team role and war channel in Server setup so the board knows where to work.',
    },
    {
      id: '02',
      title: 'Start the war in Discord',
      body:
        'Name the phase and the time left. The bot back-dates the start so the board matches the phase you named.',
      command: '!war defence ends 24h',
      altCommand: '!war attack ends 20h',
    },
    {
      id: '03',
      title: 'Open the board',
      body:
        'Sign in with Discord and the server appears in your list. The dashboard checks your permissions before it loads anything.',
    },
  ],
}

export const faq = {
  stamp: '05 / Questions',
  title: 'The things staff ask before they sign in.',
  items: [
    {
      q: 'Is it free?',
      a: 'War tracking and reminders are free forever for every server: the war board, aliases, history and one team. The dashboard and other automations start with a 14-day trial, and no card is required. After the trial, the server keeps the Free plan and adds Team or Alliance only when it wants the dashboard, live board refreshes, warnings, race or maze alerts, or more teams.',
    },
    {
      q: 'Which permissions does it ask for?',
      a: 'The dashboard uses Discord identify and guilds so sign-in can list the servers you manage. The bot asks for message-content and server-member access: it processes commands and reports, and mirrors member lists for roles and aliases. It acts only on the channels you configure and does not read game accounts. See the Privacy Policy for what is stored.',
    },
    {
      q: 'Which parts of the game does it track?',
      a: 'Team Wars, race nodes, maze discounts, Progressive Islands skips (Player Pass) and player aliases.',
    },
    {
      q: 'Does the bot play the game for us?',
      a: 'No. It tracks what you and your staff report in Discord: attack calls, absences and maze timings. It does not automate gameplay.',
    },
    {
      q: 'Can a player see the whole server?',
      a: 'Members with an alias on an active server (trial or paid) can open its dashboard read-only after signing in. Players can post attack calls in Discord without opening the dashboard.',
    },
  ],
} as const

export const finale = {
  title: 'Put it on the board.',
  body:
    'Sign in with Discord, start the trial and run the next war and maze from one place.',
  cta: 'Start free trial',
  secondaryCta: 'Sign in',
} as const

export const footer = {
  disclaimer:
    'Community project. Not affiliated with Monster Legends or Socialpoint.',
  colophon: 'Type: Archivo and JetBrains Mono. Built with Next.js, Supabase and Discord.',
  links: [
    { label: 'Terms', href: '/legal' },
    { label: 'Refund policy', href: '/legal#refund' },
    { label: 'Privacy', href: '/legal' },
  ],
} as const

/**
 * Fictional sample data for the live hero board. It is labelled "sample" in the UI and is
 * never presented as a real server, real players or real war results.
 */
export const sampleBoard = {
  serverLabel: 'Sample server',
  players: [
    { name: 'Kael', attacks: 6 },
    { name: 'Mira', attacks: 6 },
    { name: 'Enzo', attacks: 5 },
    { name: 'Tobi', attacks: 2 },
  ],
  counts: { missing: 2, excused: 1, logged: 5 },
  attacksRequired: 6,
} as const
