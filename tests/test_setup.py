"""The read-only server setup checklist (`!setup`) and join welcome.

Run with:  python3 -m pytest tests -q
"""

from datetime import datetime, timezone
import types

import pytest

from cogs.help import Help
from cogs.setup import Setup
from fakes import FakeBot, FakeChannel, FakeGuild, FakeMember, call, make_ctx, run
from setup_logic import build_checklist, build_welcome_embed, plan_status

NOW = datetime(2026, 12, 20, 12, 0, tzinfo=timezone.utc)
SETUP_URL = "https://dashboard.test/dashboard/100/setup"


def _snapshot(**overrides):
    snapshot = {
        "guild": {"premium_status": "premium", "premium_ends_at": None},
        "teams": [],
        "aliases": 0,
        "roster": 0,
        "staff": 0,
        "maze_channel": None,
        "maze_problem": None,
        "absence_channel": None,
        "absence_problem": None,
    }
    snapshot.update(overrides)
    return snapshot


# ------------------------------------------------------------------ plan


def test_plan_status_reports_trial_and_premium_windows():
    trial = plan_status(
        {"premium_status": "trial",
         "trial_ends_at": "2026-12-25T12:00:00+00:00"}, NOW)
    assert trial == {"active": True, "label": "Trial — 5 days left"}

    ended = plan_status(
        {"premium_status": "trial",
         "trial_ends_at": "2026-12-19T12:00:00+00:00"}, NOW)
    assert ended == {"active": True, "label": "Free plan"}

    assert plan_status({"premium_status": "expired"}, NOW) == {
        "active": True, "label": "Free plan"}

    premium = plan_status(
        {"premium_status": "premium",
         "premium_ends_at": "2026-12-21T12:00:00+00:00"}, NOW)
    assert premium == {"active": True, "label": "Premium — 1 day left"}

    assert plan_status({"premium_status": "premium"}, NOW) == {
        "active": True, "label": "Premium (no expiry)"}

    paused = plan_status(
        {"premium_status": "premium", "is_blacklisted": True}, NOW)
    assert paused["active"] is False and "blacklisted" in paused["label"]


# ------------------------------------------------------------- checklist


def test_checklist_starts_with_plan_team_aliases_and_roster():
    data = build_checklist(_snapshot(guild={
        "premium_status": "trial",
        "trial_ends_at": "2026-12-25T12:00:00+00:00",
    }), NOW)

    assert data["steps_done"] == 1
    assert data["ready"] is False
    assert data["team_lines"] == ["No teams yet — create one in Server setup."]
    assert data["next_steps"] == [
        "Create a team and link its war channel in Server setup.",
        "In Discord, run `!alias sync @Role` (or `!alias add @user <name>`).",
        "Roster players with `!team add @user <team>`.",
    ]


def test_checklist_is_ready_when_core_steps_are_done():
    data = build_checklist(_snapshot(
        teams=[{
            "name": "Alpha",
            "war_channel_id": 10,
            "war_channel": "<#10>",
            "war_problem": None,
            "role": "<@&5>",
            "role_problem": None,
            "captains": 2,
        }],
        aliases=3,
        roster=2,
        staff=1,
    ))

    assert data["steps_done"] == 4
    assert data["steps_total"] == 4
    assert data["ready"] is True
    assert "Core setup is complete" in data["next_steps"][0]
    assert "!war defence ends" in data["next_steps"][0]
    assert "Optional: link the Maze and Absence channels" in data["next_steps"][1]
    assert data["team_lines"][0] == (
        "• **Alpha** — <#10> · role <@&5> · 2 captains")
    assert data["alias_line"] == "3 aliases · 2 players on team rosters."
    assert data["staff_line"] == "1 appointed staff member."


def test_checklist_points_at_the_broken_war_channel():
    data = build_checklist(_snapshot(
        teams=[{
            "name": "Alpha", "war_channel_id": 10, "war_channel": "<#10>",
            "war_problem": "no_send", "role": None, "role_problem": None,
            "captains": 0,
        }],
        aliases=3, roster=2,
    ))

    assert data["ready"] is False
    assert data["steps_done"] == 3
    assert "Fix the war channel for **Alpha** — I can't send messages there." in data["next_steps"]
    assert "⚠️ I can't send messages there" in data["team_lines"][0]
    assert "no captains" in data["team_lines"][0]


def test_checklist_keeps_setup_steps_on_the_free_plan():
    data = build_checklist(_snapshot(guild={"premium_status": "expired"}), NOW)

    assert data["plan"] == {"active": True, "label": "Free plan"}
    assert data["next_steps"] == [
        "Create a team and link its war channel in Server setup.",
        "In Discord, run `!alias sync @Role` (or `!alias add @user <name>`).",
        "Roster players with `!team add @user <team>`.",
    ]


def test_checklist_does_not_send_a_blacklisted_server_to_billing():
    data = build_checklist(_snapshot(
        guild={"premium_status": "premium", "is_blacklisted": True}), NOW)

    assert "blacklisted" in data["next_steps"][0]
    assert "Billing" not in data["next_steps"][0]


def test_checklist_offers_optional_channel_that_is_still_unset():
    data = build_checklist(_snapshot(
        teams=[{
            "name": "Alpha", "war_channel_id": 10, "war_channel": "<#10>",
            "war_problem": None, "captains": 1,
        }],
        aliases=1, roster=1,
        maze_channel="<#20>", absence_channel=None,
    ))

    assert data["ready"] is True
    assert "Optional: link the Absence channel in Server setup." in data["next_steps"]


def test_checklist_mentions_a_second_team_that_still_needs_setup():
    data = build_checklist(_snapshot(
        teams=[
            {"name": "Alpha", "war_channel_id": 10, "war_channel": "<#10>",
             "war_problem": None},
            {"name": "Bravo", "war_channel_id": None, "war_channel": None,
             "war_problem": None},
        ],
        aliases=1, roster=1,
    ))

    assert data["ready"] is True
    assert "Finish the remaining team setup: **Bravo** (no war channel linked)." in data["next_steps"]


def test_checklist_asks_for_a_war_channel_on_an_unlinked_team():
    data = build_checklist(_snapshot(
        teams=[{
            "name": "Bravo", "war_channel_id": None, "war_channel": None,
            "war_problem": None, "role": None, "role_problem": None,
            "captains": 1,
        }],
        aliases=3, roster=2,
    ))

    assert data["ready"] is False
    assert data["next_steps"][0] == (
        "Link a war channel for **Bravo** in Server setup.")
    assert "no war channel linked" in data["team_lines"][0]


def test_checklist_surfaces_channel_problems_and_staff_defaults():
    data = build_checklist(_snapshot(
        teams=[{
            "name": "Alpha", "war_channel_id": 10, "war_channel": "<#10>",
            "war_problem": None, "captains": 0,
        }],
        aliases=1, roster=1,
        maze_channel=None, maze_problem="not_found",
        absence_channel=None, absence_problem=None,
    ))

    assert data["channel_lines"][0] == "Maze: ⚠️ channel not found"
    assert data["channel_lines"][1] == "Absence: not set (optional)"
    assert "owner and creator always have access" in data["staff_line"]
    assert "Fix the channel warnings above" in data["next_steps"][1]


# -------------------------------------------------------------- welcome


def test_welcome_embed_contains_the_setup_link_and_steps():
    embed = build_welcome_embed("Test Guild", SETUP_URL)

    assert embed.title == "Set up Test Guild"
    assert "!war defence ends" in embed.fields[0].value
    assert "aliases" in embed.fields[1].name.lower()
    assert SETUP_URL in embed.fields[2].value
    assert "!setup" in embed.footer.text


# --------------------------------------------------------------- command


def test_setup_command_denies_a_plain_member(clean_db):
    ctx = make_ctx(administrator=False)
    cog = Setup(ctx.bot)

    run(call(Setup.setup_command, cog, ctx))

    assert "Server setup or Teams permission" in ctx.texts[-1]


def test_setup_command_accepts_appointed_teams_staff(clean_db):
    db = clean_db
    db.seed("guild_staff", {
        "guild_id": 100, "discord_id": 1, "tier": "staff",
        "features": ["teams"],
    })
    ctx = make_ctx(author_id=1, administrator=False)
    cog = Setup(ctx.bot)

    run(call(Setup.setup_command, cog, ctx))

    assert ctx.sent, "an appointed staff member with Teams should get the checklist"
    assert ctx.sent[-1][1] is not None


def test_setup_command_reports_ready_server_with_dashboard_link(clean_db):
    db = clean_db
    db.seed("users", {"discord_id": 11, "blacklisted": False})
    db.seed("teams", {
        "id": 1, "guild_id": 100, "name": "Alpha",
        "war_channel_id": 10, "team_role_id": None,
    })
    db.seed("team_players", {"team_id": 1, "discord_id": 11})
    db.seed("aliases", {
        "guild_id": 100, "discord_id": 11, "alias_name": "Sam"})
    db.seed("guild_staff", {
        "guild_id": 100, "discord_id": 55, "tier": "staff",
        "features": ["war"],
    })

    ctx = make_ctx(guild_id=100, channel_id=10)
    cog = Setup(ctx.bot)
    run(call(Setup.setup_command, cog, ctx))

    embed = ctx.sent[-1][1]
    assert "4 of 4 core steps done" in embed.description
    fields = {field.name: field.value for field in embed.fields}
    assert "**Alpha**" in fields["Teams"] and "<#10>" in fields["Teams"]
    assert fields["Aliases & roster"] == "1 alias · 1 player on team rosters."
    assert fields["Staff"] == "1 appointed staff member."
    assert "!war defence ends" in fields["What next"]
    view = ctx.sent_kwargs[-1]["view"]
    assert view.children[0].url == SETUP_URL


def _perms(**overrides):
    values = {
        "view_channel": True, "send_messages": True,
        "embed_links": True, "mention_everyone": True,
    }
    values.update(overrides)
    return types.SimpleNamespace(**values)


def _seed_ready_core(db):
    db.seed("users", {"discord_id": 11, "blacklisted": False})
    db.seed("teams", {
        "id": 1, "guild_id": 100, "name": "Alpha",
        "war_channel_id": 10, "team_role_id": None,
    })
    db.seed("team_players", {"team_id": 1, "discord_id": 11})
    db.seed("aliases", {
        "guild_id": 100, "discord_id": 11, "alias_name": "Sam"})


def test_setup_command_flags_a_war_channel_without_embed_permission(clean_db):
    _seed_ready_core(clean_db)
    ctx = make_ctx(guild_id=100, channel_id=10)
    war = ctx.guild.get_channel(10)
    war.permissions_for = lambda member: _perms(embed_links=False)
    cog = Setup(ctx.bot)

    run(call(Setup.setup_command, cog, ctx))

    embed = ctx.sent[-1][1]
    fields = {field.name: field.value for field in embed.fields}
    assert "3 of 4 core steps done" in embed.description
    assert "⚠️ I can't embed links there" in fields["Teams"]


def test_setup_command_does_not_require_embeds_in_absence_channel(clean_db):
    db = clean_db
    _seed_ready_core(db)
    db.one("guilds", guild_id=100)["absence_channel_id"] = 30
    ctx = make_ctx(guild_id=100, channel_id=10)
    absence = ctx.guild.add_channel(FakeChannel(30, guild=ctx.guild))
    absence.permissions_for = lambda member: _perms(embed_links=False)
    cog = Setup(ctx.bot)

    run(call(Setup.setup_command, cog, ctx))

    embed = ctx.sent[-1][1]
    fields = {field.name: field.value for field in embed.fields}
    assert "4 of 4 core steps done" in embed.description
    assert "Absence: <#30>" in fields["Maze & absence"]
    assert "⚠️" not in fields["Maze & absence"]


def test_setup_command_does_not_create_a_missing_guild_row(clean_db):
    clean_db.reset()
    ctx = make_ctx()
    cog = Setup(ctx.bot)

    run(call(Setup.setup_command, cog, ctx))

    assert clean_db.rows("guilds") == [], "!setup must stay read-only"
    assert ctx.sent[-1][1] is not None


def test_setup_command_flags_a_non_mentionable_team_role(clean_db):
    db = clean_db
    _seed_ready_core(db)
    db.one("teams", id=1)["team_role_id"] = 5
    ctx = make_ctx(guild_id=100, channel_id=10)
    role = types.SimpleNamespace(
        id=5, name="Team Alpha", mention="<@&5>", mentionable=False)
    ctx.guild.roles.append(role)
    cog = Setup(ctx.bot)

    run(call(Setup.setup_command, cog, ctx))

    embed = ctx.sent[-1][1]
    fields = {field.name: field.value for field in embed.fields}
    assert "role isn't mentionable" in fields["Teams"]
    assert "Finish the remaining team setup: **Alpha** (role isn't mentionable)." in fields["What next"]


def test_setup_command_survives_a_database_failure(clean_db):
    clean_db.fail_select("teams", "war_channel_id")
    ctx = make_ctx()
    cog = Setup(ctx.bot)

    run(call(Setup.setup_command, cog, ctx))

    assert "couldn't read the setup status" in ctx.texts[-1]


def test_join_welcome_dms_the_owner(clean_db):
    guild = FakeGuild(100, me=FakeMember(999, "Bot", administrator=False))
    cog = Setup(FakeBot())

    run(cog.on_guild_join(guild))

    assert guild.owner.dms, "the owner should get the setup DM"
    embed = guild.owner.dms[0][1]
    assert any(SETUP_URL in field.value for field in embed.fields)


def test_join_welcome_falls_back_to_the_system_channel(clean_db, monkeypatch):
    guild = FakeGuild(100, me=FakeMember(999, "Bot", administrator=False))
    channel = guild.add_channel(FakeChannel(20, guild=guild))
    guild.system_channel = channel

    async def closed(*args, **kwargs):
        raise RuntimeError("DMs closed")

    monkeypatch.setattr(guild.owner, "send", closed)
    cog = Setup(FakeBot())

    run(cog.on_guild_join(guild))

    assert channel.messages, "the setup guide should fall back to a channel post"
    content, embed = channel.messages[0]
    assert guild.owner.mention in content
    assert any(SETUP_URL in field.value for field in embed.fields)
    assert channel.sent_kwargs[0]["allowed_mentions"].users is True


def test_join_welcome_uses_first_writable_channel(clean_db, monkeypatch):
    guild = FakeGuild(100, me=FakeMember(999, "Bot", administrator=False))
    blocked = guild.add_channel(FakeChannel(20, guild=guild))
    blocked.permissions_for = lambda member: types.SimpleNamespace(
        view_channel=True, send_messages=False, embed_links=True)
    writable = guild.add_channel(FakeChannel(21, guild=guild))
    guild.system_channel = None

    async def closed(*args, **kwargs):
        raise RuntimeError("DMs closed")

    monkeypatch.setattr(guild.owner, "send", closed)
    run(Setup(FakeBot()).on_guild_join(guild))

    assert not blocked.messages
    assert writable.messages
    assert guild.owner.mention in writable.messages[0][0]


def test_join_welcome_still_posts_when_owner_cannot_be_resolved(clean_db, monkeypatch):
    guild = FakeGuild(100, me=FakeMember(999, "Bot", administrator=False))
    channel = guild.add_channel(FakeChannel(20, guild=guild))
    guild.system_channel = channel
    guild.owner = None

    run(Setup(FakeBot()).on_guild_join(guild))

    assert channel.messages
    assert channel.messages[0][0] is None
    assert channel.sent_kwargs[0]["allowed_mentions"] is None


# ------------------------------------------------------- gate and help


def test_setup_bypasses_the_premium_gate_when_trial_has_ended(clean_db):
    import main as botmain

    clean_db.reset()
    clean_db.seed("guilds", {
        "guild_id": 100, "premium_status": "expired",
        "trial_ends_at": "2020-01-01T00:00:00+00:00",
    })
    ctx = make_ctx()
    ctx.command = types.SimpleNamespace(name="setup")

    assert run(botmain.premium_gate(ctx)) is True


def test_help_has_a_setup_topic(clean_db):
    ctx = make_ctx()
    cog = Help(ctx.bot)

    run(call(Help.help_command, cog, ctx, "setup"))

    embed = ctx.sent[-1][1]
    assert "Setup" in embed.title
    assert "!setup" in embed.description
    names = [field.name for field in embed.fields]
    assert "Order" in names and "What `!setup` checks" in names


def test_help_overview_lists_the_setup_command(clean_db):
    ctx = make_ctx()
    cog = Help(ctx.bot)

    run(call(Help.help_command, cog, ctx))

    embed = ctx.sent[-1][1]
    fields = {field.name: field.value for field in embed.fields}
    assert "!setup" in fields["🪪 Setup"]
