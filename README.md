<div align="center">

# ⚔️ Legends Assistant

**Run your Monster Legends team wars, races and mazes without spreadsheets.**

A Discord bot + web dashboard for Monster Legends alliances and solo players.

[![Add to Discord](https://img.shields.io/badge/Add_to_Discord-Legends_Assistant-5865F2?style=for-the-badge&logo=discord&logoColor=white)](https://discord.com/oauth2/authorize?client_id=1567228271915962499&permissions=224320&integration_type=0&scope=bot)
[![Website](https://img.shields.io/badge/drlohithealth.com-open_site-111111?style=for-the-badge&logo=googlechrome&logoColor=white)](https://drlohithealth.com)
[![License](https://img.shields.io/badge/license-AGPL--3.0-blue?style=for-the-badge)](LICENSE)

`14-day free trial` · `No card required` · `No game login` · `No in-game attack detection`

</div>

![Legends Assistant — landing page with the live war board](docs/screenshots/landing-war-board.png)

## What is this?

Legends Assistant is a companion bot for **Monster Legends** players and alliances. Players report
their attacks right in Discord and the bot keeps the war board, timers, race nodes, maze discounts and
warnings in sync — so alliance staff stop juggling spreadsheets, and solo players never miss a maze
discount again.

It is two products in one bot:

| | **Team War** (for an alliance server) | **Player Pass** (for one player) |
| --- | --- | --- |
| Who it's for | Server owners and their staff | Any individual player |
| What you get | War board with live timers, missing-attack lists, attack reminders, attendance and warnings, race-node tracking, maze discount pings, team rosters and captains, a staff dashboard | Maze discount DMs and Progressive Islands collect-time DMs, in your own timezone |
| Price | From $3.99 / ₹299 a month per server (free plan after the 14-day trial) | $1.99 / ₹99 a month (after 14-day trial) |

## Get started in 3 steps

1. **Add the bot to your Discord** — [one-click invite](https://discord.com/oauth2/authorize?client_id=1567228271915962499&permissions=224320&integration_type=0&scope=bot).
   No admin role, no game login, and the bot never reads your game account.
2. **Start war reminders in Discord.** In your war channel run `!war defence ends 2d` (or
   `!war attack ends 24h`), then `!alias sync @Role` (or `!alias sync all`) so reminders can ping
   players. Free, no dashboard needed. The optional dashboard adds server setup, live board
   refreshes, warnings, race or maze tracking and more teams; paid plans start with a 14-day trial.
3. **Run everything from Discord.** Players type `attacks done 4` (or tap the ✅ **I attacked**
   button); the bot keeps the board, reminders and missing list up to date. `!setup` in Discord
   shows a live checklist of anything still left to configure.

Solo players: DM the bot `!pass` any time to see your pass, or start the individual trial on the
[player page](https://drlohithealth.com/player) and pick your island target there.

## What the bot does

### ⚔️ Team war tracking
- **War clock and live board** for the standard 48h war and the 72h Legendary League war
  (defence then attack; attack is always the last 24h).
- **Self-reporting that stays honest:** players report attacks in their team channel — `attacks done 4`
  or the one-tap button (the count is private to them). Nothing is assumed; a bare `attacks done`
  asks for the number.
- **Missing list in the last 12h:** the board stays quiet through defence and the first half of
  attack, then lists exactly who still owes attacks and pings only them.
- **Attack reminders** at 12h / 6h / 3h / 30m, plus the phase-start ping — every one carries the
  **✅ I attacked** button.
- **Absences from a channel:** players post `leave from 18th to 21st` in the absence channel and the
  bot excuses them from the missing list until they're back.
- **Warnings that persist:** at war end, everyone still missing lands on a Pending warning list;
  staff issue the warning ping with one click — even after the war has ended.
- **Staff corrections with approval:** staff can fix a count or reset attacks; sensitive actions are
  approved by the server owner first, with a full audit trail.

### 🏁 Race tracking
- **Race-node board** for the node race: who has taken which node, DYP targets, and automatic
  nudges when a node is waiting.

### 🗺️ Maze and islands
- **Maze discount pings** at the measured windows (50% → 20% → 10% → 20%), synced to the in-game
  countdown, in each player's own timezone.
- **Progressive Islands planner** for Player Pass holders: pick a target node and the bot works out
  the cheapest collect path and DMs you 2 minutes after each collect moment, with the gem estimate.

### 👥 Teams and people
- **Many teams per server** (main + feeder/recruiting), each with its own war channel.
- **Aliases instead of pings** — names shown on lists without accidentally mentioning people.
- **Captains** — 1 Lead, 3 Co-leads and 1 Helper per team, scoped to their own team.

### 📊 Dashboard
- **Live war board, attendance, warnings, absences, race and maze** all in one place, light or dark.
- **Owner and staff permissions** — the server owner and appointed staff only; everyone else is
  read-only.
- Open to **all members** for viewing so the team can chase itself.

## Pricing

| Plan | Who it's for | Monthly | Yearly |
| --- | --- | --- | --- |
| **Free** | Any server — war tracking, reminders, aliases, 1 team in Discord | $0 | $0 |
| **Player Pass** | Solo players (maze + island DMs) | $1.99 / ₹99 | $14.99 / ₹699 |
| **Team** | 1 team on a server, all server features | $3.99 / ₹299 | $34 / ₹2,499 |
| **Alliance** | Unlimited teams on a server | $5.99 / ₹449 | $49 / ₹3,499 |

Server paid plans and the Player Pass start with a **14-day free trial, no card required**. War tracking, reminders, aliases and one team stay free on a server forever; the dashboard is paid. Compare every feature and pay at [`/pricing`](https://drlohithealth.com/pricing).
Questions or billing help: [warbot.support@gmail.com](mailto:warbot.support@gmail.com).

## Permissions — what the bot asks for and why

The invite asks only for what the bot uses: View Channels, Send Messages, Manage Messages, Embed
Links, Read Message History, Mention Everyone and Add Reactions. It needs the **Message Content**
and **Server Members** privileged intents (enabled for the app, asked at invite). It does **not**
need Manage Roles and never changes anyone's roles or permissions.

## Screenshots

| | |
| --- | --- |
| ![Landing page](docs/screenshots/landing-hero.png) | ![Social card](docs/screenshots/og.png) |
| The public landing page | Legends Assistant |

## Links, privacy and legal

- **Privacy and terms:** [drlohithealth.com/legal](https://drlohithealth.com/legal)
- **Help guides:** [drlohithealth.com/help](https://drlohithealth.com/help)
- **Monster Legends** is a trademark of its owner. Legends Assistant is an unofficial community
  companion tool and is not affiliated with or endorsed by the game's publisher.

## For developers

This repository contains the whole product: the Discord bot (`bot/`), the Next.js dashboard
(`dashboard/`), shared SQL schema and migrations (`shared/`) and tests (`tests/` and
`dashboard/tests`).

- **Full feature and behaviour reference:** [docs/REFERENCE.md](docs/REFERENCE.md) — environment
  variables, Discord intents, database migrations, the security model, and how to deploy.
- **Tests:** `python3 -m pytest tests -q` for the bot (offline, no keys needed) and
  `cd dashboard && npm test && npx tsc --noEmit` for the dashboard.
- **Self-hosting:** the deploy, env-var and migration notes are in
  [docs/REFERENCE.md](docs/REFERENCE.md#-deploying-this-version). Self-hosting is possible but is
  not the supported path — the hosted bot at [drlohithealth.com](https://drlohithealth.com) is
  where billing, updates and support live.

## License

Licensed under the **GNU Affero General Public License v3.0** — see [LICENSE](LICENSE). In short:
you're free to use, study, modify and share the code, but if you run a modified version as a
service, you must make your changes available under the same license.

---

Made by [lohit-byte](https://github.com/lohit-byte).
