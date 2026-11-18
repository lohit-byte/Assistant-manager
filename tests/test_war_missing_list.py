"""Missing-list auto-sync, war-end warning forward and clean ping formatting.

The active war's missing list must contain every aliased player who has not yet
reported the required attacks, without staff adding them by hand. When the war
ends those aliases move to the persistent warning list (`warnings.status =
'pending'`), and staff issue the warning later from the dashboard.

Offline only: `FakeDB` stands in for Supabase, `make_ctx` for Discord.
"""

from datetime import datetime, timedelta, timezone

from fakes import FakeMember, make_ctx, run

from cogs.war import WarTracker, format_alias_lines, reconcile_missing
from test_bot import (
    CHANNEL,
    _maze_bot,
    seed_alias,
    seed_team,
    seed_team_player,
    seed_war,
    start_war,
    war_cog,
)

GUILD = 100
SAM = 200
BOB = 201


def _alias(discord_id, name):
    return {"discord_id": discord_id, "alias_name": name}


# ------------------------------------------------------------------ pure sync


def test_every_rostered_alias_that_has_not_reported_is_missing():
    missing = reconcile_missing(
        {"attack_counts": {}, "missing_list": []},
        [_alias(SAM, "sam"), _alias(BOB, "bob")],
        roster_ids={SAM, BOB},
        required=6,
    )

    assert [entry["name"] for entry in missing] == ["bob", "sam"], "sorted and complete"
    assert {entry["id"] for entry in missing} == {SAM, BOB}


def test_player_who_met_the_requirement_is_dropped_from_missing():
    missing = reconcile_missing(
        {"attack_counts": {"sam": 6, "bob": 3}, "missing_list": [
            {"name": "sam", "id": SAM}, {"name": "bob", "id": BOB}]},
        [_alias(SAM, "sam"), _alias(BOB, "bob")],
        roster_ids={SAM, BOB},
        required=6,
    )

    assert [entry["name"] for entry in missing] == ["bob"]


def test_partial_report_stays_missing_until_the_required_count():
    aliases = [_alias(SAM, "sam")]
    two = reconcile_missing(
        {"attack_counts": {"sam": 2}, "missing_list": []},
        aliases, roster_ids={SAM}, required=4,
    )
    four = reconcile_missing(
        {"attack_counts": {"sam": 4}, "missing_list": []},
        aliases, roster_ids={SAM}, required=4,
    )

    assert two == [{"name": "sam", "id": SAM}]
    assert four == []


def test_multiple_aliases_of_one_player_are_folded_into_one_entry():
    missing = reconcile_missing(
        {"attack_counts": {"s4m": 6}, "missing_list": []},
        [_alias(SAM, "sam"), _alias(SAM, "s4m")],
        roster_ids={SAM},
        required=6,
    )

    assert missing == [], "attacks reported under any alias count for the player"


def test_excused_player_is_not_missing_when_exemption_is_on():
    aliases = [_alias(SAM, "sam")]
    excused = [{"name": "sam", "id": SAM}]
    on = reconcile_missing(
        {"attack_counts": {}, "missing_list": [], "absent_list": excused},
        aliases, roster_ids={SAM}, required=6, exempt_absent=True,
    )
    off = reconcile_missing(
        {"attack_counts": {}, "missing_list": [], "absent_list": excused},
        aliases, roster_ids={SAM}, required=6, exempt_absent=False,
    )

    assert on == []
    assert off == [{"name": "sam", "id": SAM}]


def test_staff_removed_player_stays_out_of_the_auto_filled_list():
    missing = reconcile_missing(
        {"attack_counts": {}, "missing_list": [],
         "missing_excluded": [{"name": "bob", "id": BOB}]},
        [_alias(SAM, "sam"), _alias(BOB, "bob")],
        roster_ids={SAM, BOB},
        required=6,
    )

    assert [entry["name"] for entry in missing] == ["sam"]


def test_staff_removal_by_name_keeps_an_aliased_player_out():
    """The Discord/dashboard remove action stores a name, not always the id."""
    missing = reconcile_missing(
        {"attack_counts": {}, "missing_list": [],
         "missing_excluded": [{"name": "sam"}]},
        [_alias(SAM, "sam")],
        roster_ids={SAM},
        required=6,
    )

    assert missing == []


def test_without_a_roster_every_alias_in_the_server_is_tracked():
    missing = reconcile_missing(
        {"attack_counts": {}, "missing_list": []},
        [_alias(SAM, "sam"), _alias(BOB, "bob")],
        roster_ids=(),
        required=6,
    )

    assert [entry["name"] for entry in missing] == ["bob", "sam"]


def test_manual_name_only_entry_is_kept_while_still_short():
    missing = reconcile_missing(
        {"attack_counts": {"ghost": 2}, "missing_list": [{"name": "ghost"}]},
        [],
        roster_ids=(),
        required=6,
    )

    assert missing == [{"name": "ghost"}]


# --------------------------------------------------------------- sync writer


def test_war_start_with_a_team_seeds_the_whole_roster(clean_db):
    db = clean_db
    team_id = seed_team(db, war_channel_id=CHANNEL)
    seed_team_player(db, team_id, SAM, alias="sam")
    seed_team_player(db, team_id, BOB, alias="bob")
    ctx = make_ctx(channel_id=CHANNEL)

    start_war(war_cog(), ctx)

    row = db.one("wars", channel_id=CHANNEL)
    assert [entry["name"] for entry in row["missing_list"]] == ["bob", "sam"]


def test_war_start_without_any_team_seeds_every_server_alias(clean_db):
    """Legacy single-team servers never linked a team; their aliases are the roster."""
    db = clean_db
    seed_alias(db, SAM, "sam")
    seed_alias(db, BOB, "bob")
    ctx = make_ctx(channel_id=CHANNEL)

    start_war(war_cog(), ctx)

    row = db.one("wars", channel_id=CHANNEL)
    assert [entry["name"] for entry in row["missing_list"]] == ["bob", "sam"]


def test_war_start_with_teams_but_no_linked_channel_keeps_it_manual(clean_db):
    """Another team owns this channel setup; do not leak every alias into it."""
    db = clean_db
    seed_alias(db, SAM, "sam")
    seed_team(db, team_id=7, name="Other", war_channel_id=999)
    ctx = make_ctx(channel_id=CHANNEL)

    start_war(war_cog(), ctx)

    assert db.one("wars", channel_id=CHANNEL)["missing_list"] == []


def test_updater_sync_adds_a_late_roster_alias(clean_db):
    """A player added to the team mid-war must start being chased automatically."""
    db = clean_db
    team_id = seed_team(db, war_channel_id=CHANNEL)
    seed_team_player(db, team_id, SAM, alias="sam")
    war = seed_war(db, missing_list=[{"name": "sam", "id": SAM}],
                   attack_counts={})
    seed_team_player(db, team_id, BOB, alias="bob")
    tracker = war_cog()

    entries, _skipped, _team = run(
        tracker._sync_missing(GUILD, CHANNEL, war))

    row = db.one("wars", channel_id=CHANNEL)
    assert [entry["name"] for entry in entries] == ["bob", "sam"]
    assert [entry["name"] for entry in row["missing_list"]] == ["bob", "sam"]


def test_war_missing_remove_records_the_exclusion(clean_db):
    db = clean_db
    seed_alias(db, SAM, "sam")
    seed_war(db, missing_list=[{"name": "sam", "id": SAM}])
    ctx = make_ctx(channel_id=CHANNEL)

    run(war_cog().war_missing(ctx, "remove", "sam"))

    row = db.one("wars", channel_id=CHANNEL)
    assert row["missing_list"] == []
    assert [entry["name"] for entry in row["missing_excluded"]] == ["sam"]


def test_war_missing_add_clears_the_exclusion(clean_db):
    db = clean_db
    seed_alias(db, SAM, "sam")
    seed_war(db, missing_list=[], missing_excluded=[{"name": "sam"}])
    ctx = make_ctx(channel_id=CHANNEL)

    run(war_cog().war_missing(ctx, "add", "sam"))

    row = db.one("wars", channel_id=CHANNEL)
    assert [entry["name"] for entry in row["missing_list"]] == ["sam"]
    assert row["missing_excluded"] == []


# ------------------------------------------------------- war-end forward


def test_war_end_forwards_missing_aliases_to_the_pending_warning_list(clean_db):
    db = clean_db
    seed_alias(db, SAM, "sam")
    start = datetime.now(timezone.utc) - timedelta(hours=49)
    seed_war(db, war_start=start.isoformat(), phase="attack",
             missing_list=[{"name": "sam", "id": SAM}],
             attack_counts={"sam": 2})
    ctx = make_ctx(channel_id=CHANNEL)
    tracker = war_cog()

    assert run(tracker.finish_war(CHANNEL, ctx.channel)) is True

    rows = db.rows("warnings")
    assert len(rows) == 1
    row = rows[0]
    assert row["status"] == "pending"
    assert row["source"] == "war_end"
    assert row["discord_id"] == SAM
    assert row["channel_id"] == CHANNEL
    assert row["alias_name"] == "sam"
    assert row["attacks"] == 2
    assert row["required"] == 6
    assert row["war_start"] == start.isoformat()
    assert "war ended" in row["reason"].lower()


def test_war_end_forward_is_idempotent(clean_db):
    db = clean_db
    seed_alias(db, SAM, "sam")
    start = datetime.now(timezone.utc) - timedelta(hours=49)
    seed_war(db, war_start=start.isoformat(), phase="attack",
             missing_list=[{"name": "sam", "id": SAM}], attack_counts={})
    ctx = make_ctx(channel_id=CHANNEL)
    tracker = war_cog()

    run(tracker.finish_war(CHANNEL, ctx.channel))
    run(tracker.finish_war(CHANNEL, ctx.channel))

    assert len(db.rows("warnings")) == 1, "one warning-list row per player per war"


def test_war_end_resolves_the_id_from_the_alias_table(clean_db):
    db = clean_db
    seed_alias(db, SAM, "sam")
    start = datetime.now(timezone.utc) - timedelta(hours=49)
    seed_war(db, war_start=start.isoformat(), phase="attack",
             missing_list=[{"name": "sam"}], attack_counts={})
    ctx = make_ctx(channel_id=CHANNEL)

    run(war_cog().finish_war(CHANNEL, ctx.channel))

    assert db.rows("warnings")[0]["discord_id"] == SAM


def test_war_end_skips_a_name_with_no_alias(clean_db):
    db = clean_db
    start = datetime.now(timezone.utc) - timedelta(hours=49)
    seed_war(db, war_start=start.isoformat(), phase="attack",
             missing_list=[{"name": "ghost"}], attack_counts={})
    ctx = make_ctx(channel_id=CHANNEL)

    assert run(war_cog().finish_war(CHANNEL, ctx.channel)) is True
    assert db.rows("warnings") == []
    assert db.one("wars", channel_id=CHANNEL)["is_active"] is False


# ------------------------------------------------- post-war warning ping


def _seed_ended_war_with_ping(db, *, ended_hours=2):
    start = datetime.now(timezone.utc) - timedelta(hours=48 + ended_hours)
    db.seed("users", {"discord_id": SAM})
    seed_war(db, war_start=start.isoformat(), phase="ended", is_active=False,
             missing_list=[], attack_counts={})
    db.seed("war_pings", {
        "id": 1, "guild_id": GUILD, "channel_id": CHANNEL, "discord_id": SAM,
        "alias_name": "sam", "attacks": 2, "required": 6,
        "reason": "Missed 2/6 attacks", "war_start": start.isoformat(),
        "created_at": datetime.now(timezone.utc).isoformat(),
    })
    return start


def test_warning_ping_posts_after_the_war_has_ended(clean_db):
    db = clean_db
    _seed_ended_war_with_ping(db)
    ctx = make_ctx(channel_id=CHANNEL)

    run(WarTracker(ctx.bot)._drain_warning_pings())

    assert len(ctx.channel.sent_messages) == 1, "an ended war must still warn"
    content = ctx.channel.last_text()
    assert f"<@{SAM}>" in content
    assert "2/6" in content
    assert "war has ended" in content.lower()
    assert "@here" not in content
    assert db.rows("war_pings") == []


def test_active_war_warning_ping_keeps_its_countdown_wording(clean_db):
    db = clean_db
    db.seed("users", {"discord_id": SAM})
    start = datetime.now(timezone.utc) - timedelta(hours=30)
    seed_war(db, war_start=start.isoformat(), missing_list=[], attack_counts={})
    db.seed("war_pings", {
        "id": 1, "guild_id": GUILD, "channel_id": CHANNEL, "discord_id": SAM,
        "alias_name": "sam", "attacks": 2, "required": 6,
        "war_start": start.isoformat(),
        "created_at": datetime.now(timezone.utc).isoformat(),
    })
    ctx = make_ctx(channel_id=CHANNEL)

    run(WarTracker(ctx.bot)._drain_warning_pings())

    content = ctx.channel.last_text()
    assert "<t:" in content and ":R> left" in content
    assert "war has ended" not in content.lower()


# --------------------------------------------------------- clean formatting


def test_alias_lines_are_sorted_one_per_line_and_capped():
    entries = [{"name": name} for name in ("zoe", "adam", "mia", "bob")]
    text, shown = format_alias_lines(entries, limit=1000)

    lines = text.splitlines()
    assert [line.lstrip("• ").strip() for line in lines] == ["adam", "bob", "mia", "zoe"]
    assert shown == 4

    capped, shown = format_alias_lines(
        [{"name": f"p{i:02d}"} for i in range(30)], limit=80)
    assert shown < 30
    assert "…and" in capped
    assert len(capped) <= 80


def test_attack_reminder_lists_sorted_aliases_one_per_line(clean_db):
    db = clean_db
    seed_alias(db, SAM, "sam")
    seed_alias(db, BOB, "bob")
    start = datetime.now(timezone.utc) - timedelta(hours=36)
    war = seed_war(
        db, war_start=start.isoformat(),
        missing_list=[{"name": "sam", "id": SAM}, {"name": "bob", "id": BOB}],
        attack_counts={})
    _bot, guild, channel = _maze_bot()
    guild.members.append(FakeMember(SAM, "Sam", guild=guild))
    guild.members.append(FakeMember(BOB, "Bob", guild=guild))
    tracker = war_cog()

    run(tracker.send_reminder(channel, war, start, "hours_6", "6h warning"))

    content = channel.last_text()
    assert "• bob" in content and "• sam" in content
    assert content.index("• bob") < content.index("• sam"), "sorted, not insertion order"
    assert "sam, bob" not in content, "a long alias list must not be one paragraph"


def test_attack_reminder_skips_a_stale_entry_for_a_player_who_reported(clean_db):
    """A stale/combined missing entry must not ping a player who already met the count."""
    db = clean_db
    seed_alias(db, SAM, "fbw sam")
    db.seed("aliases", {"guild_id": GUILD, "discord_id": SAM, "alias_name": "sam"})
    start = datetime.now(timezone.utc) - timedelta(hours=36)
    war = seed_war(db, war_start=start.isoformat(),
                   missing_list=[{"name": "fbw sam, sam", "id": SAM}],
                   attack_counts={"sam": 6})
    _bot, guild, channel = _maze_bot()
    guild.members.append(FakeMember(SAM, "Sam", guild=guild))

    run(war_cog().send_reminder(channel, war, start, "hours_6", "6h warning"))

    content = channel.last_text()
    assert "<@200>" not in content, "finished players are never pinged"
    assert "fbw sam" not in content
    _content, embed = channel.messages[-1]
    assert "Still to attack:** 0 players" in (embed.description or "")


def test_attack_announcement_skips_a_stale_entry_for_a_player_who_reported(clean_db):
    db = clean_db
    seed_alias(db, SAM, "fbw sam")
    db.seed("aliases", {"guild_id": GUILD, "discord_id": SAM, "alias_name": "sam"})
    start = datetime.now(timezone.utc) - timedelta(hours=25)
    war = seed_war(db, war_start=start.isoformat(),
                   missing_list=[{"name": "fbw sam, sam", "id": SAM}],
                   attack_counts={"sam": 6})
    _bot, guild, channel = _maze_bot()
    guild.members.append(FakeMember(SAM, "Sam", guild=guild))

    run(war_cog().announce_attack(channel, start, war))

    content = channel.last_text()
    assert "fbw sam" not in content
    assert "<@200>" not in content


def test_attack_announcement_lists_sorted_aliases(clean_db):
    db = clean_db
    now = datetime.now(timezone.utc)
    start = now - timedelta(hours=36)
    seed_war(db, war_start=start.isoformat(),
             missing_list=[{"name": "sam"}, {"name": "bob"}])
    _bot, _guild, channel = _maze_bot()

    run(war_cog().announce_attack(channel, start, {"missing_list": [
        {"name": "sam"}, {"name": "bob"}], "guild_id": GUILD}))

    content = channel.last_text()
    assert content.index("• bob") < content.index("• sam")
