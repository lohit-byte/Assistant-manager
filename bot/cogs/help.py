import discord
from discord.ext import commands

import entitlement
from database import is_staff_member


def _embed(title, color, desc=None):
    return discord.Embed(title=title, description=desc, color=color)


def build_dm_overview():
    """Help for a direct message: the individual product only, no staff sections."""
    e = _embed(
        "📖 Bot Help",
        discord.Color.blurple(),
        "You're talking to me in a DM — these work here:",
    )
    e.add_field(
        name="🎫 Player Pass",
        value="`!pass` — your pass, trial days left and the dashboard link",
        inline=False,
    )
    e.add_field(
        name="🏝️ Progressive Islands",
        value="`!island status` — your target node, next pings and the gem estimate",
        inline=False,
    )
    e.add_field(
        name="🗺️ Maze",
        value="`!maze status` · `!maze alerts on|off` — your own discount DMs",
        inline=False,
    )
    e.add_field(
        name="🖥️ Server commands",
        value=(
            "War, teams, aliases and setup work in a server where the bot is installed. "
            "In a DM they answer with a pointer to the dashboard."
        ),
        inline=False,
    )
    e.set_footer(text=entitlement.link_message())
    return e


def build_dm_topic(topic):
    """A DM-safe topic page; returns None for an unknown topic."""
    if topic in ("island", "islands", "pi", "progressive"):
        e = _embed("🏝️ Islands in DM", discord.Color.teal())
        e.add_field(
            name="Commands",
            value="`!island status` — pass state and your next island pings",
            inline=False,
        )
        e.add_field(
            name="Where the schedule comes from",
            value=(
                "Pick your target node on the island page; the dashboard computes the "
                "cheapest-gem plan and the bot DMs you at each step."
            ),
            inline=False,
        )
        e.set_footer(text=entitlement.player_url("/player/islands"))
        return e
    if topic == "maze":
        e = _embed("🗺️ Maze in DM", discord.Color.purple())
        e.add_field(
            name="Commands",
            value=(
                "`!maze status` — the live maze and your own alert setting\n"
                "`!maze alerts on|off` — your discount DMs"
            ),
            inline=False,
        )
        return e
    if topic in ("pass", "trial", "player"):
        e = _embed("🎫 Player Pass", discord.Color.blurple(), entitlement.link_message())
        return e
    return None

def build_overview(is_staff):
    topics = "`war`, `maze`, `team`, `alias`"
    if is_staff:
        topics += ", `ids`, `roles`, `warning`, `pings`"
    e = _embed("📖 Bot Help", discord.Color.blurple(),
               f"Use `!help <topic>` for details: {topics}")
    e.add_field(name="🛡️ War", value="`!war status` · `!war missing list`\nType `attacks done 4` (or a bare `attacks done` and answer the private count question) to log your attacks", inline=False)
    e.add_field(name="🗺️ Maze", value="`!maze status` · `!maze alerts dm|here|off` · `!maze start 7d 6d12h`", inline=False)
    e.add_field(
        name="👑 Captains",
        value=("A team captain can run their team's war commands in the team's war "
               "channel (war tracking, lists, `!war attacks`, "
               "that team's `!war set attacks` / `!war set exempt`). "
               "Server settings, warnings, aliases and other teams stay staff-only."),
        inline=False,
    )
    team_help = "`!team list` — teams, channels, roster sizes and each team's war rules"
    if is_staff:
        team_help += ("\n`!team players <team>` · `!team add @user <team>` · "
                      "`!team remove @user`")
    e.add_field(name="👥 Teams", value=team_help, inline=False)
    if is_staff:
        e.add_field(
            name="🏷️ Aliases",
            value="`!alias sync` · `!alias add @user <name>` · `!alias list` · `!alias prune`",
            inline=False,
        )
        e.add_field(
            name="⚠️ Warnings",
            value=("`!warning add @user <reason>` · `!warning list` · `!warning remove <id>`\n"
                   "*Separate from aliases; shown on the dashboard.*"),
            inline=False,
        )
        e.add_field(
            name="🪪 Setup helpers",
            value=("`!ids` — server, channel, member and user IDs\n"
                   "`!roles` — every role with its ID and member count · `!roles @role` — who has it"),
            inline=False,
        )
    e.set_footer(text="Staff-only commands are shown to staff only.")
    return e

def build_topic(topic, is_staff):
    if topic == "war":
        e = _embed("🛡️ War Commands", discord.Color.blue())
        e.add_field(name="Everyone", value=(
            "`!war status` — war state in numbers only (no lists, no pings)\n"
            "`!war missing list` — opens in the last 12h of the war\n"
            "`attacks done` — send that as the **whole** message and the bot asks how "
            "many attacks you did (nothing is recorded until you answer; it never "
            "assumes all of them). The answer is entered in a modal only you can see. "
            "`attacks done 4` logs exactly 4 straight away, and a lower count keeps "
            "you on the missing list. "
            "Reporting counts from the start of the attack phase, in your own sub-team's "
            "war channel (the bot checks your team role). "
            "The **✅ I attacked** button on the attack-phase start ping and the "
            "12h/6h/3h/30m reminders replies with a private question only you can see. "
            "Tapping a button on an **old** reminder tells "
            "you to use the latest message instead. "
            "There is no reaction path: a raw reaction cannot be answered privately. "
            "A longer message that mentions the phrase is not counted: the bot tags you and "
            "asks for the plain form."), inline=False)
        e.add_field(name="Reminders", value=(
            "Channel reminders fire automatically: defence ends 30m, attack starts, 12h, 6h, 3h, 30m, war end. "
            "Attack reminders mention only players still short of the requirement; when "
            "everyone is done they carry no button."), inline=False)
        e.add_field(
            name="Captains",
            value=("A team captain can run the team war commands in their team's war channel: "
                   "start/cancel a war, the live board, the missing/excused lists, "
                   "`!war attacks`, `!war check`, `!war set role`, and this team's "
                   "`!war set attacks` / `!war set exempt`."),
            inline=False,
        )
        if is_staff:
            e.add_field(name="Staff", value=(
                "`!war defence ends <time>`\n`!war attack ends <time>`\n"
                "`!war cancel` — clears the whole war (counts, lists, queued pings, "
                "board) and sends no warnings\n"
                "`!war board` — start/refresh the live board · `!war board stop`\n"
                "`!war missing add|remove <name>` — pass several @mentions or comma-separated names at once\n"
                "`!war absent add|remove <name>`\n"
                "`!war attacks <name> <count>` (or `name | count`) — exact correction; "
                "the dashboard War → Attendance page can also reset a false report\n"
                "`!war set attacks <1-6>` · `!war set exempt on|off` (team value in a team channel)\n"
                "`!war check` · `!war report`\n`!warning add @user <reason>` · `!warning list`"), inline=False)
        return e
    if topic == "maze":
        e = _embed("🗺️ Maze Commands", discord.Color.purple())
        e.add_field(name="Everyone", value=(
            "`!maze status` — event, ping mode and next discounts\n"
            "`!maze alerts` — show your alert preference\n"
            "`!maze alerts here|dm|off` — channel @here (default), DM, or off"), inline=False)
        if is_staff:
            e.add_field(name="Staff", value=(
                "`!maze start 7d 6d21h47m` — paste the in-game countdown; corrects the shared "
                "schedule for every server\n"
                "`!maze start 7d 05/11` — set the start date instead\n"
                "`!maze stop` — turn this server's alerts off\n"
                "`!maze set ping here|everyone|role @role|none`\n"
                "`!maze ping 20%` — manual discount ping"), inline=False)
        return e
    if topic in ("alias", "aliases"):
        e = _embed("👤 Aliases", discord.Color.orange(), "Aliases link in-game names to Discord users so they aren't pinged by name.")
        if is_staff:
            e.add_field(
                name="Commands",
                value=("`!alias sync` — adds an alias for every server member who lacks one\n"
                       "`!alias add @user <alias>`\n`!alias remove <alias>`\n"
                       "`!alias rename <old> <new>` — keeps the current war counts/lists\n"
                       "`!alias list` — flags aliases whose member left the server\n"
                       "`!alias prune` — removes those aliases and clears them from active war lists"),
                inline=False,
            )
        else:
            e.description += "\nStaff manage aliases."
        return e
    if topic in ("warning", "warnings"):
        e = _embed("⚠️ Warnings", discord.Color.red(), "Warnings are tracked per server and shown on the dashboard.")
        if is_staff:
            e.add_field(name="Commands", value=("`!warning add @user <reason>` — records it and DMs the player\n"
                                                "`!warning list` — recent server warnings\n`!warning list @user`\n"
                                                "`!warning remove <id>`"), inline=False)
        return e
    if topic in ("ids", "id"):
        e = _embed("🪪 ID Lookup", discord.Color.teal(), "Staff only.")
        if is_staff:
            e.add_field(name="Commands", value="`!ids` — this server, channel and your ID\n`!ids roles` — all role IDs\n`!ids members [search]` — member IDs\n`!ids @user` — one user's ID and roles", inline=False)
            e.add_field(name="Roles", value="`!roles` — role IDs with member counts\n`!roles @role` — the members holding that role", inline=False)
        return e
    if topic in ("team", "teams", "roster"):
        e = _embed("👥 Teams", discord.Color.teal(),
                   "Teams group players for war; each team has its own roster and war rules.")
        e.add_field(name="Everyone",
                    value="`!team list` — teams, channels, roster size and that team's war rules",
                    inline=False)
        if is_staff:
            e.add_field(name="Staff", value=(
                "`!team players <team>` — the roster, flagging members who left\n"
                "`!team add @user <team>` — add or move a player (they need an alias first)\n"
                "`!team remove @user` — remove them from their team and clean its active war lists\n"
                "`!war set attacks <number>` / `!war set exempt on|off` — per-team war rules in the team channel"),
                inline=False)
        return e
    if topic in ("roles", "role"):
        e = _embed("🎭 Roles & IDs", discord.Color.teal(), "Staff only.")
        if is_staff:
            e.add_field(name="Commands", value=(
                "`!roles` — every role with its ID and member count\n"
                "`!roles <name>` or `!roles @role` — the members holding that role\n"
                "`!ids` — this server, channel and your ID\n"
                "`!ids roles` — role IDs only\n"
                "`!ids members [search]` — member IDs\n"
                "`!ids @user` — one user's ID and roles"), inline=False)
        return e
    if topic in ("ping", "pings"):
        e = _embed("🔔 Pings", discord.Color.gold())
        e.add_field(name="Automatic", value="Maze discount pings go to the configured Maze channel at each discount time (set in the dashboard or with `!maze start`).", inline=False)
        e.add_field(name="Manual", value="`!maze ping 20%` sends a discount alert using the configured ping mention (staff).", inline=False)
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
            return await ctx.send("❌ Unknown topic. Try `!help`, `!help war`, `!help maze`, `!help team`, `!help ids`, `!help roles`.")
        await ctx.send(embed=e)

async def setup(bot):
    await bot.add_cog(Help(bot))
