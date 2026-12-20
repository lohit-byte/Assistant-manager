"""Pure helpers for the server setup checklist and the join welcome.

The dashboard remains the single place where setup is saved. The bot only reads
the same tables, reports what is missing, and points the owner at the right next
step. Keeping the wording and the checks here lets the command and the join
message share one story and keeps both testable without Discord.
"""

from datetime import datetime, timezone
import math

import discord

CORE_STEPS = 4
MAX_TEAM_LINES = 10

CHANNEL_PROBLEM_TEXT = {
    "not_found": "channel not found",
    "not_text": "not a text channel",
    "no_view": "I can't view this channel",
    "no_send": "I can't send messages there",
    "no_embed": "I can't embed links there",
}

ROLE_PROBLEM_TEXT = {
    "not_found": "role not found",
    "not_mentionable": "role isn't mentionable",
}


def _parse_timestamp(value):
    if not value:
        return None
    try:
        parsed = datetime.fromisoformat(str(value).replace("Z", "+00:00"))
    except (TypeError, ValueError):
        return None
    return parsed if parsed.tzinfo else parsed.replace(tzinfo=timezone.utc)


def _days_left(expires, now):
    remaining = (expires - now).total_seconds()
    return max(1, math.ceil(remaining / 86400))


def _plural(count, word, plural=None):
    if count == 1:
        return f"1 {word}"
    return f"{count} {plural or word + 's'}"


def plan_status(guild, now=None):
    """Return {"active": bool, "label": str} for the server's plan state."""
    guild = guild or {}
    if guild.get("is_blacklisted"):
        return {"active": False, "label": "Paused (server is blacklisted)"}

    now = now or datetime.now(timezone.utc)
    status = str(guild.get("premium_status") or "").strip().lower()

    if status == "premium":
        ends = _parse_timestamp(guild.get("premium_ends_at"))
        if not ends:
            if guild.get("premium_ends_at"):
                return {"active": False, "label": "Premium ended"}
            return {"active": True, "label": "Premium (no expiry)"}
        if ends > now:
            return {
                "active": True,
                "label": f"Premium — {_plural(_days_left(ends, now), 'day')} left",
            }
        return {"active": False, "label": "Premium ended"}

    if status == "trial":
        ends = _parse_timestamp(guild.get("trial_ends_at"))
        if ends and ends > now:
            return {
                "active": True,
                "label": f"Trial — {_plural(_days_left(ends, now), 'day')} left",
            }
        return {"active": False, "label": "Trial ended"}

    if status == "expired":
        return {"active": False, "label": "Expired"}
    return {"active": False, "label": "No active plan"}


def _team_line(team):
    name = (team.get("name") or "Unnamed team").strip()
    parts = []
    if team.get("war_channel_id") is None:
        parts.append("no war channel linked")
    elif team.get("war_problem"):
        problem = CHANNEL_PROBLEM_TEXT.get(
            team["war_problem"], str(team["war_problem"]))
        parts.append("⚠️ " + problem)
    else:
        parts.append(team.get("war_channel") or "war channel linked")

    if team.get("role_problem"):
        problem = ROLE_PROBLEM_TEXT.get(
            team["role_problem"], str(team["role_problem"]))
        parts.append("⚠️ " + problem)
    elif team.get("role"):
        parts.append("role " + team["role"])

    captains = int(team.get("captains") or 0)
    parts.append(_plural(captains, "captain") if captains else "no captains")
    return f"• **{name}** — " + " · ".join(parts)


def _channel_line(label, channel, problem):
    if problem:
        return f"{label}: ⚠️ {CHANNEL_PROBLEM_TEXT.get(problem, str(problem))}"
    if channel:
        return f"{label}: {channel}"
    return f"{label}: not set (optional)"


def build_checklist(snapshot, now=None):
    """Turn a setup snapshot into the field values shown by `!setup`.

    A snapshot carries the guild row plus counts and resolved channel/role
    display strings. The command resolves Discord objects; this function owns
    the wording and the ordering of the next steps.
    """
    snapshot = snapshot or {}
    guild = snapshot.get("guild") or {}
    teams = snapshot.get("teams") or []
    aliases = int(snapshot.get("aliases") or 0)
    roster = int(snapshot.get("roster") or 0)
    staff = int(snapshot.get("staff") or 0)

    plan = plan_status(guild, now)

    team_lines = [_team_line(team) for team in teams]
    if not team_lines:
        team_lines = ["No teams yet — create one in Server setup."]
    elif len(team_lines) > MAX_TEAM_LINES:
        hidden = len(team_lines) - MAX_TEAM_LINES
        team_lines = team_lines[:MAX_TEAM_LINES] + [
            f"… and {_plural(hidden, 'more team')}."
        ]

    team_ready = any(
        team.get("war_channel_id") is not None and not team.get("war_problem")
        for team in teams
    )

    if aliases == 0 and roster == 0:
        alias_line = "No aliases yet and no players on a team roster."
    elif roster == 0:
        alias_line = (
            f"{_plural(aliases, 'alias', 'aliases')} · "
            "no players on a team roster yet."
        )
    else:
        alias_line = (
            f"{_plural(aliases, 'alias', 'aliases')} · "
            f"{_plural(roster, 'player')} on team rosters."
        )

    channel_lines = [
        _channel_line(
            "Maze", snapshot.get("maze_channel"), snapshot.get("maze_problem")),
        _channel_line(
            "Absence", snapshot.get("absence_channel"),
            snapshot.get("absence_problem")),
    ]

    if staff:
        staff_line = f"{_plural(staff, 'appointed staff member')}."
    else:
        staff_line = (
            "No appointed staff yet. The owner and creator always have access."
        )

    steps_done = sum([
        plan["active"],
        team_ready,
        aliases > 0,
        roster > 0,
    ])
    ready = steps_done == CORE_STEPS

    next_steps = []
    if not plan["active"]:
        # Every other setup command is behind the premium gate, so do not send
        # the owner to a command that will be refused until the plan is active.
        if guild.get("is_blacklisted"):
            next_steps.append(
                "This server is paused because it is blacklisted. Contact support "
                "if you think that is a mistake."
            )
        else:
            next_steps.append(
                "Choose a plan on the dashboard's Billing page to switch the bot back on."
            )
    else:
        if not team_ready:
            unlinked = next(
                (team for team in teams if team.get("war_channel_id") is None), None)
            broken = next(
                (team for team in teams
                 if team.get("war_channel_id") is not None and team.get("war_problem")),
                None,
            )
            if unlinked is not None:
                name = (unlinked.get("name") or "your team").strip()
                next_steps.append(f"Link a war channel for **{name}** in Server setup.")
            elif broken is not None:
                name = (broken.get("name") or "your team").strip()
                problem = CHANNEL_PROBLEM_TEXT.get(
                    broken["war_problem"], str(broken["war_problem"]))
                next_steps.append(f"Fix the war channel for **{name}** — {problem}.")
            else:
                next_steps.append(
                    "Create a team and link its war channel in Server setup."
                )
        if aliases == 0:
            next_steps.append(
                "In Discord, run `!alias sync @Role` (or `!alias add @user <name>`)."
            )
        if roster == 0:
            next_steps.append("Roster players with `!team add @user <team>`.")

        if ready:
            next_steps = [
                "Core setup is complete. When a war starts, run "
                "`!war defence ends <time>` in the team war channel; `!help war` "
                "covers the rest."
            ]
            remaining_teams = []
            for team in teams:
                reasons = []
                if team.get("war_channel_id") is None:
                    reasons.append("no war channel linked")
                elif team.get("war_problem"):
                    reasons.append(CHANNEL_PROBLEM_TEXT.get(
                        team["war_problem"], str(team["war_problem"])))
                if team.get("role_problem"):
                    reasons.append(ROLE_PROBLEM_TEXT.get(
                        team["role_problem"], str(team["role_problem"])))
                if reasons:
                    name = (team.get("name") or "Unnamed team").strip()
                    remaining_teams.append(f"**{name}** ({'; '.join(reasons)})")
            if remaining_teams:
                next_steps.append(
                    "Finish the remaining team setup: " + "; ".join(remaining_teams) + "."
                )
            if snapshot.get("maze_problem") or snapshot.get("absence_problem"):
                next_steps.append("Fix the channel warnings above in Server setup.")
            missing_channels = []
            if (not snapshot.get("maze_channel")
                    and not snapshot.get("maze_problem")):
                missing_channels.append("Maze")
            if (not snapshot.get("absence_channel")
                    and not snapshot.get("absence_problem")):
                missing_channels.append("Absence")
            if len(missing_channels) == 2:
                next_steps.append(
                    "Optional: link the Maze and Absence channels in Server setup."
                )
            elif missing_channels:
                next_steps.append(
                    f"Optional: link the {missing_channels[0]} channel in Server setup."
                )

    return {
        "plan": plan,
        "steps_done": steps_done,
        "steps_total": CORE_STEPS,
        "ready": ready,
        "team_lines": team_lines,
        "alias_line": alias_line,
        "channel_lines": channel_lines,
        "staff_line": staff_line,
        "next_steps": next_steps,
    }


def build_welcome_embed(guild_name, setup_url):
    """The one-time DM (or fallback channel post) sent when the bot joins."""
    name = (guild_name or "your server").strip() or "your server"
    embed = discord.Embed(
        title=f"Set up {name}",
        description="Here's how to get your server ready for war tracking:",
        color=discord.Color.blurple(),
    )
    embed.add_field(
        name="1 · Open Server setup",
        value=(
            f"[Server setup]({setup_url}) is where you create a team and link "
            "its war channel. If the trial has ended, choose a plan under Billing."
        ),
        inline=False,
    )
    embed.add_field(
        name="2 · Import aliases",
        value=(
            "In your server, run `!alias sync @Role` to import players, or "
            "`!alias add @user <name>` for one player."
        ),
        inline=False,
    )
    embed.add_field(
        name="3 · Roster players",
        value="Run `!team add @user <team>` for each player.",
        inline=False,
    )
    embed.add_field(
        name="4 · Optional",
        value=(
            "Appoint staff, assign captains, and link the Maze and Absence "
            "channels on the same Server setup page."
        ),
        inline=False,
    )
    embed.set_footer(
        text="Run !setup in the server at any time to see what is still missing."
    )
    return embed
