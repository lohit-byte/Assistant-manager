import type { HelpGuide } from './help'

/**
 * The help library content. Each entry becomes /help/<slug>; the help home
 * searches titles, summaries, keywords and body copy.
 */
export const HELP_GUIDES: HelpGuide[] = [
  {
    slug: 'getting-started',
    title: 'Get started with Legends Assistant',
    category: 'start',
    summary:
      'Legends Assistant is a Discord bot and dashboard for team wars, plus a personal Player Pass. This is the short path from invite to first war.',
    keywords: ['setup', 'start', 'invite', 'first time', 'onboarding', 'new server'],
    sections: [
      {
        heading: 'What you get',
        blocks: [
          {
            kind: 'text',
            text: 'There are two products. The server product adds war, race and maze tracking to a Discord server, with a dashboard for staff. The Player Pass is personal: maze and Progressive Islands alerts arrive as direct messages.',
          },
          {
            kind: 'list',
            items: [
              'Server staff use the bot and the dashboard at `/dashboard`.',
              'Members report in Discord and can read the server dashboard.',
              'Individual players start a Player Pass at `/player` and use DM commands.',
            ],
          },
        ],
      },
      {
        heading: 'Invite the bot',
        blocks: [
          {
            kind: 'text',
            text: 'Open the invite link while signed in to Discord and pick the server. The link requests the permissions the bot uses, so no manual tick boxes are needed. A new server starts on a 14-day trial.',
          },
          {
            kind: 'note',
            tone: 'tip',
            title: 'Already invited?',
            text: 'Skip this step. Re-inviting the bot is safe and is the usual fix after a permission change.',
          },
        ],
      },
      {
        heading: 'Sign in to the dashboard',
        blocks: [
          {
            kind: 'text',
            text: 'Sign in with Discord. The landing page has two sign-in paths: the Individual Pass card\'s trial button opens `/player`, where the trial starts; **Sign in** and the Team/Alliance trial buttons open the server chooser (`/choose`). The server owner and appointed staff choose Server dashboard or Player Hub; everyone else goes to the Player Hub.',
          },
        ],
      },
      {
        heading: 'First setup for the owner',
        blocks: [
          {
            kind: 'list',
            ordered: true,
            items: [
              'Open `Manage` then `Server setup` and link each team war channel.',
              'Add the Maze channel and the Absence channel.',
              'Create an alias for each player, then add players to a team.',
              'Appoint server staff under `Server setup` → `Staff`: pick an alias, a tier and the features. Run `!alias sync` in Discord first if the alias list is empty.',
              'Post `!war defence ends 24h` in the team war channel when a war starts.',
            ],
          },
          {
            kind: 'text',
            text: 'The guides below cover each step in more detail. The dashboard and the bot read the same data; `Server setup` is where the server-level settings live.',
          },
        ],
      },
      {
        heading: 'If you are here for yourself',
        blocks: [
          {
            kind: 'text',
            text: 'Open `/player` and start the 14-day free trial. No card is needed and the trial does not auto-charge. Then send the bot a DM with `!pass` to see the pass state.',
          },
        ],
      },
    ],
    related: ['bot-permissions', 'discord-commands', 'server-setup', 'dashboard-tour'],
    links: [
      {
        label: 'Invite the bot',
        href: 'https://discord.com/oauth2/authorize?client_id=1567228271915962499&permissions=224320&integration_type=0&scope=bot',
        external: true,
      },
      { label: 'Server dashboard', href: '/dashboard' },
      { label: 'Player page', href: '/player' },
    ],
    updated: '2026-12-04',
  },
  {
    slug: 'bot-permissions',
    title: 'Which Discord permissions the bot needs',
    category: 'permissions',
    summary:
      'The invite link requests every permission the bot uses. This page lists each one, why it is needed, and how a channel override can still block the bot.',
    keywords: ['permissions', 'invite', 'scope', 'manage messages', 'mention everyone', '403'],
    sections: [
      {
        heading: 'Why the list is short',
        blocks: [
          {
            kind: 'text',
            text: 'The bot has no administrative powers. It reads commands and reports, posts messages, and mentions players in the channels staff link to it. It never assigns roles, so `Manage Roles` is not requested.',
          },
        ],
      },
      {
        heading: 'Permissions the invite requests',
        blocks: [
          {
            kind: 'list',
            items: [
              '`View Channel`: see the channels it is asked to work in.',
              '`Send Messages`: post reminders, status replies and the live war board.',
              '`Embed Links`: keep status pages and lists readable as embeds.',
              '`Read Message History`: read earlier board messages so lists and counts can be updated.',
              '`Add Reactions`: add the ✅ acknowledgement to an attack report.',
              '`Manage Messages`: delete the 15-minute "how many attacks" question it posts.',
              '`Mention Everyone`: deliver `@everyone` and `@here` in war and maze pings.',
            ],
          },
          {
            kind: 'note',
            tone: 'info',
            title: 'The invite already asks for these',
            text: 'No manual permission setup is needed in a fresh server. The invite link in this library is the same one the dashboard uses, with `permissions=224320`. If a server re-invited the bot with fewer permissions, re-invite with the full link.',
          },
        ],
      },
      {
        heading: 'Two intents to enable',
        blocks: [
          {
            kind: 'text',
            text: 'In the Discord Developer Portal, enable both privileged intents. `Message Content` is needed to read all `!` commands (for example `!help`) and bare text such as `attacks done`. `Server Members` is needed for staff and captain role checks, `!ids members` and `!roles`. These are set once on the bot application, not per server.',
          },
        ],
      },
      {
        heading: 'Channel overrides can still block it',
        blocks: [
          {
            kind: 'text',
            text: 'Server-level permissions are only the base. A category or channel override can deny the bot. If the bot lacks `View Channel` or `Send Messages` in the linked channel, it posts nothing and may not even see the command.',
          },
          {
            kind: 'list',
            items: [
              'Open the channel menu and choose `Edit Channel` then `Permissions`.',
              'Find the bot role or the bot member and allow `View Channel` and `Send Messages`.',
              'Check the category above the channel. A category deny can override the channel allow.',
              'If the channel uses `Sync permissions`, the category rules are reapplied. Change the category first.',
            ],
          },
          {
            kind: 'text',
            text: 'The next guide works through a silent channel step by step.',
          },
        ],
      },
    ],
    related: ['pings-not-arriving', 'server-setup', 'getting-started'],
    links: [
      {
        label: 'Invite the bot',
        href: 'https://discord.com/oauth2/authorize?client_id=1567228271915962499&permissions=224320&integration_type=0&scope=bot',
        external: true,
      },
      {
        label: 'Discord permissions guide',
        href: 'https://support.discord.com/hc/en-us/articles/206029707-How-do-I-set-up-Permissions',
        external: true,
      },
    ],
    updated: '2026-12-04',
  },
  {
    slug: 'pings-not-arriving',
    title: 'Pings or alerts are not arriving',
    category: 'permissions',
    summary:
      'Work through these checks in order. Most missing pings are a channel permission or the wrong channel ID.',
    keywords: ['silent', 'nothing posted', 'no ping', 'alerts', '403', 'permission denied'],
    sections: [
      {
        heading: '1. Check the bot in that exact channel',
        blocks: [
          {
            kind: 'text',
            text: 'Start with the channel where the ping should appear; an override can block the bot.',
          },
          {
            kind: 'list',
            ordered: true,
            items: [
              'Open `Edit Channel`, then `Permissions`, and find the bot role or member.',
              'Allow `View Channel`, `Send Messages`, `Embed Links` and `Read Message History`.',
              'Check the category above the channel; a deny there overrides the channel.',
              'If the channel uses `Sync permissions`, change the category first.',
            ],
          },
          {
            kind: 'text',
            text: 'If the bot cannot view the channel it is silent, because it cannot post there.',
          },
        ],
      },
      {
        heading: '2. Check the linked channel',
        blocks: [
          {
            kind: 'text',
            text: 'Maze pings go to the `Maze channel` in `Server setup`; war pings go to each team war channel. If a channel was replaced, the old ID stays in use.',
          },
          {
            kind: 'text',
            text: 'For the Player Pass:',
          },
          {
            kind: 'list',
            items: [
              '`!maze alerts on` is set.',
              'Discord privacy settings allow direct messages from server members.',
              'The server ping mode is not `none`. Staff choose `here`, `everyone`, a role or `none`.',
            ],
          },
        ],
      },
      {
        heading: '3. Mention Everyone lets @everyone, @here and role mentions notify',
        blocks: [
          {
            kind: 'text',
            text: '`Mention Everyone` is what lets `@everyone`, `@here` and role mentions actually notify. Without it the message still posts, but those mentions do not deliver; user mentions and alias lists still work. Keep it enabled.',
          },
        ],
      },
      {
        heading: '4. Check the plan and the bot',
        blocks: [
          {
            kind: 'text',
            text: 'Without a paid plan or active trial, live-board refreshes, absence exemptions, warnings, race and maze automations pause, and queued maze or warning pings do not post. War tracking, war reminders, setup, aliases and one team stay free. Check `Billing` for the plan state and that the bot is online.',
          },
        ],
      },
      {
        heading: '5. Check mute and notification settings',
        blocks: [
          {
            kind: 'text',
            text: 'A muted channel still receives messages; only the notification is suppressed. Check `Mute Channel`, the server notification settings and your own settings. On mobile, check the app settings and any focus mode.',
          },
        ],
      },
      {
        heading: '6. Test it and contact support',
        blocks: [
          {
            kind: 'text',
            text: 'Run `!maze status` or `!war status`; a reply proves the bot can see and send there. Then run `!maze ping` as staff for a real test. If the command replies but no one is mentioned, the ping mode or `Mention Everyone` is the cause.',
          },
          {
            kind: 'text',
            text: 'For more help, email `warbot.support@gmail.com` or message `lohit2884`. Include the server name and ID, the channel, what you expected, what happened, a screenshot, and the time with your timezone.',
          },
        ],
      },
    ],
    related: ['bot-permissions', 'server-setup', 'maze-pings', 'war-tracking'],
    links: [
      { label: 'Server dashboard', href: '/dashboard' },
      { label: 'Player Hub', href: '/player/hub' },
    ],
    updated: '2026-12-04',
  },
  {
    slug: 'discord-commands',
    title: 'Using the bot in Discord',
    category: 'start',
    summary:
      'Every bot command starts with `!`. `!help` is the map: it lists the topics and the commands for each one.',
    keywords: ['commands', 'prefix', 'help', 'bot commands', 'dm commands', 'exclamation'],
    sections: [
      {
        heading: 'The prefix and the help page',
        blocks: [
          {
            kind: 'text',
            text: 'Every command starts with `!`. `!help` lists the topics: war, maze, race, team, alias, warning, pass, island and pings. Add a topic to get that page, for example `!help war`. In a direct message, `!help` shows the player overview instead.',
          },
        ],
      },
      {
        heading: 'Where commands work',
        blocks: [
          {
            kind: 'text',
            text: 'War, team, alias and race commands need a server. A DM supports `!pass`, `!island status`, `!maze status` and `!maze alerts on|off`. Direct messages bypass the server plan check, so an individual player can use the Player Pass in DMs. A server command sent in a DM gets a short pointer back to a server.',
          },
        ],
      },
      {
        heading: 'Everyday member commands',
        blocks: [
          {
            kind: 'commands',
            items: [
              {
                syntax: '!war status',
                description: 'War clock, player count and how many are short. Numbers only.',
              },
              {
                syntax: '!war missing list',
                description: 'Players still short. Opens in the final 12 hours of the war.',
              },
              {
                syntax: 'attacks done',
                description: 'Report your attacks in your own team war channel. The bot asks how many; only you see the question.',
              },
              {
                syntax: 'attacks done 4',
                description: 'Report 4 attacks in one message.',
              },
              {
                syntax: '!dyp done',
                description: 'Count yourself once for the current DYP target on the race tracker.',
              },
              {
                syntax: '!maze status',
                description: 'Live maze, the next discount windows and your alert setting.',
              },
              {
                syntax: '!pass',
                description: 'Player Pass state, days left and the dashboard link.',
              },
            ],
          },
        ],
      },
      {
        heading: 'Staff and captain commands',
        blocks: [
          {
            kind: 'text',
            text: '`!war help`, `!maze help` and `!help team` list most of the rest. Staff commands change settings, start or stop a war, and correct reports. Captains can use the commands for their own team in that team channel; server settings, billing and other teams stay staff-only. The War, Race and Maze guides cover the main commands in context.',
          },
        ],
      },
      {
        heading: 'Replies you may see',
        blocks: [
          {
            kind: 'list',
            items: [
              '`Unknown topic`: the word after `!help` is not one of the topics.',
              '`That works in a server`: the command is server-only; send it in a server channel.',
              '`Commands are locked`: the server plan has ended; open Billing to activate one.',
              '`Check the latest message`: the reminder button belongs to an older war or was replaced by a newer reminder.',
            ],
          },
        ],
      },
    ],
    related: ['war-tracking', 'race-tracking', 'maze-pings', 'player-pass'],
    links: [
      { label: 'War guide', href: '/help/war-tracking' },
      { label: 'Race guide', href: '/help/race-tracking' },
      { label: 'Player Pass guide', href: '/help/player-pass' },
    ],
    updated: '2026-12-04',
  },
  {
    slug: 'war-tracking',
    title: 'War clock, attack reports and the missing list',
    category: 'war',
    summary:
      'A war runs 48 hours: 24 of defence, then 24 of attack. Legendary League runs 72 hours (48 defence, 24 attack). Players report in their team war channel; the missing list opens in the final 12 hours.',
    keywords: ['war', 'attacks done', 'missing list', 'attack phase', 'defence', 'report'],
    sections: [
      {
        heading: 'The war clock',
        blocks: [
          {
            kind: 'text',
            text: 'A war runs 48 hours: 24 defence, then 24 attack. Legendary League uses a 48-hour defence day, so it runs 72 hours. Staff start with `!war defence ends 24h` (or the time left, e.g. `!war defence ends 12h`; in Legendary pass the time left, e.g. `!war defence ends 1d23h`). If tracking starts mid-war, pass the time left in the current phase, e.g. `!war attack ends 20h`. Defence can be up to 48 hours and attack up to 24; write time as `2d`, `1d1h`, `24h` or `1h30m`.',
          },
        ],
      },
      {
        heading: 'Reporting attacks',
        blocks: [
          {
            kind: 'text',
            text: 'Reports count from the start of the attack phase and are accepted only in your own team war channel while attack is running.',
          },
          {
            kind: 'list',
            items: [
              '`attacks done`: the bot asks how many attacks you did. Only you see the question.',
              '`attacks done 4`: records 4 attacks straight away.',
              'The `✅ I attacked` button opens the same private question.',
              'The bot adds a ✅ to your message and posts no confirmation line.',
              'Attack counts are 1 to 6; the team requirement cannot exceed 6.',
            ],
          },
          {
            kind: 'text',
            text: 'After a war ends, the bot asks staff to start a new war.',
          },
        ],
      },
      {
        heading: 'The missing list',
        blocks: [
          {
            kind: 'text',
            text: 'The missing list stays closed through defence and the first 12 hours of attack. It opens in the final 12 hours, fills automatically, and drops a player once they report the required number.',
          },
          {
            kind: 'text',
            text: '`!war status` shows numbers only. `!war missing list` is the list itself once the window is open.',
          },
        ],
      },
      {
        heading: 'Staff corrections and controls',
        blocks: [
          {
            kind: 'commands',
            items: [
              { syntax: '!war missing add <alias>', description: 'Add a player to the missing list.', audience: 'captain' },
              { syntax: '!war missing remove <alias>', description: 'Remove a player; the auto-list will not re-add them.', audience: 'captain' },
              { syntax: '!war absent add|remove <alias>', description: 'Manual excused entry.', audience: 'captain' },
              { syntax: '!war attacks <alias> <count>', description: 'Set an exact attack count.', audience: 'captain' },
              { syntax: '!war check', description: 'List players below the required count.', audience: 'captain' },
              { syntax: '!war board', description: 'Start or refresh the live board; `!war board stop` stops it.', audience: 'captain' },
              { syntax: '!war report', description: 'Final missed and excused report.' },
              { syntax: '!war cancel', description: 'Clear the war, lists, pings and board. No warnings forwarded.', audience: 'captain' },
              { syntax: '!war set attacks <1-6>', description: 'Set the team attack requirement.', audience: 'captain' },
              { syntax: '!war set exempt on|off', description: 'Choose whether absences are excused.', audience: 'captain' },
            ],
          },
        ],
      },
      {
        heading: 'When a report is wrong',
        blocks: [
          {
            kind: 'text',
            text: 'Staff can react with ❌ to undo a completed typed report, or correct the count with `!war attacks <alias> <count>`. The dashboard War page has a `Reset attacks` action on the Attendance row, which puts the player back on missing. A full reset is a sensitive action: for staff and team leads it is sent to the server owner for approval before anything changes.',
          },
        ],
      },
      {
        heading: 'War end and the notice',
        blocks: [
          {
            kind: 'text',
            text: 'At the war\'s end (T+48h normally; T+72h in Legendary League) the bot posts the war-end notice naming the still-missing players. It mentions that team\'s Lead and Co-leads first; when the team has no captains in those slots it falls back to server staff appointed with the `War` feature, then to the team role or `@here`. It never uses a guild-wide role mention. The pending warning rows appear only after this notice has gone out.',
          },
        ],
      },
    ],
    related: ['war-attendance-warnings', 'aliases-and-teams', 'pings-not-arriving'],
    links: [{ label: 'War page in the dashboard', href: '/dashboard' }],
    updated: '2026-12-04',
  },
  {
    slug: 'war-attendance-warnings',
    title: 'Attendance, rating and the warning list',
    category: 'war',
    summary:
      'The War page shows who reported, a per-player grade and a warning list that survives the war. This guide explains each one and how warnings are issued.',
    keywords: ['attendance', 'rating', 'warnings', 'pending', 'excused', 'war end'],
    sections: [
      {
        heading: 'Attendance on the War page',
        blocks: [
          {
            kind: 'text',
            text: 'The War page lists every rostered alias against the attack requirement for the current war. The statuses are Done, Partial, Not reported and Excused. Members can see this so the team can chase itself; staff can still add or remove missing entries.',
          },
        ],
      },
      {
        heading: 'Rating and grades',
        blocks: [
          {
            kind: 'text',
            text: 'Each player has one war score and a grade from A+ to D, based on their reports. Members can see the grade. The raw attack log and the undo trail are visible to staff and captains only.',
          },
        ],
      },
      {
        heading: 'Excused absences',
        blocks: [
          {
            kind: 'text',
            text: 'Link an `Absence channel` in `Server setup`. A player posts a date range in that channel, for example `Requesting a leave from 18th to 21st`; the bot uses the author\'s own alias and replies with the period and day count. To post for someone else, or cover several players, name the alias before the dates (`sam 19 Nov - 21 Nov`, `sam: 18th to 21st`); a plain `@mention` works too. The bot excuses the player only while the period is running and chases them again when it ends. Editing or deleting the post changes the excuse.',
          },
          {
            kind: 'text',
            text: 'On the dashboard, open **Absences** (under Workspace) to see current and upcoming leave with team, period and day count. Staff with the war feature, and team captains for their own team, can add a dated absence for a player or remove an entry. An absence posted in Discord is revoked by editing or deleting that post; removing it on the dashboard does not delete the message.',
          },
          {
            kind: 'text',
            text: 'Staff can use `!war absent add` and `!war absent remove` for a manual, undated excuse. The team or server `exempt` setting decides whether absences are excused at all.',
          },
        ],
      },
      {
        heading: 'The warning list',
        blocks: [
          {
            kind: 'text',
            text: 'After the war-end notice (which names that team\'s Lead and Co-leads), every alias still missing becomes a Pending row in the persistent warning list, under the Warnings tab on the War page. Staff open a row and choose `Issue warning`. The bot posts the one-player warning ping in that team war channel, and the row becomes Warned. The list survives the war.',
          },
          {
            kind: 'text',
            text: 'A manual `!warning add` also sends a DM to the player. A warning recorded from the dashboard does not send a DM. `!war cancel` forwards no warnings at all.',
          },
        ],
      },
      {
        heading: 'Warning commands',
        blocks: [
          {
            kind: 'commands',
            items: [
              { syntax: '!warning add @user <reason>', description: 'Record a warning and DM the player. The player needs an alias.', audience: 'staff' },
              { syntax: '!warning list', description: 'Recent warnings in the server.', audience: 'staff' },
              { syntax: '!warning list @user', description: 'One player\'s warnings.', audience: 'staff' },
              { syntax: '!warning remove <id>', description: 'Remove a warning by its numeric id.', audience: 'staff' },
            ],
          },
          {
            kind: 'text',
            text: '`!war warning add|list|remove` is an alias of the same commands.',
          },
        ],
      },
    ],
    related: ['war-tracking', 'server-setup', 'aliases-and-teams'],
    links: [{ label: 'War page in the dashboard', href: '/dashboard' }],
    updated: '2026-12-04',
  },
  {
    slug: 'race-tracking',
    title: 'Race nodes, DYP targets and nudges',
    category: 'race',
    summary:
      'The race tracker follows the current node with DYP as the first target. Captains set targets, players mark progress, and a 60-second loop nudges the players who still owe.',
    keywords: ['race', 'dyp', 'ofa', 'je', 'node', 'nudge'],
    sections: [
      {
        heading: 'What the race tracker follows',
        blocks: [
          {
            kind: 'text',
            text: 'Race tracking follows the current node, with DYP as the first target. `!race` shows the lap and node, the DYP target and progress, and the OFA and JE state. The Race page shows the same tracker with the controls for staff. Race tracking needs an active server plan.',
          },
        ],
      },
      {
        heading: 'Set the node targets',
        blocks: [
          {
            kind: 'text',
            text: 'Captains set targets in the race channel or on the Race page.',
          },
          {
            kind: 'commands',
            items: [
              { syntax: '!race set dyp <number>', description: 'Set the DYP target. Accepts 15 or 1.5K.', audience: 'captain' },
              { syntax: '!race set progress <number>', description: 'Set the current DYP progress.', audience: 'captain' },
              { syntax: '!race set task <text>', description: 'Label the current DYP task.', audience: 'captain' },
              { syntax: '!race set node <lap.node>', description: 'Jump to a node, for example 2.3.', audience: 'captain' },
              { syntax: '!race newnode', description: 'Advance to the next node and reset the task targets.', audience: 'captain' },
              { syntax: '!race clear', description: 'Stop the pings and keep the current node.', audience: 'captain' },
            ],
          },
        ],
      },
      {
        heading: 'Mark progress',
        blocks: [
          {
            kind: 'commands',
            items: [
              { syntax: '!dyp done', description: 'Count yourself once for the DYP target. Also works as !dmp done.' },
              { syntax: '!ofa done', description: 'Mark the OFA as done. Staff or the assigned OFA holder can use it.' },
              { syntax: '!je progress <n>', description: 'Record JE progress.', audience: 'captain' },
            ],
          },
        ],
      },
      {
        heading: 'Nudges and quiet periods',
        blocks: [
          {
            kind: 'text',
            text: 'A 60-second loop pings players who are awake, still pending and not ignoring race pings, until the node target is reached. Each node has a ping cap. `!race ping` sends a manual nudge to the pending players.',
          },
          {
            kind: 'text',
            text: 'To pause your own pings, use `!ignore 30m`. `!ignore 2h`, `!ignore 1d` and `!unignore` work the same way. Pings follow each player\'s quiet hours when a timezone is known.',
          },
        ],
      },
      {
        heading: 'Where to watch',
        blocks: [
          {
            kind: 'text',
            text: 'The Race page shows the live tracker, the DYP target, OFA and JE, and a player list with ping and unmute actions. Staff can add a player by alias and send a single-player ping from the same page.',
          },
        ],
      },
    ],
    related: ['war-tracking', 'dashboard-tour', 'discord-commands'],
    links: [{ label: 'Race page in the dashboard', href: '/dashboard' }],
    updated: '2026-12-04',
  },
  {
    slug: 'maze-pings',
    title: 'Maze discount windows and scheduled pings',
    category: 'maze',
    summary:
      'Maze pings follow fixed discount windows measured from the event start. Staff set the start once; the bot and dashboard handle the schedule.',
    keywords: ['maze', 'discount', 'ping', 'alerts', 'window', 'schedule'],
    sections: [
      {
        heading: 'Discount windows',
        blocks: [
          {
            kind: 'text',
            text: 'Maze discount windows are measured from the event start, not from when the bot was set up. The standard ladder is:',
          },
          {
            kind: 'list',
            items: [
              '50% from hour 0 to hour 5.',
              '20% from hour 5 to hour 13.',
              '10% from hour 24 to hour 36.',
              '10% from hour 72 to hour 84.',
              '10% from hour 120 to hour 132.',
              '20% from hour 164 to hour 168.',
            ],
          },
        ],
      },
      {
        heading: 'Set the start',
        blocks: [
          {
            kind: 'text',
            text: 'The shared calendar and discount ladder are platform-operator owned. The Maze page shows the live event and builds each server\'s schedule; platform operators set or correct the shared start from its shared-calendar controls or with `!maze start 7d 6d21h47m` or a date such as `!maze start 7d 05/11`. Server staff still use `!maze status`, `!maze ping` and `!maze set ping` for their own server, and `!maze stop` turns its alerts off.',
          },
        ],
      },
      {
        heading: 'Who is pinged and where',
        blocks: [
          {
            kind: 'text',
            text: 'Server pings go to the channel linked as `Maze channel` in `Server setup`. Staff choose the mention mode with `!maze set ping here|everyone|role @role|none`. Each member can choose a personal mode with `!maze alerts here`, `!maze alerts dm` or `!maze alerts off`.',
          },
          {
            kind: 'text',
            text: 'Player Pass holders can receive the same windows as DMs with `!maze alerts on` and `!maze alerts off`. Those DMs do not depend on a server channel.',
          },
        ],
      },
      {
        heading: 'Manual and test pings',
        blocks: [
          {
            kind: 'text',
            text: 'Staff can send a discount ping at once with `!maze ping` or `!maze ping 20%`. The Maze page has the same action. A manual ping is the quickest way to test whether the linked channel and mention mode are correct.',
          },
        ],
      },
      {
        heading: 'Maze commands',
        blocks: [
          {
            kind: 'commands',
            items: [
              { syntax: '!maze status', description: 'Live event, next windows and your alert setting.' },
              { syntax: '!maze start 7d <countdown|date>', description: 'Platform operators only: set the shared maze start.', audience: 'operator' },
              { syntax: '!maze stop', description: 'Turn server maze alerts off.', audience: 'staff' },
              { syntax: '!maze ping [percent]', description: 'Send a discount ping now.', audience: 'staff' },
              { syntax: '!maze alerts here|dm|off', description: 'Set your own server alert mode.' },
              { syntax: '!maze set ping here|everyone|role @role|none', description: 'Set the mention mode for server pings.', audience: 'staff' },
            ],
          },
        ],
      },
    ],
    related: ['pings-not-arriving', 'server-setup', 'player-pass', 'dashboard-tour'],
    links: [{ label: 'Maze page in the dashboard', href: '/dashboard' }],
    updated: '2026-12-04',
  },
  {
    slug: 'player-pass',
    title: 'Player Pass: trial, price and DM commands',
    category: 'player-pass',
    summary:
      'The Player Pass is a personal pass for maze and island alerts. It works in DMs, needs no server and starts with a 14-day free trial.',
    keywords: ['player pass', 'trial', 'subscription', 'dm', 'alerts', 'price'],
    sections: [
      {
        heading: 'What the pass covers',
        blocks: [
          {
            kind: 'text',
            text: 'The Player Pass is a personal pass. It does not need a server or an admin. It sends two kinds of DM: maze discount windows and Progressive Islands claim and collect pings. Both arrive in your local time.',
          },
        ],
      },
      {
        heading: 'Trial and price',
        blocks: [
          {
            kind: 'text',
            text: 'The trial lasts 14 days and gives full access. It needs no card and does not auto-charge. Start it with **Start my free trial** on `/player`; it also starts automatically on your first Player Hub visit. Each Discord account gets one trial.',
          },
          {
            kind: 'text',
            text: 'After the trial, the pass costs USD $1.99 per month or $14.99 per year, or INR ₹99 per month or ₹699 per year.',
          },
        ],
      },
      {
        heading: 'DM commands',
        blocks: [
          {
            kind: 'commands',
            items: [
              { syntax: '!pass', description: 'Pass state, expiry and the dashboard link.' },
              { syntax: '!island status', description: 'Target node, the next pings and the gem estimate.' },
              { syntax: '!maze status', description: 'Live maze and your alert setting.' },
              { syntax: '!maze alerts on|off', description: 'Turn maze discount DMs on or off.' },
            ],
          },
          {
            kind: 'text',
            text: 'These work in a direct message to the bot. `!help` in a DM shows the same player overview.',
          },
        ],
      },
      {
        heading: 'Manage it in the Player Hub',
        blocks: [
          {
            kind: 'text',
            text: '`/player` starts the trial and links to the hub. `/player/hub` shows the pass card, the trial countdown, your alert toggles, the island plan summary and the next pings. The plan picker has an INR / USD switch. INR checkout uses Cashfree and USD checkout uses Paddle.',
          },
          {
            kind: 'text',
            text: 'If the pass is not active, the hub stays visible but the premium controls are locked until you subscribe.',
          },
        ],
      },
      {
        heading: 'When the pass ends',
        blocks: [
          {
            kind: 'text',
            text: 'When the trial or a paid pass runs out, DM commands answer that the trial has ended and point to the dashboard. Paying restores them immediately, because the bot checks the pass on every command. Saved island plans stay in place and resume when a pass is active again.',
          },
        ],
      },
    ],
    related: ['progressive-islands', 'maze-pings', 'billing-and-trial', 'contact-support'],
    links: [
      { label: 'Player page', href: '/player' },
      { label: 'Player Hub', href: '/player/hub' },
    ],
    updated: '2026-12-04',
  },
  {
    slug: 'progressive-islands',
    title: 'Progressive Islands: plan and collect pings',
    category: 'player-pass',
    summary:
      'Pick a target node and the dashboard builds the cheapest gem plan it can from the captured ladder. Pings arrive shortly after each claim or collect moment.',
    keywords: ['islands', 'progressive islands', 'plan', 'gems', 'node', 'collect'],
    sections: [
      {
        heading: 'How the island plan works',
        blocks: [
          {
            kind: 'text',
            text: 'Progressive Islands gives you a plan to reach a target node. You pick the node, and the dashboard builds the cheapest gem plan it can from the captured ladder of drop rates and claim prices. Each ping arrives 2 minutes after a claim or collect moment, with the gem estimate for the next step.',
          },
        ],
      },
      {
        heading: 'Set the target',
        blocks: [
          {
            kind: 'text',
            text: 'Open `/player/islands` and choose the event. On the event page, pick the target node. The plan uses the full event window by default, because item pools keep filling until the event ends. A shorter safety buffer can be set if you want the plan to finish earlier.',
          },
        ],
      },
      {
        heading: 'Pings and corrections',
        blocks: [
          {
            kind: 'text',
            text: 'Pings follow your local time and the plan. If you miss a collection, open the island page and enter the time left and what you have collected for each resource. The plan is rebuilt from that moment to the same target. The gem estimate rises only as far as it must.',
          },
          {
            kind: 'text',
            text: '`!island status` in Discord shows the target node, the next pings and the estimate.',
          },
        ],
      },
      {
        heading: 'What needs an active pass',
        blocks: [
          {
            kind: 'text',
            text: 'The island plan and its pings need an active Player Pass or trial. The 14-day trial includes them. Without an active pass, the plan is still saved but the pings stop until a pass is paid for. Start or renew the pass on `/player`.',
          },
        ],
      },
    ],
    related: ['player-pass', 'maze-pings', 'pings-not-arriving'],
    links: [
      { label: 'Player page', href: '/player' },
      { label: 'Player Hub', href: '/player/hub' },
    ],
    updated: '2026-12-04',
  },
  {
    slug: 'aliases-and-teams',
    title: 'Aliases, teams and captains',
    category: 'dashboard',
    summary:
      'Aliases link in-game names to Discord users and decide who is on the war roster. Teams group players, and captains run one team without touching server settings.',
    keywords: ['aliases', 'teams', 'captains', 'roster', 'membership', 'rename'],
    sections: [
      {
        heading: 'Aliases are the membership source',
        blocks: [
          {
            kind: 'text',
            text: 'An alias is the in-game name the bot uses in war lists instead of a Discord mention. Aliases decide who is on the roster for war, so lists stay readable and no one is accidentally pinged.',
          },
        ],
      },
      {
        heading: 'Managing aliases',
        blocks: [
          {
            kind: 'text',
            text: 'The `Aliases` page is the main editor. Add an alias, rename one, claim an unclaimed alias for a Discord user, or remove aliases. A rename moves live war counts and lists to the new name. `!alias sync` imports server members who are war players — anyone holding a team role, on a team roster or a captain; visitors and staff-only accounts are skipped. If no team role, roster or captain is configured it refuses instead of importing everyone; use `!alias sync @role` / `@user` for an exact pick, or `!alias sync all` to deliberately import every member. `!alias list` flags aliases whose Discord member has left the server, `!alias prune` removes aliases of departed members and non-players, and `!alias prune @role` removes exactly the aliases of that role (the quick way to drop visitor aliases from an older import). Bulk removal (`!alias prune`) by staff or team leads is sent to the server owner for approval; the owner and creator apply it directly. A manual `!alias sync` is two-step: it lists the aliases it would add and writes nothing until staff press Confirm. Separately, an automatic pass runs on member/role events and every ~2 minutes: it adds aliases for team players who have none and removes aliases of members who left or are no longer players. Manually deleting an active team player\'s alias is undone by that pass; remove them from the team/roster first.',
          },
          {
            kind: 'text',
            text: 'A player needs an alias before they can be added to a team.',
          },
        ],
      },
      {
        heading: 'Teams and rosters',
        blocks: [
          {
            kind: 'text',
            text: 'A server can run a main team and feeder or recruiting teams. Each team has its own roster and war channel, and its own war rules for required attacks and excused absences. `!team list` shows the teams and their rules. `!team players <team>` shows a roster. `!team add @user <team>` moves a player from their old team and cleans that team war list.',
          },
        ],
      },
      {
        heading: 'Captains',
        blocks: [
          {
            kind: 'text',
            text: 'Each team has 5 captain slots: 1 Lead, 3 Co-leads and 1 Helper. Every slot is optional, so fill only the ones you use; the labels are display only and every captain acts on their own team only. They run the war board, attacks, missing and absent lists, race board and roster for that team, in the bot and on the dashboard. They cannot open server settings, manage aliases or maze, change billing, or work in another team. The owner assigns captains on the team editor, and the war-end notice names that team\'s Lead and Co-leads.',
          },
        ],
      },
      {
        heading: 'Commands',
        blocks: [
          {
            kind: 'commands',
            items: [
              { syntax: '!alias list', description: 'Aliases, with departed members flagged.', audience: 'staff' },
              { syntax: '!alias add @user <alias>', description: 'Map a member to an in-game name.', audience: 'staff' },
              { syntax: '!alias rename <old> <new>', description: 'Rename an alias and move live war counts.', audience: 'staff' },
              { syntax: '!alias sync', description: 'Import team players as aliases; refuses when no team scope is set.', audience: 'staff' },
              { syntax: '!alias sync @TeamRole', description: 'Import every member with that team role, named from their server nickname (username if taken). Mention several roles or users to import more than one team, e.g. !alias sync @FBW @LC. Members with an alias already are skipped; members whose names are all taken are listed so you can use !alias add.', audience: 'staff' },
              { syntax: '!alias sync all', description: 'Deliberately import every server member.', audience: 'staff' },
              { syntax: '!alias prune', description: 'Remove aliases of departed members and non-players.', audience: 'staff' },
              { syntax: '!alias prune @role @user', description: 'Remove exactly the mentioned members’ aliases.', audience: 'staff' },
              { syntax: '!team list', description: 'Teams, roster size and war rules.' },
              { syntax: '!team players <team>', description: 'Roster for one team.', audience: 'captain' },
              { syntax: '!team add|remove @user', description: 'Move a player between teams or remove them.', audience: 'captain' },
            ],
          },
        ],
      },
    ],
    related: ['server-setup', 'war-tracking', 'war-attendance-warnings'],
    links: [{ label: 'Aliases page in the dashboard', href: '/dashboard' }],
    updated: '2026-12-04',
  },
  {
    slug: 'server-setup',
    title: 'Server setup: channels, staff and approvals',
    category: 'dashboard',
    summary:
      'Server setup is where the owner links channels, names teams, assigns captains, appoints staff with feature checkboxes and reviews the owner-approval queue and its audit trail.',
    keywords: ['server setup', 'channels', 'staff appointments', 'feature checkboxes', 'captains', 'approvals', 'audit'],
    sections: [
      {
        heading: 'Where it is',
        blocks: [
          {
            kind: 'text',
            text: '`Manage` then `Server setup` is the single place to link channels, name teams, assign captains and appoint staff. The owner sees the whole page; everyone else needs the `Server setup` feature. The Overview page and the Settings page link straight to it.',
          },
        ],
      },
      {
        heading: 'Staff appointments',
        blocks: [
          {
            kind: 'text',
            text: 'The Discord server owner has every feature on that server, and so do the creator ids in `CREATOR_DISCORD_IDS`. Members with Discord `Administrator` or `Manage Server` get every feature unless they are appointed; once the owner or creator appoints someone, the ticked features are the grant and take precedence over Discord permissions. For everyone else, the owner or creator appoints server staff here: pick a member from the alias list, choose a tier and tick the features that person may use. Defaults: Admin = every feature; Helper = War, Race, Maze and Aliases; Staff = War and Race. The owner or creator can tick or untick any feature per person. Appointees are listed with their features, and editing or removing an appointment is owner/creator-only. The creator tier never appears here or anywhere in Server setup.',
          },
          {
            kind: 'list',
            items: [
              '`War`: war clock, attacks, missing and absent lists, board, warnings, rating.',
              '`Race`: race nodes, DYP targets and reminder pings.',
              '`Maze`: maze schedule, discount alerts and test pings.',
              '`Aliases`: add, remove, sync and prune aliases.',
              '`Teams`: create, rename and delete teams, rosters and captain slots.',
              '`Server setup`: channels, staff appointments and this page.',
            ],
          },
          {
            kind: 'note',
            tone: 'info',
            title: 'No aliases yet?',
            text: 'Appointments are picked from the server alias list. Run `!alias sync` in Discord, then reload `Server setup`.',
          },
        ],
      },
      {
        heading: 'What is not a feature',
        blocks: [
          {
            kind: 'text',
            text: 'Overview, Billing, plan information and Help & Support are open to every member, so any member can start a payment for the owner. Paying activates premium only: it never grants staff or owner rights and never changes the owner.',
          },
        ],
      },
      {
        heading: 'Approvals (owner only)',
        blocks: [
          {
            kind: 'text',
            text: 'The owner and creator see `Server setup` → `Approvals`: the sensitive actions waiting for a decision and the settled history (Approved, Rejected, Expired, Could not be applied). Staff and team leads never apply these actions directly; they are queued and the bot DMs the Discord server owner `Accept` / `Reject`. The change applies only after Accept, and a request expires after 48 hours. Rejecting or ignoring one changes nothing. Discord `Administrator` / `Manage Server` does not bypass the queue; only the server owner and creator do.',
          },
          {
            kind: 'list',
            items: [
              'Delete a team (its roster and captain slots go with it).',
              'Wipe or rename a roster.',
              'Bulk alias rename or remove.',
              'Reset a player\'s war attacks from the war attendance row.',
              'Change or cancel the server plan.',
              'Change server or team channels.',
              'A mass team action (bulk roster add or remove).',
              'Remove a server staff appointment — owner/creator-only, so it is never queued.',
            ],
          },
        ],
      },
      {
        heading: 'Channels',
        blocks: [
          {
            kind: 'list',
            items: [
              '`War channel ID`: one per team. War pings, reminders and the live board post here.',
              '`Race channel ID` (optional): race pings and the race role. Falls back to the war channel and team role when empty.',
              '`Maze channel ID`: server maze discount pings and alerts.',
              '`Absence channel ID`: players post one absence per line; the bot excuses them only while the period runs.',
            ],
          },
          {
            kind: 'text',
            text: 'If you move a channel, update the ID. The bot keeps posting to the old channel until you do.',
          },
        ],
      },
      {
        heading: 'Teams and captains',
        blocks: [
          {
            kind: 'text',
            text: 'Create a team, give it a name, paste its team role ID and war channel ID, and save. Then assign captains on the team editor, up to 5 per team (1 Lead, 3 Co-leads and 1 Helper; fill only what you need). The team role lets the bot check reports in that team war channel even when a player posts from a second account.',
          },
        ],
      },
      {
        heading: 'Find IDs and save',
        blocks: [
          {
            kind: 'text',
            text: 'Role and channel IDs are long numbers. Enable Developer Mode in Discord, then right-click a role or channel and choose `Copy ID`. In the server, `!ids` shows the server, channel and your own ID, `!ids roles` lists role IDs, and `!roles` lists roles with member counts. Save each section separately; the page confirms every save. The `Staff` block does not take IDs: appointments are picked from the alias list, so run `!alias sync` first when no aliases exist.',
          },
        ],
      },
    ],
    related: ['bot-permissions', 'aliases-and-teams', 'pings-not-arriving', 'dashboard-tour', 'staff-appointments', 'owner-approvals'],
    links: [{ label: 'Server setup page', href: '/dashboard' }],
    updated: '2026-12-04',
  },
  {
    slug: 'staff-appointments',
    title: 'Staff appointments and feature checkboxes',
    category: 'permissions',
    summary:
      'How the owner or creator appoints server staff from the alias list, what each tier ticks by default, and what the creator and owner layers can do.',
    keywords: ['staff', 'appointments', 'permissions', 'feature checkboxes', 'owner', 'creator'],
    sections: [
      {
        heading: 'Who can do what',
        blocks: [
          {
            kind: 'list',
            items: [
              'Creator: Discord ids in `CREATOR_DISCORD_IDS` on the bot host and on Forkrail. Owner-level on every server where they are a member, and never shown in Server setup or any staff list.',
              'Owner: the Discord server owner, mirrored to the database automatically, including after an ownership transfer. Every feature on that server: billing, teams, appointments, channels.',
              'Discord Administrator / Manage Server: every feature unless they are an appointed staff member; an appointment\'s ticked features then win.',
              'Server staff: appointed by the owner or creator with a tier and feature checkboxes. Only the ticked features work.',
              'Team lead / co-lead / helper: the 5 captain slots per team are labelled Lead / Co-lead / Helper (1 / 3 / 1), assigned on the team editor by the owner, creator, or staff with the Teams/Server setup feature. Team only: war board, attacks, missing and absent, race board, roster.',
              'Member: anyone with an alias. Read-only dashboard.',
            ],
          },
          {
            kind: 'text',
            text: 'Paying activates premium only. It never grants staff or owner rights and never changes the owner. Overview, Billing, plan information and Help & Support stay open to every member, so any member can start a payment for the owner.',
          },
        ],
      },
      {
        heading: 'Appoint someone',
        blocks: [
          {
            kind: 'list',
            ordered: true,
            items: [
              'Run `!alias sync` in Discord if the server has no aliases yet: appointments are picked from the alias list.',
              'Open `Manage` then `Server setup` and find the `Staff` block. Only the owner or creator can change it.',
              'Pick the member by alias, choose `Admin`, `Helper` or `Staff`, and tick the features. Defaults: Admin = all; Helper = War, Race, Maze and Aliases; Staff = War and Race.',
              'Save. The appointee is listed with their features and can use those features on the dashboard and in the bot.',
            ],
          },
          {
            kind: 'note',
            tone: 'info',
            title: 'Editing and removing',
            text: 'The owner or creator can change a tier or feature ticks at any time, or remove the appointment. Staff cannot appoint themselves or each other.',
          },
        ],
      },
      {
        heading: 'Features',
        blocks: [
          {
            kind: 'list',
            items: [
              '`War`: war clock, attacks, missing and absent lists, board, warnings, rating.',
              '`Race`: race nodes, DYP targets and reminder pings.',
              '`Maze`: maze schedule, discount alerts and test pings.',
              '`Aliases`: add, remove, sync and prune aliases.',
              '`Teams`: create, rename and delete teams, rosters and captain slots.',
              '`Server setup`: channels, staff appointments and this page.',
            ],
          },
          {
            kind: 'text',
            text: 'Feature ticks decide what a person can open and do, but they do not bypass the owner approval queue: sensitive actions from appointed staff or team leads still wait for the owner\'s Accept / Reject. See `Owner approvals for sensitive actions`.',
          },
        ],
      },
    ],
    related: ['server-setup', 'account-and-login', 'aliases-and-teams', 'owner-approvals'],
    links: [{ label: 'Server setup page', href: '/dashboard' }],
    updated: '2026-12-06',
  },
  {
    slug: 'owner-approvals',
    title: 'Owner approvals for sensitive actions',
    category: 'permissions',
    summary:
      'Sensitive staff actions are queued for the server owner: the bot DMs Accept / Reject, applies only after Accept, and keeps the audit trail in Server setup -> Approvals.',
    keywords: ['approvals', 'approval queue', 'owner approval', 'sensitive actions', 'audit trail', '48 hours'],
    sections: [
      {
        heading: 'Who bypasses the queue',
        blocks: [
          {
            kind: 'text',
            text: 'The Discord server owner and the creator ids in `CREATOR_DISCORD_IDS` apply sensitive actions directly. Everyone else — appointed staff and team leads — is queued. Discord `Administrator` / `Manage Server` is **not** a bypass: it grants full feature access unless the holder is appointed (then the ticked features win), but sensitive actions still wait for the owner.',
          },
        ],
      },
      {
        heading: 'What goes to the owner',
        blocks: [
          {
            kind: 'list',
            items: [
              'Delete a team.',
              'Wipe or rename a roster.',
              'Bulk alias rename or remove.',
              'Reset a player\'s war attacks from the attendance row.',
              'Change or cancel the server plan.',
              'Change server or team channels.',
              'A mass team action (bulk roster add or remove).',
            ],
          },
          {
            kind: 'text',
            text: 'Removing a server staff appointment is owner/creator-only, so it never enters the queue.',
          },
        ],
      },
      {
        heading: 'What the requester sees',
        blocks: [
          {
            kind: 'text',
            text: 'The dashboard says the action was sent to the owner for approval, and the bot replies the same way in Discord. Nothing is applied. If the owner accepts, the bot applies the change through the normal code path and records the result. If the owner rejects it, or 48 hours pass without a decision, nothing changes.',
          },
          {
            kind: 'note',
            tone: 'info',
            title: 'Owner DMs closed?',
            text: 'The request stays pending and expires after 48 hours. The owner can still decide it from `Server setup` → `Approvals` while it waits.',
          },
        ],
      },
      {
        heading: 'What the owner sees',
        blocks: [
          {
            kind: 'list',
            items: [
              'A bot DM naming the action, the details and who requested it, with `Accept` and `Reject` buttons.',
              'The `Approvals` card in `Server setup`: pending requests on top, then the history with the decision, who made it, when it applied, and any apply error.',
              'Only the server owner and the creator can decide a request.',
            ],
          },
        ],
      },
    ],
    related: ['server-setup', 'staff-appointments', 'account-and-login'],
    links: [{ label: 'Server setup page', href: '/dashboard' }],
    updated: '2026-12-06',
  },
  {
    slug: 'dashboard-tour',
    title: 'What every dashboard page does',
    category: 'dashboard',
    summary:
      'A short tour of the server dashboard, from Overview to Billing, plus the three player pages. Use it to find the page that holds a setting.',
    keywords: ['dashboard', 'pages', 'navigation', 'overview', 'settings', 'billing page'],
    sections: [
      {
        heading: 'The server dashboard',
        blocks: [
          {
            kind: 'text',
            text: 'The server dashboard is scoped to one Discord server. The server picker at the top of the sidebar switches between servers you manage. `Manage` groups the pages that change the server; the other pages show live data.',
          },
        ],
      },
      {
        heading: 'Overview',
        blocks: [
          {
            kind: 'text',
            text: 'The Overview page summarises the server: teams, captains, linked channels and roles, and the live snapshot for each team. It also shows the plan and trial state, and links to `Server setup` for anything that is missing.',
          },
        ],
      },
      {
        heading: 'War',
        blocks: [
          {
            kind: 'text',
            text: 'The War page has the current war clock and live board. The tabs are Attendance, Ratings, Warnings and Log. Attendance and Ratings are visible to members; the raw Log needs the `War` feature. Warnings holds the persistent warning list and the `Issue warning` action. `Reset attacks` on an attendance row is a sensitive action: staff and team leads queue it for the owner first.',
          },
        ],
      },
      {
        heading: 'Race and Maze',
        blocks: [
          {
            kind: 'text',
            text: 'The Race page shows the node, the DYP target, OFA and JE state, and the player list with ping actions. The Maze page holds the shared maze schedule, start countdown, discount ladder and calendar (platform-operator controls), plus each server\'s ping controls.',
          },
        ],
      },
      {
        heading: 'Setup, Aliases, Settings and Billing',
        blocks: [
          {
            kind: 'text',
            text: '`Server setup` links channels, names teams, assigns captains and appoints staff with feature checkboxes. For the owner and creator it also shows `Approvals`: the sensitive-action queue and its audit history. `Aliases` manages in-game names. `Settings` holds the Light / Dark / Match device switch, your account details and the server plan summary. `Billing` holds the plan picker and the current plan state; every member can open it, and the sidebar also links `Help & Support`.',
          },
        ],
      },
      {
        heading: 'Player pages',
        blocks: [
          {
            kind: 'text',
            text: '`/player` starts the Player Pass trial and links to the hub. `/player/hub` has the pass card, alert toggles and island plan. `/player/islands/<slug>` sets the target node for one island event.',
          },
        ],
      },
    ],
    related: ['server-setup', 'war-tracking', 'account-and-login', 'billing-and-trial'],
    links: [
      { label: 'Server dashboard', href: '/dashboard' },
      { label: 'Player page', href: '/player' },
      { label: 'Player Hub', href: '/player/hub' },
    ],
    updated: '2026-12-04',
  },
  {
    slug: 'billing-and-trial',
    title: 'Trial, plans and payments',
    category: 'billing',
    summary:
      'Server plans start with a 14-day trial. Team covers one team, Alliance covers unlimited teams. This guide lists the prices, payment methods and what an inactive plan changes.',
    keywords: ['billing', 'trial', 'plan', 'price', 'payment', 'expired'],
    sections: [
      {
        heading: 'Server trial',
        blocks: [
          {
            kind: 'text',
            text: 'A new server starts with a 14-day free trial of every feature. No card is needed. The sidebar shows the days left. When the trial ends and no plan is paid, the server moves to the Free plan: war tracking, reminders, setup, aliases and one team keep working, while live board refreshes, warnings, absence, race and maze pause until a plan is active.',
          },
        ],
      },
      {
        heading: 'Server plans and prices',
        blocks: [
          {
            kind: 'list',
            items: [
              'Team: USD $3.99 per month or $34 per year. INR ₹299 per month or ₹2,499 per year. One tracked team.',
              'Alliance: USD $5.99 per month or $49 per year. INR ₹449 per month or ₹3,499 per year. Unlimited teams.',
              'Both plans unlock every server feature. They differ only in how many teams the server can track (Team = 1, Alliance = unlimited); each team has its own war channel, while the maze and absence channels are one per server.',
            ],
          },
        ],
      },
      {
        heading: 'Paying',
        blocks: [
          {
            kind: 'text',
            text: 'Open `Billing` from the server sidebar. The plan picker has an INR / USD switch. USD checkout uses Paddle and INR checkout uses Cashfree. The dashboard shows the same picker as the landing page, and one plan covers every staff member in the server.',
          },
        ],
      },
      {
        heading: 'When a plan is inactive',
        blocks: [
          {
            kind: 'text',
            text: 'Paid automations (`!maze`, `!race`, `!absence`, `!warning`), live-board refreshes and `!war board` are locked without a paid plan or active trial. War tracking, reminders, setup, aliases, one team, `!help`, `!pass`, `!war help`, `!maze help` and `!island` keep working. A war that is already running still ends on schedule: the bot records the final list, posts the end notice and creates the pending warning rows.',
          },
          {
            kind: 'text',
            text: 'Live-board refreshes, absence exemptions, warnings and queued maze or warning pings do not post. Scheduled war reminders still post on the Free plan. Nothing is marked as sent for the paid features, so anything still in its window resumes after an upgrade.',
          },
        ],
      },
      {
        heading: 'Player Pass billing',
        blocks: [
          {
            kind: 'text',
            text: 'The Player Pass trial lasts 14 days, needs no card and does not auto-charge. After that it is USD $1.99 per month or $14.99 per year, or INR ₹99 per month or ₹699 per year. Start it on `/player` and manage it in `/player/hub`.',
          },
          {
            kind: 'text',
            text: 'For a billing issue or a manual claim, email `warbot.support@gmail.com` with the Discord account and the payment reference.',
          },
        ],
      },
    ],
    related: ['player-pass', 'account-and-login', 'contact-support'],
    links: [
      { label: 'Billing page', href: '/dashboard' },
      { label: 'Player page', href: '/player' },
      { label: 'Legal', href: '/legal' },
    ],
    updated: '2026-12-04',
  },
  {
    slug: 'account-and-login',
    title: 'Signing in, access and read-only mode',
    category: 'dashboard',
    summary:
      'Sign in with Discord, and the dashboard works out what you can change. This guide covers the two sign-in paths, the read-only and view-only banners, and session recovery.',
    keywords: ['login', 'sign in', 'access', 'read only', 'view only', 'account'],
    sections: [
      {
        heading: 'Signing in',
        blocks: [
          {
            kind: 'text',
            text: 'Sign in with Discord. On the landing page, the Individual Pass card\'s trial button opens `/player`, where the trial starts. **Sign in** and the Team/Alliance trial buttons sign in for a server and open the chooser: the owner and appointed staff can choose Server dashboard or Player Hub; everyone else goes to the Player Hub.',
          },
        ],
      },
      {
        heading: 'Who can manage a server',
        blocks: [
          {
            kind: 'text',
            text: 'Access adds up in layers. The creator (Discord ids in `CREATOR_DISCORD_IDS`) is owner-level on every server where they are a member and is never listed in Server setup. The Discord server owner has every feature on that server, and ownership transfers are picked up automatically. Members with Discord `Administrator` or `Manage Server` get every feature unless they are appointed; once appointed, the ticked features are the grant. The owner or creator appoints server staff under `Server setup` → `Staff` with a tier and feature checkboxes; each appointee gets only the ticked features. Team leads, co-leads and helpers are captain slots the owner assigns on the team editor; they act on their own team only. A player whose alias is on an active server (trial or paid) and who is in none of those layers gets a read-only dashboard: data is visible, changes are not. Paying for a plan is separate: it activates premium and never grants staff rights.',
          },
          {
            kind: 'text',
            text: 'Sensitive actions are separate from features. Deleting a team, wiping or renaming a roster, bulk alias removal, resetting war attacks, and plan or channel changes never apply directly for staff or team leads: they are queued and the bot DMs the Discord server owner `Accept` / `Reject`. The owner and creator bypass the queue and apply directly; Discord `Administrator` / `Manage Server` does not. Pending requests and the decision history live under `Server setup` → `Approvals` for the owner and creator.',
          },
        ],
      },
      {
        heading: 'Bot staff vs Discord admin',
        blocks: [
          {
            kind: 'text',
            text: 'Discord permissions and bot permissions are separate on purpose. A Discord `Administrator` can delete channels, rename the server and move members around — far more than running the bot needs. So do not hand out Discord `Administrator` just so someone can run wars: appoint that person as server staff in `Server setup` instead. They stay a normal Discord member and get only the features the owner or creator ticks — war controls, aliases, maze, teams or server setup, as needed.',
          },
          {
            kind: 'text',
            text: 'The three tiers are starting points, not ranks: Admin has every feature, Helper has War, Race, Maze and Aliases, Staff has War and Race, and the owner or creator can change any tick afterwards. A new appointment reaches the dashboard on the next request; the bot follows the same owner mirror and staff table, so allow about a minute before the appointee can run the matching bot commands.',
          },
          {
            kind: 'text',
            text: 'Captains are the team-scoped layer: five slots per team labelled Lead / Co-lead / Helper (1 / 3 / 1 — fill only what you use). A captain can start and stop the war board, set attack counts, edit the missing and excused lists and open their team\'s race board, from the bot and the dashboard. A captain cannot open `Server setup`, manage aliases or maze, change billing, or act in another team\'s channel. The owner, creator, or staff with the Teams or Server setup feature assign captains on the team editor.',
          },
        ],
      },
      {
        heading: 'Read-only and view-only',
        blocks: [
          {
            kind: 'text',
            text: '`Read-only` means your alias is on the server and staff manage it. The Free plan still lets staff save war tracking, reminders, setup and aliases; only a blacklisted server locks saving. Any member can open `Billing` from the banner to add the paid automations.',
          },
        ],
      },
      {
        heading: 'Switch servers and manage your session',
        blocks: [
          {
            kind: 'text',
            text: 'The `Player Hub` link in the sidebar footer opens your individual console; the player console footer and profile menu open the server you last worked in, not the picker. The server card under your profile opens the server picker. The theme toggle is in the sidebar footer, and the Light / Dark / Match device switch is under `Settings`.',
          },
        ],
      },
      {
        heading: 'If sign-in fails',
        blocks: [
          {
            kind: 'list',
            items: [
              '`Reconnect Discord`: the session expired. Use the button to sign in again.',
              '`Bot not added`: the bot is not in that server. Use `Invite the bot` and pick the server.',
              '`Access denied`: your Discord account is not the owner or appointed staff there.',
            ],
          },
          {
            kind: 'text',
            text: 'If none of these match, contact support with the server ID and the exact screen. Include the approximate time with your timezone.',
          },
        ],
      },
    ],
    related: ['bot-permissions', 'server-setup', 'billing-and-trial', 'contact-support', 'owner-approvals'],
    links: [
      { label: 'Server dashboard', href: '/dashboard' },
      { label: 'Player page', href: '/player' },
    ],
    updated: '2026-12-04',
  },
  {
    slug: 'contact-support',
    title: 'Contact support',
    category: 'support',
    summary:
      'How to reach a person, what to include, and what support can do. Good detail in the first message saves a round trip.',
    keywords: ['support', 'contact', 'email', 'discord', 'bug', 'refund'],
    sections: [
      {
        heading: 'When to contact',
        blocks: [
          {
            kind: 'text',
            text: 'Contact support for a billing problem, a pass that should be active, a bug you can reproduce, or data that looks wrong. For a missing ping or a command that will not run, work through the permissions and channel checks first; most cases are solved there.',
          },
        ],
      },
      {
        heading: 'How to reach a person',
        blocks: [
          {
            kind: 'text',
            text: 'Email `warbot.support@gmail.com` or message `lohit2884` on Discord. Email is better for billing and anything with screenshots or receipts.',
          },
        ],
      },
      {
        heading: 'What to include',
        blocks: [
          {
            kind: 'list',
            items: [
              'Server name and server ID, or the Discord account for a Player Pass issue.',
              'What you expected to happen.',
              'What happened instead, including the exact reply or error text.',
              'A screenshot of the channel permissions or the dashboard page if relevant.',
              'The approximate time of the problem, with your timezone.',
            ],
          },
        ],
      },
      {
        heading: 'Before you write',
        blocks: [
          {
            kind: 'list',
            items: [
              'Check `Billing` for the plan or trial state.',
              'Check the linked channel in `Server setup`.',
              'Check the bot can view and send in that channel.',
              'Search this help library for the symptom.',
            ],
          },
          {
            kind: 'text',
            text: 'These four checks cover the most common causes and save a round trip.',
          },
        ],
      },
      {
        heading: 'What support can do',
        blocks: [
          {
            kind: 'text',
            text: 'Support can fix dashboard and bot problems, review a payment and activate a paid plan manually, and grant or revoke a Player Pass for support or a competition. Support cannot see in-game attacks; the bot only records what players report, so an attack problem is a report problem, not a missing database row.',
          },
        ],
      },
    ],
    related: ['pings-not-arriving', 'billing-and-trial', 'account-and-login', 'player-pass'],
    links: [
      { label: 'Legal', href: '/legal' },
      { label: 'Server dashboard', href: '/dashboard' },
    ],
    updated: '2026-12-04',
  },
]
