"""Phase 3: team captain slots and per-team war-end mentions (offline).

Covers the phase-3 deliverables from
docs/design/2026-12-06-owner-staff-permissions.md:

* slot-aware captain data (lead / co_lead / helper) in database.py,
  pre-migration safe when team_captains.slot does not exist yet;
* the war-end staff notice mentioning the channel team's lead + co-leads as
  user mentions, falling back to War-feature appointees, then the team role /
  @here (never a guild-wide role);
* the Lead / Co-lead / Helper labels in !team list and !team players.
"""

import discord

import database
import cogs.war as war_module
from cogs.team import Teams
from cogs.war import WarTracker
from fakes import (
    FakeBot,
    FakeChannel,
    FakeGuild,
    FakeMember,
    FakeRole,
    call,
    make_ctx,
    run,
)

GUILD = 100
CHANNEL = 10


# --------------------------------------------------------------------- helpers


def seed_team(db, team_id=1, guild=GUILD, name="A", war_channel_id=CHANNEL,
              team_role_id=None):
    db.seed("teams", {
        "id": team_id, "guild_id": guild, "name": name,
        "war_channel_id": war_channel_id, "team_role_id": team_role_id,
    })
    return team_id


def seed_captain(db, team_id, discord_id, slot="co_lead"):
    db.seed("users", {"discord_id": discord_id})
    row = {"team_id": team_id, "discord_id": discord_id}
    if slot is not None:
        row["slot"] = slot
    db.seed("team_captains", row)


def seed_staff(db, discord_id, features, tier="staff", guild=GUILD):
    db.seed("users", {"discord_id": discord_id})
    db.seed("guild_staff", {
        "guild_id": guild, "discord_id": discord_id,
        "tier": tier, "features": list(features),
    })


def guild_channel(*members, roles=()):
    guild = FakeGuild(GUILD, me=FakeMember(999, "Bot", administrator=False))
    guild.members.extend(members)
    guild.roles.extend(roles)
    channel = guild.add_channel(FakeChannel(CHANNEL, guild=guild))
    return guild, channel


def war_embed():
    return discord.Embed(title="🏁 The War Has Ended!")


def war_row(team_role_id=None):
    return {"channel_id": CHANNEL, "guild_id": GUILD, "team_role_id": team_role_id}


def allowed_mentions(channel):
    return channel.sent_kwargs[-1]["allowed_mentions"]


# ------------------------------------------------------- captain slots (data)


def test_get_team_leads_returns_lead_first_then_co_leads(clean_db):
    seed_team(clean_db)
    seed_captain(clean_db, 1, 900, "co_lead")
    seed_captain(clean_db, 1, 901, "lead")
    seed_captain(clean_db, 1, 902, "co_lead")

    assert database.get_team_leads(GUILD, CHANNEL) == [901, 900, 902]


def test_get_team_leads_skips_helpers_and_other_teams(clean_db):
    seed_team(clean_db, team_id=1, war_channel_id=CHANNEL)
    seed_team(clean_db, team_id=2, name="B", war_channel_id=20)
    seed_captain(clean_db, 1, 901, "lead")
    seed_captain(clean_db, 1, 902, "co_lead")
    seed_captain(clean_db, 1, 903, "helper")
    seed_captain(clean_db, 2, 950, "lead")

    assert database.get_team_leads(GUILD, CHANNEL) == [901, 902]
    assert database.get_team_leads(GUILD, 20) == [950]
    assert database.get_team_leads(GUILD, 999) == []


def test_get_team_leads_dedupes_a_duplicated_captain(clean_db):
    seed_team(clean_db)
    seed_captain(clean_db, 1, 901, "lead")
    seed_captain(clean_db, 1, 901, "co_lead")

    assert database.get_team_leads(GUILD, CHANNEL) == [901]


def test_get_team_leads_without_slot_data_returns_empty(clean_db):
    seed_team(clean_db)
    seed_captain(clean_db, 1, 900, slot=None)

    assert database.get_team_leads(GUILD, CHANNEL) == []


def test_get_team_leads_survives_a_missing_slot_column(clean_db, capsys):
    seed_team(clean_db)
    seed_captain(clean_db, 1, 900, slot=None)
    clean_db.fail_select(
        "team_captains", "slot",
        "column team_captains.slot does not exist (SQLSTATE 42703)")

    assert database.get_team_leads(GUILD, CHANNEL) == []
    out = capsys.readouterr().out
    assert out.count("captain slots disabled") == 1

    # The old (slot-less) select still feeds the display labels fallback.
    assert database.get_team_captains_by_team(GUILD) == {
        1: [{"discord_id": 900, "slot": None}]
    }
    assert database.get_team_leads(GUILD, CHANNEL) == []
    # Logged once: the second lookup must not warn again.
    assert capsys.readouterr().out.count("captain slots disabled") == 0


def test_get_team_leads_caches_for_60_seconds(clean_db):
    seed_team(clean_db)
    seed_captain(clean_db, 1, 901, "lead")
    assert database.get_team_leads(GUILD, CHANNEL) == [901]

    seed_captain(clean_db, 1, 902, "co_lead")
    assert database.get_team_leads(GUILD, CHANNEL) == [901]  # cached


def test_get_team_leads_returns_empty_when_the_team_lookup_fails(clean_db):
    clean_db.fail_select("teams", "war_channel_id", "teams lookup down")

    assert database.get_team_leads(GUILD, CHANNEL) == []


def test_get_war_feature_staff_ids_only_war_appointees(clean_db):
    seed_staff(clean_db, 700, ["war", "race"], tier="helper")
    seed_staff(clean_db, 701, ["race"])
    seed_staff(clean_db, 702, ["war"])
    seed_staff(clean_db, 703, ["war"], guild=300)

    assert database.get_war_feature_staff_ids(GUILD) == [700, 702]
    assert database.get_war_feature_staff_ids(300) == [703]


# --------------------------------------------------- war-end staff ping (bot)


def test_staff_ping_mentions_the_team_lead_then_co_leads(clean_db):
    seed_team(clean_db)
    seed_captain(clean_db, 1, 901, "lead")
    seed_captain(clean_db, 1, 900, "co_lead")
    seed_captain(clean_db, 1, 903, "helper")
    seed_staff(clean_db, 700, ["war"])  # must be ignored: leads win
    bot = FakeMember(998, "Botty")
    bot.bot = True
    _guild, channel = guild_channel(
        FakeMember(900, "Co"), FakeMember(901, "Lead"),
        FakeMember(903, "Helper"), bot)

    tracker = WarTracker(FakeBot())
    assert run(tracker._send_staff_ping(channel, war_embed(), war_row())) is None

    content = channel.last_text()
    assert "<@901>" in content
    assert "<@900>" in content
    assert content.index("<@901>") < content.index("<@900>")
    assert "<@903>" not in content  # helper is not a mention target
    assert "<@998>" not in content  # never mention a bot
    assert "<@700>" not in content
    assert len(channel.messages) == 1  # one message, content + embed
    assert channel.messages[-1][1] is not None
    allowed = allowed_mentions(channel)
    assert allowed.users is True
    assert allowed.roles is False
    assert allowed.everyone is False


def test_staff_ping_falls_back_to_war_feature_staff(clean_db):
    seed_staff(clean_db, 700, ["war", "race"], tier="helper")
    seed_staff(clean_db, 701, ["race"])
    _guild, channel = guild_channel(FakeMember(700, "WarGuy"))

    tracker = WarTracker(FakeBot())
    run(tracker._send_staff_ping(channel, war_embed(), war_row()))

    content = channel.last_text()
    assert "<@700>" in content
    assert "<@701>" not in content
    allowed = allowed_mentions(channel)
    assert allowed.users is True
    assert allowed.roles is False


def test_staff_ping_falls_through_when_the_lead_lookup_fails(clean_db, monkeypatch):
    seed_staff(clean_db, 700, ["war"])
    _guild, channel = guild_channel(FakeMember(700, "WarGuy"))

    def boom(*_args, **_kwargs):
        raise RuntimeError("database down")

    monkeypatch.setattr(war_module, "get_team_leads", boom)
    tracker = WarTracker(FakeBot())
    run(tracker._send_staff_ping(channel, war_embed(), war_row()))

    assert "<@700>" in channel.last_text()


def test_staff_ping_without_leads_or_staff_uses_the_team_role(clean_db):
    _guild, channel = guild_channel(roles=[FakeRole(777, "Team A")])

    tracker = WarTracker(FakeBot())
    run(tracker._send_staff_ping(channel, war_embed(), war_row(team_role_id=777)))

    content = channel.last_text()
    assert "<@&777>" in content
    assert "@here" not in content
    allowed = allowed_mentions(channel)
    assert allowed.roles is True
    assert allowed.users is False


def test_staff_ping_without_leads_staff_or_role_uses_here(clean_db):
    _guild, channel = guild_channel()

    tracker = WarTracker(FakeBot())
    run(tracker._send_staff_ping(channel, war_embed(), war_row()))

    content = channel.last_text()
    assert "@here" in content
    allowed = allowed_mentions(channel)
    assert allowed.everyone is True
    assert allowed.roles is False
    assert allowed.users is False


def test_staff_ping_swallows_send_failures(clean_db, monkeypatch):
    seed_team(clean_db)
    seed_captain(clean_db, 1, 901, "lead")
    _guild, channel = guild_channel(FakeMember(901, "Lead"))

    async def boom(*_args, **_kwargs):
        raise AttributeError("send closed")

    monkeypatch.setattr(channel, "send", boom)
    tracker = WarTracker(FakeBot())

    assert run(tracker._send_staff_ping(channel, war_embed(), war_row())) is None


# ------------------------------------------------- team labels in !team list


def _team_cog():
    return Teams(FakeBot())


def test_team_list_shows_captain_slot_labels(clean_db):
    seed_team(clean_db)
    seed_captain(clean_db, 1, 901, "lead")
    seed_captain(clean_db, 1, 900, "co_lead")
    seed_captain(clean_db, 1, 902, "helper")
    ctx = make_ctx()
    ctx.guild.members.extend(
        FakeMember(mid, name) for mid, name in
        ((901, "LeadGuy"), (900, "CoGuy"), (902, "HelpGuy"))
    )

    run(call(Teams.team_group, _team_cog(), ctx, "list"))

    description = ctx.sent[-1][1].description
    assert "Lead: LeadGuy" in description
    assert "Co-lead: CoGuy" in description
    assert "Helper: HelpGuy" in description


def test_team_players_shows_captain_slot_labels(clean_db):
    seed_team(clean_db, name="A")
    seed_captain(clean_db, 1, 901, "lead")
    seed_captain(clean_db, 1, 902, "helper")
    clean_db.seed("users", {"discord_id": 200})
    clean_db.seed("team_players", {"team_id": 1, "discord_id": 200})
    clean_db.seed("aliases", {
        "guild_id": GUILD, "discord_id": 200, "alias_name": "sam"})
    ctx = make_ctx()
    ctx.guild.members.extend(
        FakeMember(mid, name) for mid, name in
        ((901, "LeadGuy"), (902, "HelpGuy"), (200, "Sam"))
    )

    run(call(Teams.team_group, _team_cog(), ctx, "players", args="A"))

    description = ctx.sent[-1][1].description
    assert "Lead: LeadGuy" in description
    assert "Helper: HelpGuy" in description


def test_team_list_without_slot_data_shows_plain_names(clean_db):
    seed_team(clean_db)
    seed_captain(clean_db, 1, 900, slot=None)
    ctx = make_ctx()
    ctx.guild.members.append(FakeMember(900, "PlainGuy"))

    run(call(Teams.team_group, _team_cog(), ctx, "list"))

    description = ctx.sent[-1][1].description
    assert "PlainGuy" in description
    assert "Lead:" not in description
