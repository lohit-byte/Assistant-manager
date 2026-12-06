"""Race v1 bot: pure helpers, node sheet and command surface tests."""

from datetime import datetime, timedelta, timezone

import pytest

import node_sheet
from cogs import race as race_module
from cogs.race import (
    RaceTracker,
    dyp_ping_content,
    ignore_label,
    is_awake,
    local_hour,
    member_timezone_offset,
    next_node,
    node_key,
    parse_ignore_duration,
    parse_node_ref,
    parse_sheet_target,
    parse_timezone_offset,
    pending_player_ids,
    quiet_window_label,
    select_candidates,
)
from fakes import FakeBot, FakeMember, FakeRole, call, make_ctx, run

GUILD = 100
CHANNEL = 10


def cog():
    return RaceTracker(FakeBot())


def race_ctx(author_id=1, administrator=True):
    ctx = make_ctx(GUILD, CHANNEL, author_id=author_id,
                   administrator=administrator)
    return ctx


def seed_state(db, **overrides):
    row = {
        "guild_id": GUILD,
        "channel_id": CHANNEL,
        "is_active": True,
        "lap": 1,
        "node": 1,
        "dyp_task": "15 breed",
        "dyp_target": 15,
        "dyp_progress": 0,
        "dyp_contributors": [],
        "ping_enabled": True,
        "ping_interval_minutes": 60,
        "quiet_start_hour": 0,
        "quiet_end_hour": 0,
        "timezone_roles": {},
    }
    row.update(overrides)
    db.seed("race_state", row)
    return row


# ---------------------------------------------------------------- pure helpers


@pytest.mark.parametrize("text,expected", [
    ("15 breed", 15),
    ("1.5K members", 1500),
    ("20,000 food", 20000),
    ("2M gold", 2000000),
    ("no number here", None),
    ("", None),
    (None, None),
])
def test_parse_sheet_target(text, expected):
    assert parse_sheet_target(text) == expected


@pytest.mark.parametrize("name,expected", [
    ("UTC+5:30", 330),
    ("UTC+5", 300),
    ("GMT-3", -180),
    ("UTC", 0),
    ("GMT", 0),
    ("UTC-0:30", -30),
    ("Elite", None),
    ("", None),
])
def test_parse_timezone_offset(name, expected):
    assert parse_timezone_offset(name) == expected


def test_member_timezone_offset_uses_role_names_then_overrides():
    member = FakeMember(501, administrator=False)
    member.roles = [FakeRole(1, "Members"), FakeRole(2, "UTC+5:30")]
    assert member_timezone_offset(member) == 330

    member.roles = [FakeRole(2, "UTC+5:30"), FakeRole(3, "Timezone")]
    assert member_timezone_offset(member, {"3": -180}) == -180
    assert member_timezone_offset(member) == 330
    assert member_timezone_offset(FakeMember(502)) is None


def test_local_hour_and_awake_wrap_around():
    noon = datetime(2026, 6, 1, 12, 0, tzinfo=timezone.utc)
    assert local_hour(330, noon) == 17
    assert local_hour(-180, noon) == 9
    assert local_hour(0, noon) == 12

    # 08:00-23:00 awake window.
    assert is_awake(8, 8, 23)
    assert is_awake(22, 8, 23)
    assert not is_awake(23, 8, 23)
    assert not is_awake(7, 8, 23)
    # Wrapped window 22:00-06:00.
    assert is_awake(23, 22, 6)
    assert is_awake(2, 22, 6)
    assert not is_awake(6, 22, 6)
    assert not is_awake(12, 22, 6)
    # Equal bounds mean "always awake".
    assert is_awake(3, 8, 8)


def test_quiet_window_label():
    assert quiet_window_label(8, 23) == "08:00\u201323:00"
    assert quiet_window_label(22, 6) == "22:00\u201306:00"


@pytest.mark.parametrize("text,seconds", [
    ("30m", 1800),
    ("90m", 5400),
    ("2h", 7200),
    ("3h", 10800),
    ("1d", 86400),
    ("0m", None),
    ("5x", None),
    ("", None),
    (None, None),
])
def test_parse_ignore_duration(text, seconds):
    assert parse_ignore_duration(text) == seconds


def test_ignore_label_round_trips():
    assert ignore_label(parse_ignore_duration("90m")) == "90m"
    assert ignore_label(parse_ignore_duration("3h")) == "3h"
    assert ignore_label(parse_ignore_duration("1d")) == "1d"


def test_node_key_and_next_node_wrap():
    assert node_key(2, 3) == "2.3"
    assert next_node(0, 0) == {"lap": 1, "node": 1}
    assert next_node(3, 4) == {"lap": 3, "node": 5}
    assert next_node(3, 5) == {"lap": 4, "node": 1}
    assert parse_node_ref("2.3") == (2, 3)
    assert parse_node_ref("2,3") == (2, 3)
    assert parse_node_ref("2.9") is None
    assert parse_node_ref("nonsense") is None


def test_pending_player_ids_drops_contributors():
    players = [(501, None), (502, None), (503, None)]
    assert pending_player_ids(players, ["501", 503]) == [502]


def test_dyp_ping_content_matches_the_contract():
    state = {"dyp_task": "15 breed", "dyp_target": 15, "dyp_progress": 3}
    content = dyp_ping_content(state, ["<@1>", "<@2>"])
    assert content == (
        "DYP — 15 breed · 3/15. <@1> <@2> reply !dyp done when your part is done.")


# --------------------------------------------------------------- node sheet


def test_node_sheet_accepts_string_and_legacy_task_objects():
    nodes, warnings = node_sheet.parse_nodesheet({
        "1.1": {"ofa": "5 raids", "dyp": "15 breed", "je": "10 nodes"},
        "1.2": {"ofa": {"task": "5 raids", "target": "today"},
                "dyp": "20 breed", "je": "10 nodes"},
        "9.9": {"ofa": "x", "dyp": "y", "je": "z"},
    })
    assert warnings and "9.9" in warnings[0]
    assert nodes["1.1"]["dyp"] == "15 breed"
    assert nodes["1.2"]["ofa"] == "5 raids today"
    assert node_sheet.normalise_node({"dyp": "x"})["dyp"] == "x"
    assert node_sheet.normalise_node("nope") is None


# ----------------------------------------------------------------- commands


def test_locked_server_gets_one_reply_and_no_writes(clean_db):
    db = clean_db
    db.one("guilds", guild_id=GUILD)["premium_status"] = "expired"
    ctx = race_ctx()
    run(call(RaceTracker.race_group, cog(), ctx, "newnode"))
    assert len(ctx.sent) == 1
    assert "premium" in ctx.texts[0].lower()
    assert db.rows("race_state") == []
    assert db.ops("race_state") == []


def test_locked_server_pings_nothing(clean_db):
    db = clean_db
    db.one("guilds", guild_id=GUILD)["premium_status"] = "expired"
    seed_state(db)
    ctx = race_ctx()
    bot = FakeBot()
    bot.guilds.append(ctx.guild)
    run(RaceTracker(bot).tick())
    assert ctx.channel.messages == []
    assert db.rows("race_ping_state") == []


def test_newnode_resolves_bundled_sheet_and_parses_dyp_target(clean_db, monkeypatch):
    db = clean_db
    monkeypatch.setattr(race_module, "bundled_sheet", lambda: {
        "1.1": {"ofa": "5 raids", "dyp": "15 breed", "je": "10 nodes"},
    })
    ctx = race_ctx()
    run(call(RaceTracker.race_group, cog(), ctx, "newnode"))
    row = db.one("race_state", channel_id=CHANNEL)
    assert row["lap"] == 1 and row["node"] == 1
    assert row["is_active"] is True
    assert row["dyp_task"] == "15 breed"
    assert row["dyp_target"] == 15
    assert row["ofa_target"] == "5 raids"
    assert row["je_target"] == "10 nodes"
    assert "Node 1.1" in ctx.texts[-1]


def test_newnode_prefers_the_channel_sheet(clean_db, monkeypatch):
    db = clean_db
    seed_state(db, sheet_name="Alpha")
    db.seed("race_sheets", {"guild_id": GUILD, "name": "Alpha",
                            "nodes": {"1.2": {"ofa": "sheet ofa",
                                              "dyp": "7 breed",
                                              "je": "sheet je"}}})
    monkeypatch.setattr(race_module, "bundled_sheet", lambda: {
        "1.2": {"ofa": "bundled ofa", "dyp": "99 breed", "je": "bundled je"},
    })
    ctx = race_ctx()
    run(call(RaceTracker.race_group, cog(), ctx, "newnode"))
    row = db.one("race_state", channel_id=CHANNEL)
    assert row["node"] == 2
    assert row["dyp_task"] == "7 breed"
    assert row["dyp_target"] == 7


def test_set_target_progress_task_and_node(clean_db):
    db = clean_db
    seed_state(db)
    ctx = race_ctx()
    tracker = cog()
    run(call(RaceTracker.race_group, tracker, ctx, "set", "dyp", args="20"))
    assert db.one("race_state", channel_id=CHANNEL)["dyp_target"] == 20

    run(call(RaceTracker.race_group, tracker, ctx, "set", "progress", args="50"))
    assert db.one("race_state", channel_id=CHANNEL)["dyp_progress"] == 20
    assert any("DYP complete" in text for text in ctx.channel.texts())

    run(call(RaceTracker.race_group, tracker, ctx, "set", "task", args="new task"))
    assert db.one("race_state", channel_id=CHANNEL)["dyp_task"] == "new task"

    run(call(RaceTracker.race_group, tracker, ctx, "set", "node", args="2.3"))
    row = db.one("race_state", channel_id=CHANNEL)
    assert row["lap"] == 2 and row["node"] == 3


def test_clear_stops_pings_but_keeps_the_node(clean_db):
    db = clean_db
    seed_state(db)
    ctx = race_ctx()
    run(call(RaceTracker.race_group, cog(), ctx, "clear"))
    row = db.one("race_state", channel_id=CHANNEL)
    assert row["ping_enabled"] is False
    assert row["lap"] == 1 and row["node"] == 1


def test_staff_commands_are_denied_for_plain_members(clean_db):
    db = clean_db
    seed_state(db)
    ctx = race_ctx(author_id=501, administrator=False)
    run(call(RaceTracker.race_group, cog(), ctx, "clear"))
    assert "Race permission" in ctx.texts[-1]
    assert db.one("race_state", channel_id=CHANNEL)["ping_enabled"] is True


def test_dyp_done_counts_the_player_and_announces_completion(clean_db):
    db = clean_db
    seed_state(db, dyp_target=2, dyp_progress=1, dyp_contributors=["501"])
    ctx = race_ctx(author_id=502, administrator=False)
    run(call(RaceTracker.dyp_group, cog(), ctx, "done"))
    row = db.one("race_state", channel_id=CHANNEL)
    assert row["dyp_contributors"] == ["501", "502"]
    assert row["dyp_progress"] == 2
    assert any("DYP complete for node 1.1" in text for text in ctx.channel.texts())
    # A repeat report is acknowledged but not double counted.
    run(call(RaceTracker.dyp_group, cog(), ctx, "done"))
    assert db.one("race_state", channel_id=CHANNEL)["dyp_progress"] == 2


def test_ofa_done_allows_staff_or_holder(clean_db):
    db = clean_db
    seed_state(db, ofa_holder_id=501, ofa_done=False)
    holder_ctx = race_ctx(author_id=501, administrator=False)
    run(call(RaceTracker.ofa_group, cog(), holder_ctx, "done"))
    assert db.one("race_state", channel_id=CHANNEL)["ofa_done"] is True

    db.one("race_state", channel_id=CHANNEL)["ofa_done"] = False
    other_ctx = race_ctx(author_id=777, administrator=False)
    run(call(RaceTracker.ofa_group, cog(), other_ctx, "done"))
    assert db.one("race_state", channel_id=CHANNEL)["ofa_done"] is False
    assert "staff or the OFA holder" in other_ctx.texts[-1]


def test_je_done_and_progress(clean_db):
    db = clean_db
    seed_state(db)
    ctx = race_ctx()
    run(call(RaceTracker.je_group, cog(), ctx, "progress", args="3/10"))
    assert db.one("race_state", channel_id=CHANNEL)["je_progress"] == "3/10"
    run(call(RaceTracker.je_group, cog(), ctx, "done"))
    assert db.one("race_state", channel_id=CHANNEL)["je_done"] is True


def test_ignore_and_unignore_write_the_guild_row(clean_db):
    db = clean_db
    ctx = race_ctx()
    run(call(RaceTracker.ignore_command, cog(), ctx, "90m"))
    row = db.one("race_ignores", guild_id=GUILD, discord_id=1)
    assert row is not None
    until = race_module.parse_timestamp(row["until"])
    assert until > datetime.now(timezone.utc)
    assert "90m" in ctx.texts[-1]

    run(call(RaceTracker.unignore_command, cog(), ctx))
    assert db.one("race_ignores", guild_id=GUILD, discord_id=1) is None

    run(call(RaceTracker.ignore_command, cog(), ctx, "nope"))
    assert "Usage" in ctx.texts[-1]


def test_status_embed_reports_the_node(clean_db):
    db = clean_db
    seed_state(db, dyp_task="15 breed", dyp_target=15, dyp_progress=4)
    ctx = race_ctx()
    run(call(RaceTracker.race_group, cog(), ctx))
    assert ctx.sent
    content, embed = ctx.sent[-1]
    assert content is None
    assert "lap 1" in embed.title and "node 1" in embed.title
    fields = {field.name: field.value for field in embed.fields}
    assert "4/15" in fields["DYP"]
    assert "every 60 min" in fields["Pings"]


def test_status_without_a_race_explains_how_to_start(clean_db):
    ctx = race_ctx()
    run(call(RaceTracker.race_group, cog(), ctx))
    assert "No race is set up" in ctx.texts[-1]


def test_ping_command_reports_no_candidates(clean_db):
    db = clean_db
    seed_state(db)
    ctx = race_ctx()
    run(call(RaceTracker.race_group, cog(), ctx, "ping"))
    assert "No pending players" in ctx.texts[-1]


# ------------------------------------------------------ selection sanity (unit)


def test_select_candidates_respects_contributors_ignored_and_cap():
    now = datetime(2026, 6, 1, 12, 0, tzinfo=timezone.utc)
    players = [(1, None), (2, None), (3, None), (4, None)]
    rows = {2: {"ping_count": 2, "last_ping_at": now.isoformat()}}
    picks = select_candidates(
        players, contributors=[1], ignored=[3], ping_rows=rows,
        quiet_start=0, quiet_end=0, now=now, limit=8)
    assert picks == [4]
