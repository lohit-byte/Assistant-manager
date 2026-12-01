/**
 * Every public-facing string for the landing page lives here so the copy can be replaced
 * without touching markup. All facts come from the bot and dashboard code in this repo
 * (14-day trial in lib/constants.ts, 48h war in bot/cogs/war.py, 6 attacks per player,
 * Discord identify + guilds scopes in components/landing.tsx).
 *
 * Sample board values are fictional and marked as sample in the UI.
 */

export const site = {
  name: 'Legends Assistant',
  url: 'https://drlohithealth.com',
  description:
    'Discord bot for Monster Legends teams: war boards, race tracking, maze alerts and player aliases — all automated.',
  supportEmail: 'warbot.support@gmail.com',
} as const

export const hero = {
  stamp: 'Alliance operations, automated',
  title: 'Run your team wars and mazes without spreadsheets.',
  // Rendered in the accent colour inside the headline.
  titleAccent: 'without spreadsheets.',
  lede:
    'War board with live timers, race node tracking, maze discount alerts and player aliases — all in Discord. The bot keeps score so your staff can focus on strategy.',
  primaryCta: 'Start 14-day free trial',
  loginCta: 'Sign in',
  loginNote:
    'Already tracking a server? Sign in with Discord to open your dashboard — same account, same server, trial unchanged.',
  secondaryCta: 'See features',
  trustStrip:
    '14-day free trial • All features unlocked on paid plans • Setup in under 60 seconds.',
} as const

export const heroPreview = {
  stamp: 'Live preview',
  tabs: [
    { id: 'war', label: 'War Board', description: 'Live war clock, missing attacks and defence/attack phases.' },
    { id: 'race', label: 'Race Tracker', description: 'DYP node counter with per-minute wake pings.' },
    { id: 'maze', label: 'Maze Alerts', description: 'Island discount windows and skip timers.' },
  ],
} as const

export const howitworks = {
  stamp: 'Get started in 3 steps',
  title: 'From invite to live tracking',
  steps: [
    { number: '1', title: 'Add bot to Discord', description: 'Invite Legends Assistant to your server in one click.' },
    { number: '2', title: 'Start your 14-day trial or use Free', description: 'All features unlock immediately. No card required.' },
    { number: '3', title: 'Automate war, race, and maze tracking', description: 'Pick teams and channels once; the bot keeps them current.' },
  ],
} as const

export const pricingNote =
  'Every paid plan unlocks 100% of features—Server tiers only scale by tracked teams/channels.'

export const FAQ = [
  {
    q: 'How does the 14-day free trial work?',
    a: "Sign in with Discord to unlock every feature for 14 days. No upfront payment or card is required. If you don't subscribe, the server automatically falls back to the Free tier when the trial ends.",
  },
  {
    q: "Why isn't Free only for Maze anymore?",
    a: 'So servers keep useful basics between monthly mazes: basic maze discount alerts in one channel plus lightweight team status and war/race lookup for one team. Paid plans add full automation, complete boards and multi-team/multi-channel scale.',
  },
  {
    q: 'What is the difference between Team and Alliance?',
    a: 'Both unlock 100% of features. Team covers 1 team (up to 30 players). Alliance covers unlimited teams and alert channels per server, for multi-team alliances and large guilds.',
  },
  {
    q: 'How fast is setup?',
    a: 'Under 60 seconds. Invite the bot, pick your team and channel — the dashboard links Discord sign-in, the bot and the board in one pass.',
  },
  {
    q: 'Does the bot need my game account login?',
    a: 'No. Legends Assistant works through Discord commands and team tracking you configure. We never ask for game credentials.',
  },
] as const

export const clock = {
  stamp: '02 / War clock',
  title: 'Defence for 24 hours. Attack for 24. The board switches for you.',
  body:
    'The in-game war clock runs 48h to 0h. The bot moves the board from defence to attack on its own, pings the channel at the switch, and keeps the missing list in front of the people who can fix it.',
  facts: [
    { value: '48h', label: 'war clock, start to end' },
    { value: '24h', label: 'defence holds the first half' },
    { value: '24h', label: 'attack takes the last half' },
    { value: '6', label: 'attacks required per player' },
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
        'Defence and attack countdowns that follow the 48h clock, with automatic phase switches and channel pings.',
    },
    {
      id: '02',
      name: 'Missing attacks',
      tag: 'War / attendance',
      description:
        'The missing and excused lists, player by player, with warnings while there is still time to fix them.',
    },
    {
      id: '03',
      name: 'Attack log',
      tag: 'War / log',
      description:
        'Players log attacks in Discord. Staff approve, undo or correct a count without losing the record.',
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
        'You need Manage Server or Administrator. The bot only needs the channel you use for war calls.',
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
      a: 'Every server starts with a 14-day trial and every feature unlocked. No card is required to start it. After the trial, the server keeps its board and history and needs an active plan to run the bot.',
    },
    {
      q: 'Which permissions does it ask for?',
      a: 'Discord identify and guilds, so sign-in can list the servers you manage. The dashboard does not read messages or member data. The bot reads only the channel it is configured to track.',
    },
    {
      q: 'Which parts of the game does it track?',
      a: 'Alliance wars, maze island discounts and player aliases.',
    },
    {
      q: 'Does the bot play the game for us?',
      a: 'No. It tracks what you and your staff report in Discord: attack calls, absences and maze timings. It does not automate gameplay.',
    },
    {
      q: 'Can a player see the whole server?',
      a: 'Only members with Manage Server or Administrator can open a server dashboard. Players do not need a dashboard login to post attack calls in Discord.',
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
