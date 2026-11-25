"""Race v1 ping selection and tick-loop tests (offline, FakeDB + fakes)."""

from datetime import datetime, timedelta, timezone

import pytest

from cogs.race import (
    RaceTracker,
    is_player_awake,
    local_hour,
    select_candidates,
)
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
NOW = datetime(2026, 6, 1, 12, 0, tzinfo=timezone.utc)


# ------------------------------------------------------------------ fixtures


def add_member(guild, discord_id, *, roles=(), bot=False):
    member = FakeMember(discord_id, f"Player{discord_id}", administrator=False,
                        guild=guild)
    member.roles = list(roles)
    member.bot = bot
    guild.members.append(member)
    return member


def seed_race(db, **overrides):
    row = {
        "guild_id": GUILD,
        "channel_id": CHANNEL,
        "team_id": 1,
        "is_active": True,
        "lap": 1,
        "node": 1,
        "dyp_task": "15 breed",
        "dyp_target": 2,
        "dyp_progress": 0,
        "dyp_contributors": [],
        "ping_enabled": True,
        "ping_interval_minutes": 60,
        "quiet_start_hour": 0,
        "quiet_end_hour": 0,
        "ping_ofa": False,
        "ping_je": False,
        "timezone_roles": {},
    }
    row.update(overrides)
    db.seed("race_state", row)
    return row


def seed_team(db, player_ids):
    db.seed("teams", {"id": 1, "guild_id": GUILD, "name": "Alpha",
                      "war_channel_id": CHANNEL})
    for discord_id in player_ids:
        db.seed("team_players", {"team_id": 1, "discord_id": discord_id})


def make_world(clean_db, player_ids, **state_overrides):
    ctx = make_ctx(GUILD, CHANNEL)
    seed_team(clean_db, player_ids)
    seed_race(clean_db, **state_overrides)
    return ctx


# --------------------------------------------------------- selection (pure)


def test_select_candidates_orders_never_pinged_then_oldest():
    players = [(1, None), (2, None), (3, None)]
    rows = {
        1: {"ping_count": 1, "last_ping_at": (NOW - timedelta(minutes=90)).isoformat()},
        2: {"ping_count": 1, "last_ping_at": (NOW - timedelta(minutes=10)).isoformat()},
    }
    picks = select_candidates(players, ping_rows=rows, quiet_start=0,
                              quiet_end=0, now=NOW)
    assert picks == [3, 1, 2]


def test_select_candidates_caps_pings_per_node_and_limit():
    players = [(1, None), (2, None), (3, None)]
    rows = {
        1: {"ping_count": 2, "last_ping_at": NOW.isoformat()},
        2: {"ping_count": 1, "last_ping_at": NOW.isoformat()},
    }
    assert select_candidates(players, ping_rows=rows, quiet_start=0,
                             quiet_end=0, now=NOW) == [3, 2]
    assert select_candidates(players, ping_rows={}, quiet_start=0,
                             quiet_end=0, now=NOW, limit=2) == [1, 2]


def test_select_candidates_excludes_contributors_ignored_and_asleep():
    players = [(1, None), (2, None), (3, 720), (4, -300)]
    picks = select_candidates(
        players, contributors=[1], ignored=[2], quiet_start=8, quiet_end=23, now=NOW)
    # 720 min => local 00:00 (asleep); -300 => local 07:00 (asleep).
    assert picks == []
    # Unknown timezone is always eligible.
    assert select_candidates([(9, None)], quiet_start=8, quiet_end=23, now=NOW) == [9]
    # +330 => 17:30 (awake).
    assert select_candidates([(9, 330)], quiet_start=8, quiet_end=23, now=NOW) == [9]


def test_is_player_awake_handles_wrap():
    assert is_player_awake(0, 22, 6, datetime(2026, 6, 1, 23, 0, tzinfo=timezone.utc))
    assert not is_player_awake(0, 22, 6, datetime(2026, 6, 1, 12, 0, tzinfo=timezone.utc))
    assert is_player_awake(None, 8, 23, NOW)
    assert local_hour(330, NOW) == 17


# ------------------------------------------------------------- tick loop


def test_tick_pings_pending_players_and_records_state(clean_db):
    ctx = make_world(clean_db, [501, 502])
    add_member(ctx.guild, 501)
    add_member(ctx.guild, 502)
    bot = ctx.bot
    run(RaceTracker(bot).tick(now=NOW))

    texts = ctx.channel.texts()
    assert len(texts) == 1
    assert "DYP " in texts[0]
    assert "15 breed" in texts[0]
    assert "0/2" in texts[0]
    assert "<@501>" in texts[0] and "<@502>" in texts[0]
    rows = clean_db.rows("race_ping_state")
    assert {row["discord_id"] for row in rows} == {501, 502}
    assert all(row["node_key"] == "1.1" and row["ping_count"] == 1 for row in rows)


def test_tick_honours_interval_and_two_ping_cap(clean_db):
    ctx = make_world(clean_db, [501, 502])
    add_member(ctx.guild, 501)
    add_member(ctx.guild, 502)
    tracker = RaceTracker(ctx.bot)

    run(tracker.tick(now=NOW))
    run(tracker.tick(now=NOW + timedelta(minutes=5)))
    assert len(ctx.channel.texts()) == 1
    run(tracker.tick(now=NOW + timedelta(minutes=61)))
    assert len(ctx.channel.texts()) == 2
    assert {row["ping_count"] for row in clean_db.rows("race_ping_state")} == {2}
    run(tracker.tick(now=NOW + timedelta(minutes=122)))
    assert len(ctx.channel.texts()) == 2


def test_tick_filters_contributors_ignored_quiet_bots_and_expired_ignore(clean_db):
    ctx = make_world(clean_db, [501, 502, 503, 504, 505, 506],
                     dyp_target=5, quiet_start_hour=8, quiet_end_hour=23,
                     dyp_contributors=["501"])
    add_member(ctx.guild, 501)
    add_member(ctx.guild, 502)
    add_member(ctx.guild, 503, roles=[FakeRole(11, "UTC+12")])
    add_member(ctx.guild, 504)
    add_member(ctx.guild, 505, roles=[FakeRole(12, "EU")])
    add_member(ctx.guild, 506, bot=True)
    clean_db.seed("race_ignores", {
        "guild_id": GUILD, "discord_id": 502,
        "until": (NOW + timedelta(hours=1)).isoformat()})
    clean_db.seed("race_ignores", {
        "guild_id": GUILD, "discord_id": 505,
        "until": (NOW - timedelta(hours=1)).isoformat()})

    run(RaceTracker(ctx.bot).tick(now=NOW))
    text = ctx.channel.texts()[0]
    assert "<@501>" not in text          # already a contributor
    assert "<@502>" not in text          # ignored
    assert "<@503>" not in text          # local 00:00, quiet
    assert "<@504>" in text              # no timezone role, always eligible
    assert "<@505>" in text              # ignore expired
    assert "<@506>" not in text          # bot


def test_tick_forces_a_ping_from_ping_requested_at_and_clears_it(clean_db):
    ctx = make_world(clean_db, [501])
    add_member(ctx.guild, 501)
    clean_db.rows("race_state")[0]["ping_requested_at"] = (NOW - timedelta(minutes=1)).isoformat()
    clean_db.seed("race_ping_state", {
        "guild_id": GUILD, "channel_id": CHANNEL, "discord_id": 501,
        "node_key": "1.1", "ping_count": 1,
        "last_ping_at": (NOW - timedelta(minutes=5)).isoformat()})

    run(RaceTracker(ctx.bot).tick(now=NOW))
    assert len(ctx.channel.texts()) == 1
    assert clean_db.rows("race_state")[0]["ping_requested_at"] is None


def test_tick_does_nothing_when_complete_or_disabled(clean_db):
    ctx = make_world(clean_db, [501], dyp_target=2, dyp_progress=2)
    add_member(ctx.guild, 501)
    run(RaceTracker(ctx.bot).tick(now=NOW))
    assert ctx.channel.texts() == []

    # Second scenario: reuse the same DB but turn pings off and reset progress.
    row = clean_db.rows("race_state")[0]
    row["ping_enabled"] = False
    row["dyp_progress"] = 0
    run(RaceTracker(ctx.bot).tick(now=NOW))
    assert ctx.channel.texts() == []


def test_tick_pings_ofa_holder_and_je_members(clean_db):
    ctx = make_world(clean_db, [501, 502], dyp_target=0,
                     ping_ofa=True, ofa_holder_id=501, ofa_done=False,
                     ofa_task="5 raids", ofa_target="5 raids",
                     ping_je=True, je_task="Joint effort", je_target="10 nodes",
                     je_progress="3")
    add_member(ctx.guild, 501)
    add_member(ctx.guild, 502)

    run(RaceTracker(ctx.bot).tick(now=NOW))
    texts = ctx.channel.texts()
    assert any(text.startswith("OFA") and "<@501>" in text for text in texts)
    assert any(text.startswith("JE") and "<@501>" in text and "<@502>" in text
               for text in texts)
    keys = {row["node_key"] for row in clean_db.rows("race_ping_state")}
    assert "1.1:ofa" in keys and "1.1:je" in keys

    before = len(texts)
    run(RaceTracker(ctx.bot).tick(now=NOW + timedelta(minutes=5)))
    assert len(ctx.channel.texts()) == before


def test_timezone_roles_override_excludes_the_player(clean_db):
    ctx = make_world(clean_db, [501, 502], dyp_target=2,
                     quiet_start_hour=8, quiet_end_hour=23,
                     timezone_roles={"77": 720})
    add_member(ctx.guild, 501, roles=[FakeRole(77, "Home timezone")])
    add_member(ctx.guild, 502)
    run(RaceTracker(ctx.bot).tick(now=NOW))
    text = ctx.channel.texts()[0]
    assert "<@501>" not in text
    assert "<@502>" in text


def test_ping_limit_is_remaining_count(clean_db):
    ctx = make_world(clean_db, [501, 502, 503], dyp_target=1)
    for discord_id in (501, 502, 503):
        add_member(ctx.guild, discord_id)
    run(RaceTracker(ctx.bot).tick(now=NOW))
    text = ctx.channel.texts()[0]
    assert sum(f"<@{discord_id}>" in text for discord_id in (501, 502, 503)) == 1


# --------------------------------------------- race channel / race role (v1.1)


def test_race_role_members_join_the_team_roster(clean_db):
    ctx = make_world(clean_db, [501], dyp_target=5)
    clean_db.one("teams", id=1)["race_role_id"] = 77
    role = FakeRole(77, "Race Team")
    ctx.guild.roles.append(role)
    add_member(ctx.guild, 501)
    add_member(ctx.guild, 502, roles=[role])
    add_member(ctx.guild, 503)
    run(RaceTracker(ctx.bot).tick(now=NOW))
    text = ctx.channel.texts()[0]
    assert "<@501>" in text          # team_players
    assert "<@502>" in text          # race role member
    assert "<@503>" not in text      # neither


def test_team_resolves_through_the_race_channel_when_state_has_no_team(clean_db):
    ctx = make_world(clean_db, [501], team_id=None, dyp_target=5)
    team = clean_db.one("teams", id=1)
    team.pop("war_channel_id", None)
    team["race_channel_id"] = CHANNEL
    add_member(ctx.guild, 501)
    run(RaceTracker(ctx.bot).tick(now=NOW))
    assert "<@501>" in ctx.channel.texts()[0]


def test_status_pending_uses_the_race_role(clean_db):
    ctx = make_world(clean_db, [501], dyp_target=5)
    clean_db.one("teams", id=1)["race_role_id"] = 77
    role = FakeRole(77, "Race Team")
    ctx.guild.roles.append(role)
    add_member(ctx.guild, 501)
    add_member(ctx.guild, 502, roles=[role])
    run(call(RaceTracker.race_group, RaceTracker(ctx.bot), ctx))
    _content, embed = ctx.sent[-1]
    fields = {field.name: field.value for field in embed.fields}
    pending = fields["DYP pending (2)"]
    assert "<@501>" in pending and "<@502>" in pending


# ---------------------------------------------- staff ping queue (v1.1)


def seed_queued_ping(db, discord_id, row_id=1, **overrides):
    row = {"id": row_id, "guild_id": GUILD, "channel_id": CHANNEL,
           "discord_id": discord_id, "kind": "dyp"}
    row.update(overrides)
    db.seed("race_pings", row)
    return row


def test_queued_ping_mentions_exactly_one_player_and_deletes_the_row(clean_db):
    ctx = make_world(clean_db, [501, 502], dyp_target=5, quiet_start_hour=8,
                     quiet_end_hour=23)
    add_member(ctx.guild, 501)
    add_member(ctx.guild, 502, roles=[FakeRole(11, "UTC+12")])  # asleep at noon
    clean_db.seed("race_ignores", {
        "guild_id": GUILD, "discord_id": 502,
        "until": (NOW + timedelta(hours=1)).isoformat()})
    clean_db.seed("race_ping_state", {
        "guild_id": GUILD, "channel_id": CHANNEL, "discord_id": 502,
        "node_key": "1.1", "ping_count": 1, "last_ping_at": NOW.isoformat()})
    seed_queued_ping(clean_db, 502)
    run(RaceTracker(ctx.bot).tick(now=NOW))
    texts = ctx.channel.texts()
    assert len(texts) == 1
    assert texts[0].count("<@") == 1
    assert "<@502>" in texts[0]
    assert clean_db.rows("race_pings") == []
    state = clean_db.one("race_ping_state", channel_id=CHANNEL, discord_id=502)
    assert state["node_key"] == "1.1" and state["ping_count"] == 2


def test_queued_pings_are_dropped_when_the_target_is_reached(clean_db):
    ctx = make_world(clean_db, [501], dyp_target=2, dyp_progress=2)
    add_member(ctx.guild, 501)
    seed_queued_ping(clean_db, 501)
    run(RaceTracker(ctx.bot).tick(now=NOW))
    assert ctx.channel.texts() == []
    assert clean_db.rows("race_pings") == []


def test_unusable_queued_pings_are_dropped_silently(clean_db):
    ctx = make_world(clean_db, [501, 504], dyp_target=5,
                     dyp_contributors=["501"])
    add_member(ctx.guild, 501)
    add_member(ctx.guild, 504, bot=True)
    seed_queued_ping(clean_db, 501, row_id=1)   # already a contributor
    seed_queued_ping(clean_db, 999, row_id=2)   # not in the guild
    seed_queued_ping(clean_db, 504, row_id=3)   # a bot
    run(RaceTracker(ctx.bot).tick(now=NOW))
    assert ctx.channel.texts() == []
    assert clean_db.rows("race_pings") == []


def test_players_pinged_inside_the_interval_are_skipped():
    rows = {7: {"ping_count": 1,
                "last_ping_at": (NOW - timedelta(minutes=5)).isoformat()},
            8: {"ping_count": 1,
                "last_ping_at": (NOW - timedelta(minutes=65)).isoformat()}}
    picks = select_candidates([(7, None), (8, None)], ping_rows=rows,
                              quiet_start=0, quiet_end=0, now=NOW,
                              cooldown_minutes=60)
    assert picks == [8]
    # A forced ping (cooldown 0) ignores the per-player cadence.
    assert select_candidates([(7, None)], ping_rows=rows, quiet_start=0,
                             quiet_end=0, now=NOW) == [7]


def test_premium_locked_server_drops_queued_pings_without_sending(clean_db):
    clean_db.one("guilds", guild_id=GUILD)["premium_status"] = "expired"
    ctx = make_world(clean_db, [501], dyp_target=5)
    add_member(ctx.guild, 501)
    seed_queued_ping(clean_db, 501)
    run(RaceTracker(ctx.bot).tick(now=NOW))
    assert ctx.channel.texts() == []
    assert clean_db.rows("race_pings") == []

# ------------------------------------------------- tenant boundary (v1.1 guard)


def test_channel_must_belong_to_the_state_guild():
    from cogs.race import channel_matches_guild

    guild = FakeGuild(GUILD)
    other = FakeGuild(200)
    assert channel_matches_guild(FakeChannel(CHANNEL, guild=guild), GUILD) is True
    assert channel_matches_guild(FakeChannel(20, guild=other), GUILD) is False
    assert channel_matches_guild(FakeChannel(30, guild=None), GUILD) is False
    assert channel_matches_guild(object(), GUILD) is False


def test_queued_pings_are_filtered_to_the_guild():
    from cogs.race import queued_for_guild

    rows = [
        {"id": 1, "guild_id": GUILD},
        {"id": 2, "guild_id": 200},
        {"id": 3},
        {"id": 4, "guild_id": str(GUILD)},
    ]
    assert [row["id"] for row in queued_for_guild(rows, GUILD)] == [1, 3, 4]
    assert queued_for_guild(None, GUILD) == []


def test_queued_pings_older_than_the_max_age_are_dropped():
    from datetime import timezone

    from cogs.race import is_stale_ping_request

    now = datetime(2026, 6, 1, 12, 0, tzinfo=timezone.utc)
    fresh = {"created_at": (now - timedelta(minutes=5)).isoformat()}
    stale = {"created_at": (now - timedelta(minutes=45)).isoformat()}
    assert is_stale_ping_request(fresh, now) is False
    assert is_stale_ping_request(stale, now) is True
    assert is_stale_ping_request({}, now) is False
    assert is_stale_ping_request({"created_at": "not-a-date"}, now) is False

