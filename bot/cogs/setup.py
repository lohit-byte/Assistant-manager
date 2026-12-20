"""Read-only server setup checklist (!setup) and the one-time join welcome.

Setup writes stay in the dashboard, where team creation, channel linking, staff
appointments and owner approvals already live. This cog gives the owner a live
status inside Discord, calls out prerequisites and bot-permission problems, and
links to the page that can fix them.
"""

import asyncio

import discord
from discord.ext import commands

from database import has_feature, supabase
from entitlement import player_url
from setup_logic import build_checklist, build_welcome_embed


def _channel_label(channel):
    if channel is None:
        return None
    return getattr(channel, "mention", None) or f"<#{getattr(channel, 'id', '?')}>"


def _resolve_channel(guild, channel_id, require_embed=True):
    """Return (channel, problem). problem is None when the bot can post."""
    if channel_id in (None, ""):
        return None, None
    try:
        channel_id = int(channel_id)
    except (TypeError, ValueError):
        return None, "not_found"
    channel = guild.get_channel(channel_id)
    if channel is None or not hasattr(channel, "send"):
        return None, "not_found" if channel is None else "not_text"

    me = getattr(guild, "me", None)
    if me is not None and hasattr(channel, "permissions_for"):
        try:
            perms = channel.permissions_for(me)
        except Exception:
            perms = None
        if perms is not None:
            if not getattr(perms, "view_channel", True):
                return channel, "no_view"
            if not getattr(perms, "send_messages", True):
                return channel, "no_send"
            if require_embed and not getattr(perms, "embed_links", True):
                return channel, "no_embed"
    return channel, None


def _resolve_role(guild, role_id):
    if role_id in (None, ""):
        return None, None
    try:
        role = guild.get_role(int(role_id))
    except (TypeError, ValueError):
        role = None
    if role is None:
        return None, "not_found"
    if getattr(role, "mentionable", True) is False:
        return role, "not_mentionable"
    return role, None


def _read_guild(guild_id):
    """Read the guild row without creating one; !setup must not write."""
    rows = (
        supabase.table("guilds").select("*")
        .eq("guild_id", guild_id).limit(1).execute().data or []
    )
    return rows[0] if rows else {}


def _load_rows(guild):
    """Fetch the guild row, teams, rosters, aliases and staff appointments."""
    guild_row = _read_guild(guild.id)
    teams = (
        supabase.table("teams").select(
            "id, name, war_channel_id, team_role_id")
        .eq("guild_id", guild.id).order("name").execute().data or []
    )
    team_ids = [team["id"] for team in teams if team.get("id") is not None]

    roster = set()
    if team_ids:
        rows = (
            supabase.table("team_players").select("team_id, discord_id")
            .in_("team_id", team_ids).execute().data or []
        )
        roster = {
            int(row["discord_id"]) for row in rows
            if row.get("discord_id") is not None
            and row.get("team_id") in team_ids
        }

    captain_counts = {}
    if team_ids:
        rows = (
            supabase.table("team_captains").select("team_id")
            .in_("team_id", team_ids).execute().data or []
        )
        for row in rows:
            team_id = row.get("team_id")
            if team_id in team_ids:
                captain_counts[team_id] = captain_counts.get(team_id, 0) + 1

    aliases = (
        supabase.table("aliases").select("discord_id")
        .eq("guild_id", guild.id).execute().data or []
    )
    staff = (
        supabase.table("guild_staff").select("discord_id")
        .eq("guild_id", guild.id).execute().data or []
    )

    return {
        "guild": guild_row,
        "teams": teams,
        "roster": roster,
        "captain_counts": captain_counts,
        "aliases": len(aliases),
        "staff": len(staff),
    }


def _build_snapshot(guild):
    rows = _load_rows(guild)
    teams = []
    for team in rows["teams"]:
        channel, war_problem = _resolve_channel(guild, team.get("war_channel_id"))
        role, role_problem = _resolve_role(guild, team.get("team_role_id"))
        teams.append({
            "name": team.get("name"),
            "war_channel_id": team.get("war_channel_id"),
            "war_channel": _channel_label(channel),
            "war_problem": war_problem,
            "role": getattr(role, "mention", None) if role is not None else None,
            "role_problem": role_problem,
            "captains": rows["captain_counts"].get(team.get("id"), 0),
        })

    maze, maze_problem = _resolve_channel(
        guild, rows["guild"].get("maze_channel_id"))
    # Absence replies are plain text; only the war and Maze channels need embeds.
    absence, absence_problem = _resolve_channel(
        guild, rows["guild"].get("absence_channel_id"), require_embed=False)

    return {
        "guild": rows["guild"],
        "teams": teams,
        "aliases": rows["aliases"],
        "roster": len(rows["roster"]),
        "staff": rows["staff"],
        "maze_channel": _channel_label(maze),
        "maze_problem": maze_problem,
        "absence_channel": _channel_label(absence),
        "absence_problem": absence_problem,
    }


def _clip(text, limit=1024):
    if len(text) <= limit:
        return text
    return text[:limit - 1].rstrip() + "…"


def _setup_view(setup_url):
    # A link-only view needs no interaction callback, so it can stay clickable
    # for as long as the setup message survives.
    view = discord.ui.View(timeout=None)
    view.add_item(discord.ui.Button(
        label="Open Server setup", style=discord.ButtonStyle.link, url=setup_url,
    ))
    return view


def _setup_embed(data):
    ready = data["ready"]
    embed = discord.Embed(
        title="Server setup",
        description=(
            f"**{data['steps_done']} of {data['steps_total']} core steps done**"
            f" · {data['plan']['label']}\n"
            + ("War tracking is ready to go." if ready
               else "Here's what is still missing.")
        ),
        color=discord.Color.green() if ready else discord.Color.blurple(),
    )
    embed.add_field(name="Teams", value=_clip("\n".join(data["team_lines"])),
                    inline=False)
    embed.add_field(name="Aliases & roster", value=_clip(data["alias_line"]),
                    inline=False)
    embed.add_field(name="Maze & absence",
                    value=_clip("\n".join(data["channel_lines"])), inline=False)
    embed.add_field(name="Staff", value=_clip(data["staff_line"]), inline=False)
    embed.add_field(
        name="Next steps" if not ready else "What next",
        value=_clip("\n".join(
            f"{index}. {step}" for index, step in enumerate(data["next_steps"], 1)
        )),
        inline=False,
    )
    return embed


async def _resolve_owner(bot, guild):
    owner = getattr(guild, "owner", None)
    if owner is not None:
        return owner
    owner_id = getattr(guild, "owner_id", None)
    if owner_id is None:
        return None
    owner = guild.get_member(owner_id)
    if owner is not None:
        return owner
    fetch_user = getattr(bot, "fetch_user", None)
    if fetch_user is None:
        return None
    try:
        return await fetch_user(owner_id)
    except Exception:
        return None


def _fallback_channels(guild):
    seen = set()
    candidates = []
    system_channel = getattr(guild, "system_channel", None)
    if system_channel is not None:
        candidates.append(system_channel)
    candidates.extend(list(getattr(guild, "text_channels", None) or []))
    me = getattr(guild, "me", None)
    for channel in candidates:
        channel_id = getattr(channel, "id", None)
        if channel_id in seen:
            continue
        seen.add(channel_id)
        if not hasattr(channel, "send"):
            continue
        if me is not None and hasattr(channel, "permissions_for"):
            try:
                perms = channel.permissions_for(me)
            except Exception:
                perms = None
            if perms is not None:
                if not getattr(perms, "view_channel", True):
                    continue
                if not getattr(perms, "send_messages", True):
                    continue
                if not getattr(perms, "embed_links", True):
                    continue
        yield channel


async def _send_welcome(bot, guild):
    setup_url = player_url(f"/dashboard/{guild.id}/setup")
    embed = build_welcome_embed(guild.name, setup_url)
    view = _setup_view(setup_url)
    owner = await _resolve_owner(bot, guild)

    if owner is not None:
        try:
            await owner.send(embed=embed, view=view)
            return True
        except Exception as error:
            print(f"Setup welcome DM failed for guild {guild.id}: {error!r}")

    for channel in _fallback_channels(guild):
        content = None
        allowed = None
        if owner is not None:
            content = f"{getattr(owner, 'mention', owner)} — here's how to get started."
            allowed = discord.AllowedMentions(users=True)
        try:
            await channel.send(content=content, embed=embed, view=view,
                               allowed_mentions=allowed)
            return True
        except Exception as error:
            print(f"Setup welcome post failed for guild {guild.id}: {error!r}")
    return False


class Setup(commands.Cog):
    def __init__(self, bot):
        self.bot = bot

    @commands.Cog.listener()
    async def on_guild_join(self, guild):
        try:
            await _send_welcome(self.bot, guild)
        except Exception as error:
            print(f"Setup welcome failed for guild {getattr(guild, 'id', '?')}: {error!r}")

    @commands.command(name="setup")
    @commands.guild_only()
    async def setup_command(self, ctx):
        if not (await has_feature(ctx.author, "server_setup")
                or await has_feature(ctx.author, "teams")):
            return await ctx.send(
                "❌ You need the Server setup or Teams permission for this. "
                "Ask the server owner."
            )

        try:
            snapshot = await asyncio.to_thread(_build_snapshot, ctx.guild)
        except Exception as error:
            print(f"❌ Setup check failed for guild {ctx.guild.id}: {error!r}")
            return await ctx.send(
                "❌ I couldn't read the setup status right now. Try again in a minute."
            )

        embed = _setup_embed(build_checklist(snapshot))
        setup_url = player_url(f"/dashboard/{ctx.guild.id}/setup")
        await ctx.send(
            embed=embed,
            view=_setup_view(setup_url),
            allowed_mentions=discord.AllowedMentions.none(),
        )


async def setup(bot):
    await bot.add_cog(Setup(bot))
