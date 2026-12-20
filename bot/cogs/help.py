"""Help pages for every command and sub-command.

One page per command group: players first, staff last, one line per command.
`!war help` and `!maze help` reuse these pages so there is a single source.
"""

import discord
from discord.ext import commands

import entitlement
from database import is_staff_member


def _embed(title, color, desc=None):
    return discord.Embed(title=title, description=desc, color=color)


def build_dm_overview():
    """Help for a direct message: the individual product only, no staff sections."""
    e = _embed(
        "🎫 Player Help",
        discord.Color.blurple(),
        "These work in a **DM** with me:",
    )
    e.add_field(
        name="🎫 Player Pass",
        value="`!pass` — pass state, days left and your dashboard",
        inline=False,
    )
    e.add_field(
        name="🏝️ Islands",
        value="`!island status` — target node and your next pings",
        inline=False,
    )
    e.add_field(
        name="🗺️ Maze",
        value="`!maze status` · `!maze alerts on|off` — your discount DMs",
        inline=False,
    )
    e.add_field(
        name="🖥️ Server commands",
        value="War, teams, race and setup work in a server where I'm installed.",
        inline=False,
    )
    e.set_footer(text=entitlement.link_message())
    return e


def build_dm_topic(topic):
    """A DM-safe topic page; returns None for an unknown topic."""
    if topic in ("island", "islands", "pi", "progressive"):
        e = _embed(
            "🏝️ Islands",
            discord.Color.teal(),
            "`!island status` — your target node and the next pings.",
        )
        e.add_field(
            name="Plan",
            value="Pick the target node on the island page; I'll DM each step.",
            inline=False,
        )
        e.set_footer(text=entitlement.player_url("/player/islands"))
        return e
    if topic == "maze":
        e = _embed(
            "🗺️ Maze in DM",
            discord.Color.purple(),
            "`!maze status` — the live event and your next discounts.",
        )
        e.add_field(
            name="Your controls",
            value=(
                "`!maze status` — event, next discounts and your alert setting\n"
                "`!maze alerts on|off` — your own discount DMs"
            ),
            inline=False,
        )
        return e
    if topic in ("pass", "trial", "player"):
        e = _embed("🎫 Player Pass", discord.Color.blurple(), entitlement.link_message())
        return e
    return None


TOPICS = (
    "war", "maze", "race", "team", "alias", "warning",
    "setup", "ids", "pass", "island", "absence", "pings",
)


def build_overview(is_staff):
    e = _embed(
        "📖 Legends Assistant",
        discord.Color.blurple(),
        "One page per command group. Open one with `!help <topic>`.\n"
        "Staff = the server owner plus anyone the owner or creator appoints on the dashboard "
        "(Server setup → Staff, tier + features). Captains act on their own team only.",
    )
    e.add_field(
        name="🛡️ War",
        value="`!war status` · `!war missing list` · `!war report`\nSay `attacks done` in your team channel.",
        inline=False,
    )
    e.add_field(
        name="🗺️ Maze",
        value="`!maze status` · `!maze alerts here|dm|off`",
        inline=False,
    )
    e.add_field(
        name="🏁 Race",
        value="`!race` · `!dyp done` · `!ofa done` · `!je progress <n>`",
        inline=False,
    )
    e.add_field(
        name="👥 Teams",
        value="`!team list` · `!team players <team>`",
        inline=False,
    )
    e.add_field(
        name="🎫 Player Pass",
        value="`!pass` · `!island status` — also work in DM",
        inline=False,
    )
    if is_staff:
        e.add_field(
            name="🏷️ Aliases",
            value="`!alias list` · `!alias sync` · `!alias prune`",
            inline=False,
        )
        e.add_field(
            name="⚠️ Warnings",
            value="`!warning add @user <reason>` · `!warning list`",
            inline=False,
        )
        e.add_field(
            name="🪪 Setup",
            value="`!setup` · `!ids` · `!roles` · `!absence timezone`",
            inline=False,
        )
        e.add_field(
            name="⏳ Approvals",
            value=(
                "Sensitive changes (delete team, bulk aliases, reset attacks, "
                "plan or channel changes) wait for the server owner's "
                "Accept/Reject in a DM (48 h)."
            ),
            inline=False,
        )
    topics = ["war", "maze", "race", "team", "pass", "island", "pings"]
    if is_staff:
        topics += ["alias", "warning", "setup", "ids", "absence"]
    e.set_footer(text="Topics: " + " · ".join(topics))
    return e


def build_topic(topic, is_staff):
    if topic == "war":
        e = _embed(
            "🛡️ War",
            discord.Color.blue(),
            "Report in your own team's war channel.\n"
            "A war runs 48 hours: 24 hours of defence, then 24 hours of attack.\n"
            "Legendary League adds a 48-hour defence day (72 hours total).",
        )
        e.add_field(
            name="Report attacks",
            value=(
                "`attacks done` — I ask how many (only you see it)\n"
                "`attacks done 4` — log 4 at once\n"
                "`✅ I attacked` — button on reminders"
            ),
            inline=False,
        )
        e.add_field(
            name="Status",
            value=(
                "`!war status` — numbers only\n"
                "`!war missing list` — opens in the last 12h\n"
                "`!war report` — final report"
            ),
            inline=False,
        )
        e.add_field(
            name="Captains",
            value=(
                "`!war board` · `!war board stop` — live board\n"
                "`!war attacks <name> <count>` — correct a count\n"
                "`!war check` — who is still short\n"
                "War-end notice pings the team's Lead and Co-leads "
                "(then War-feature staff, then the team role/@here)."
            ),
            inline=False,
        )
        if is_staff:
            e.add_field(
                name="Staff",
                value=(
                    "`!war defence ends <time>` · `!war attack ends <time>` (time left in the phase; defence max 48h, attack max 24h; `2d`, `1d1h`, `20h`)\n"
                    "`!war missing add|remove <name>`\n"
                    "`!war absent list|add|remove`\n"
                    "`!war set attacks <1-6>` · `!war set exempt on|off`\n"
                    "`!war set role @Role`\n"
                    "`!war warning add|list|remove`\n"
                    "`!war cancel` — wipe the war"
                ),
                inline=False,
            )
        return e

    if topic == "maze":
        e = _embed(
            "🗺️ Maze",
            discord.Color.purple(),
            "Event, discounts and your own alert setting.",
        )
        e.add_field(
            name="Everyone",
            value=(
                "`!maze status` — event and next discounts\n"
                "`!maze alerts` — your setting\n"
                "`!maze alerts here|dm|off` — change it\n"
                "`!maze windows` — discount schedule"
            ),
            inline=False,
        )
        if is_staff:
            e.add_field(
                name="Staff",
                value=(
                    "`!maze stop` — alerts off for this server\n"
                    "`!maze ping 20%` — manual discount ping\n"
                    "`!maze set ping here|everyone|role @role|none`"
                ),
                inline=False,
            )
            e.add_field(
                name="Platform operator only",
                value=(
                    "`!maze start 7d 6d12h` — paste the in-game countdown\n"
                    "`!maze start 7d 05/11` — set the start date\n"
                    "`!maze windows set 0-5:50 5-13:20` · `!maze windows reset`\n"
                    "`!maze cal list|add|rm` — shared calendar"
                ),
                inline=False,
            )
        return e

    if topic == "race":
        e = _embed(
            "🏁 Race",
            discord.Color.green(),
            "Node tracking and team pings for this channel.",
        )
        e.add_field(
            name="Status",
            value=(
                "`!race` — node, targets and progress\n"
                "`!race ping` — ping players still pending"
            ),
            inline=False,
        )
        e.add_field(
            name="Mark done",
            value=(
                "`!dyp done` — count yourself\n"
                "`!ofa done` — holder or staff\n"
                "`!je done` · `!je progress <n>`"
            ),
            inline=False,
        )
        e.add_field(
            name="Mute",
            value="`!ignore 30m|90m|2h|1d` · `!unignore`",
            inline=False,
        )
        if is_staff:
            e.add_field(
                name="Staff",
                value=(
                    "`!race newnode` — advance to the next node\n"
                    "`!race set dyp <n>` · `!race set progress <n>`\n"
                    "`!race set task <text>` · `!race set node <lap.node>`\n"
                    "`!race clear` — stop pings, keep the node"
                ),
                inline=False,
            )
        return e

    if topic in ("team", "teams", "roster"):
        e = _embed(
            "👥 Teams",
            discord.Color.teal(),
            "Teams group players for war; each team has its own roster and rules.\n"
            "5 captain slots per team: 1 Lead, 3 Co-leads, 1 Helper "
            "(all optional); the war-end notice pings that team's Lead and Co-leads.",
        )
        e.add_field(
            name="Everyone",
            value="`!team list` — teams, channels, roster size and war rules",
            inline=False,
        )
        if is_staff:
            e.add_field(
                name="Staff",
                value=(
                    "`!team players <team>` — roster, flags members who left\n"
                    "`!team add @user <team>` — add or move a player\n"
                    "`!team remove @user` — remove from the team\n"
                    "`!war set attacks <1-6>` · `!war set exempt on|off` — team rules"
                ),
                inline=False,
            )
        return e

    if topic in ("alias", "aliases"):
        e = _embed(
            "🏷️ Aliases",
            discord.Color.orange(),
            "Aliases link in-game names to Discord users.",
        )
        if is_staff:
            e.add_field(
                name="Commands",
                value=(
                    "`!alias add @user <alias>` · `!alias remove <alias>`\n"
                    "`!alias rename <old> <new>` — keeps war counts; staff-managed\n"
                    "`!alias auto @user|<alias>|all` — hand aliases back to automatic renaming\n"
                    "`!alias list` — flags leavers and staff-managed aliases\n"
                    "`!alias sync` — import team players; refuses if no team role/roster is set\n"
                    "`!alias sync @TeamRole` — import every member with that role; "
                    "add several roles or users to import more than one team at once "
                    "(e.g. `!alias sync @FBW @LC`). A manual sync first lists the new "
                    "aliases and saves nothing until you press ✅ Confirm\n"
                    "`!alias sync all` — deliberately import every member\n"
                    "`!alias prune` — remove departed and non-player aliases\n"
                    "`!alias prune @role @user` — remove exactly those aliases"
                ),
                inline=False,
            )
            e.add_field(
                name="Automatic",
                value=(
                    "Aliases follow team setup. A player who joins or gets a team "
                    "role is imported from their nickname; a member who leaves or "
                    "loses their team role is removed from aliases and war lists, "
                    "and the team's war channel gets a one-line notice. A renamed "
                    "Discord nickname/username renames an automatic alias and moves "
                    "its war counts and lists too. Changes made with !alias add, "
                    "!alias rename or the dashboard are staff-managed and left alone "
                    "(not renamed or removed) until you run !alias auto. Team setup saved on the dashboard "
                    "applies within two minutes."
                ),
                inline=False,
            )
            e.add_field(
                name="Approvals",
                value=(
                    "`!alias prune` waits for the server owner's approval unless "
                    "you are the owner or creator."
                ),
                inline=False,
            )
            e.add_field(
                name="How sync names players",
                value=(
                    "The alias is the member's server nickname, or their Discord "
                    "username if that name is taken. Members who already have an alias "
                    "are left alone, and members whose names are all taken are listed "
                    "so you can use `!alias add @user <name>`. Fix wrong in-game names "
                    "with `!alias rename`."
                ),
                inline=False,
            )
        else:
            e.description += (
                "\nStaff with the Aliases feature manage aliases; bulk removal "
                "waits for the owner's approval. The owner or creator appoints staff on the "
                "dashboard: Server setup → Staff."
            )
        return e

    if topic in ("warning", "warnings"):
        e = _embed(
            "⚠️ Warnings",
            discord.Color.red(),
            "Tracked per server and shown on the dashboard.",
        )
        if is_staff:
            e.add_field(
                name="Commands",
                value=(
                    "`!warning add @user <reason>` — record and DM the player\n"
                    "`!warning list` · `!warning list @user`\n"
                    "`!warning remove <id>`"
                ),
                inline=False,
            )
        return e

    if topic in ("ids", "id", "roles", "role"):
        e = _embed(
            "🪪 IDs & Roles",
            discord.Color.teal(),
            "Staff only: the server owner and staff appointed by the owner or creator on the dashboard.",
        )
        if is_staff:
            e.add_field(
                name="IDs",
                value=(
                    "`!ids` — this server, channel and you\n"
                    "`!ids roles` — role IDs\n"
                    "`!ids members [search]` — member IDs\n"
                    "`!ids @user` — one user's ID and roles"
                ),
                inline=False,
            )
            e.add_field(
                name="Roles",
                value="`!roles` — role IDs and member counts\n`!roles @role` — members with it",
                inline=False,
            )
        return e

    if topic in ("pass", "trial", "player"):
        e = _embed(
            "🎫 Player Pass",
            discord.Color.blurple(),
            "`!pass` — state, days left and the dashboard link.\n"
            "`!island status` — target node and next pings.\n"
            "Both work in DM.",
        )
        e.set_footer(text=entitlement.link_message())
        return e

    if topic in ("island", "islands", "pi", "progressive"):
        e = _embed(
            "🏝️ Islands",
            discord.Color.teal(),
            "`!island status` — target node, next pings and gem estimate.",
        )
        e.add_field(
            name="Plan",
            value="Pick the target node on the island page; I'll DM each step.",
            inline=False,
        )
        e.set_footer(text=entitlement.player_url("/player/islands"))
        return e

    if topic == "absence":
        e = _embed(
            "🌍 Absence",
            discord.Color.gold(),
            "Post in the server's absence channel. Dates are read in this "
            "server's time zone (UTC unless staff set one).",
        )
        e.add_field(
            name="Posting an absence",
            value=(
                "• One absence per line, e.g. `Requesting a leave from 18th to 21st` "
                "— the bot uses your own alias automatically.\n"
                "• To post for someone else or cover several players, name the "
                "alias(es) before the dates: `sam 18th to 21st`, "
                "`sam, bob 19 Nov - 21 Nov`, or a bare `@mention`.\n"
                "• The reply confirms the alias and the number of days. A future "
                "period is saved and says when it starts; a period that already "
                "ended is not saved.\n"
                "• A running absence excuses you from the missing list and attack "
                "reminders. Between wars it is saved and carried into your team's "
                "next war.\n"
                "• Editing the post replaces the period and replies; deleting it "
                "revokes it.\n"
                "• On startup the bot backfills posts from the last 30 days "
                "(bots/webhooks and ended posts skipped), so you don't need to "
                "repost."
            ),
            inline=False,
        )
        if is_staff:
            e.add_field(
                name="Commands",
                value=(
                    "`!absence timezone` — show the zone\n"
                    "`!absence timezone Asia/Kolkata` — set it\n"
                    "`!absence timezone off` — back to UTC"
                ),
                inline=False,
            )
        return e

    if topic == "setup":
        if not is_staff:
            return None
        e = _embed(
            "🪪 Setup",
            discord.Color.blurple(),
            "Open `!setup` for a live checklist and the next missing step. "
            "Setup is saved on the dashboard's Server setup page.",
        )
        e.add_field(
            name="Order",
            value=(
                "1. Dashboard → Server setup: create a team and link its war channel.\n"
                "2. In Discord, run `!alias sync @Role` (or `!alias add @user <name>`).\n"
                "3. Run `!team add @user <team>` for each player.\n"
                "4. Optional: appoint staff, assign captains, link the Maze and "
                "Absence channels.\n"
                "5. When a war starts, run `!war defence ends <time>` in the "
                "team war channel."
            ),
            inline=False,
        )
        e.add_field(
            name="Helpful commands",
            value="`!setup` · `!ids` · `!roles` · `!absence timezone <IANA>`",
            inline=False,
        )
        e.add_field(
            name="What `!setup` checks",
            value=(
                "Plan, teams and war channels (including whether the bot can post "
                "there), aliases, roster, optional channels and staff. It only reads "
                "the setup; it never changes it."
            ),
            inline=False,
        )
        return e

    if topic in ("ping", "pings"):
        e = _embed("🔔 Pings", discord.Color.gold())
        e.add_field(
            name="Automatic",
            value="Maze discounts ping the maze channel at each window.",
            inline=False,
        )
        e.add_field(
            name="Manual",
            value="`!maze ping 20%` — staff ping with the configured mention.",
            inline=False,
        )
        e.add_field(
            name="Race",
            value="DYP, OFA and JE pings run in the team channel while a race is active.",
            inline=False,
        )
        return e

    return None


class Help(commands.Cog):
    def __init__(self, bot):
        self.bot = bot

    @commands.command(name="help")
    async def help_command(self, ctx, topic: str = None):
        if ctx.guild is None:
            embed = build_dm_topic((topic or "").lower())
            return await ctx.send(embed=embed or build_dm_overview())
        staff = await is_staff_member(ctx.author)
        if not topic:
            return await ctx.send(embed=build_overview(staff))
        e = build_topic(topic.lower(), staff)
        if e is None:
            return await ctx.send(
                "❌ Unknown topic. Try " + " · ".join(f"`!help {t}`" for t in TOPICS)
            )
        await ctx.send(embed=e)


async def setup(bot):
    await bot.add_cog(Help(bot))
