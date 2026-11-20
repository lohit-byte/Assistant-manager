"""Missing-list auto-sync, war-end warning forward and clean ping formatting.

The active war's missing list must contain every aliased player who has not yet
reported the required attacks, without staff adding them by hand. When the war
ends those aliases move to the persistent warning list (`warnings.status =
'pending'`), and staff issue the warning later from the dashboard.

Offline only: `FakeDB` stands in for Supabase, `make_ctx` for Discord.
"""

from datetime import datetime, timedelta, timezone

from fakes import (
    FakeBot,
    FakeChannel,
    FakeGuild,
    FakeInteraction,
    FakeMember,
    FakeMessage,
    make_ctx,
    run,
)

from cogs.war import (
    MISSING_WINDOW,
    WarTracker,
    format_alias_lines,
    missing_window_open,
    missing_window_starts,
    reconcile_missing,
)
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


def test_entry_of_a_deleted_alias_is_dropped_from_the_missing_list():
    """Deleting an alias (or removing a player from the team) stops the chase.

    Direct edits in the Supabase table editor bypass the dashboard's rename
    migration, so the war row still holds the old entry. The alias table is the
    membership source: an entry whose Discord id owns no alias row any more must
    not be pinged or forwarded to the warning list.
    """
    gone = 299
    missing = reconcile_missing(
        {"attack_counts": {}, "missing_list": [{"name": "gone", "id": gone}]},
        [_alias(SAM, "sam")],
        roster_ids={SAM},
        required=6,
    )

    assert missing == [{"name": "sam", "id": SAM}]


def test_renamed_alias_keeps_the_attack_count_and_shows_the_new_name():
    """A rename made straight in Supabase must not lose the player's credit."""
    war = {
        "attack_counts": {"old sam": 6},
        "missing_list": [{"name": "old sam", "id": SAM}],
    }

    assert reconcile_missing(
        war, [_alias(SAM, "sam")], roster_ids={SAM}, required=6) == []


def test_renamed_alias_entry_is_relabelled_to_the_current_alias():
    war = {
        "attack_counts": {"old sam": 2},
        "missing_list": [{"name": "old sam", "id": SAM}],
    }

    assert reconcile_missing(
        war, [_alias(SAM, "sam")], roster_ids={SAM}, required=6) == [
            {"name": "sam", "id": SAM}]



def test_missing_list_keeps_its_ids_when_the_alias_read_is_unavailable():
    """Fail safe: an unreadable alias universe must not rewrite the war row.

    Otherwise the ids are stripped once, and the recovered pass re-adds the
    player beside a permanent name-only legacy row.
    """
    war = {"attack_counts": {}, "missing_list": [{"name": "sam", "id": SAM}]}

    first = reconcile_missing(war, [], roster_ids=(), required=6)
    recovered = reconcile_missing(
        {**war, "missing_list": first}, [_alias(SAM, "sam")],
        roster_ids=(), required=6)

    assert first == [{"name": "sam", "id": SAM}], "ids survive an outage"
    assert recovered == [{"name": "sam", "id": SAM}], "no duplicate legacy row"


def test_stale_label_matching_another_players_alias_is_relabelled_to_ours():
    other = 298
    war = {"attack_counts": {}, "missing_list": [{"name": "sam", "id": SAM}]}

    missing = reconcile_missing(
        war, [_alias(other, "sam"), _alias(SAM, "bob")],
        roster_ids={SAM, other}, required=6)

    assert [entry for entry in missing if entry.get("id") == SAM] == [
        {"name": "bob", "id": SAM}]


def test_sync_folds_a_renamed_alias_count_onto_the_current_name(clean_db):
    """A direct rename leaves the count under the old label; the bot folds it."""
    db = clean_db
    seed_alias(db, SAM, "sam")
    war = seed_war(db, missing_list=[{"name": "old sam", "id": SAM}],
                   attack_counts={"old sam": 3})
    tracker = war_cog()

    entries, _skipped, _team = run(tracker._sync_missing(GUILD, CHANNEL, war))

    row = db.one("wars", channel_id=CHANNEL)
    assert [entry["name"] for entry in entries] == ["sam"]
    assert row["attack_counts"] == {"sam": 3}
    assert [entry["name"] for entry in row["missing_list"]] == ["sam"]


def test_sync_leaves_an_unlinked_team_channel_alone(clean_db):
    """No alias universe for this channel: never prune the stored ids."""
    db = clean_db
    seed_team(db, team_id=7, name="Other", war_channel_id=999)
    war = seed_war(db, missing_list=[{"name": "sam", "id": SAM}])
    tracker = war_cog()

    entries, _skipped, _team = run(tracker._sync_missing(GUILD, CHANNEL, war))

    assert entries == [{"name": "sam", "id": SAM}]
    assert db.one("wars", channel_id=CHANNEL)["missing_list"] == [
        {"name": "sam", "id": SAM}]


# --------------------------------------------------------------- sync writer


def test_war_start_with_a_team_keeps_the_missing_list_silent(clean_db):
    """The list only fills in the last 12h, so a fresh war starts empty."""
    db = clean_db
    team_id = seed_team(db, war_channel_id=CHANNEL)
    seed_team_player(db, team_id, SAM, alias="sam")
    seed_team_player(db, team_id, BOB, alias="bob")
    ctx = make_ctx(channel_id=CHANNEL)

    start_war(war_cog(), ctx)

    row = db.one("wars", channel_id=CHANNEL)
    assert row["missing_list"] == []


def test_war_start_without_any_team_keeps_the_missing_list_silent(clean_db):
    """Legacy single-team servers never linked a team; the list still opens at 36h."""
    db = clean_db
    seed_alias(db, SAM, "sam")
    seed_alias(db, BOB, "bob")
    ctx = make_ctx(channel_id=CHANNEL)

    start_war(war_cog(), ctx)

    row = db.one("wars", channel_id=CHANNEL)
    assert row["missing_list"] == []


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


def test_war_end_lead_ping_is_sent_before_the_warning_forward(clean_db, monkeypatch):
    """The lead ping must land first; only then do misses become warnings."""
    db = clean_db
    seed_alias(db, SAM, "sam")
    start = datetime.now(timezone.utc) - timedelta(hours=49)
    seed_war(db, war_start=start.isoformat(), phase="attack",
             missing_list=[{"name": "sam", "id": SAM}], attack_counts={"sam": 2})
    ctx = make_ctx(channel_id=CHANNEL)
    tracker = war_cog()
    order = []

    async def fake_ping(channel, embed, war=None):
        order.append("lead_ping")
        return None

    async def fake_forward(war, missing, prior_entries=()):
        order.append("warning_forward")
        return 0

    monkeypatch.setattr(tracker, "_send_staff_ping", fake_ping)
    monkeypatch.setattr(tracker, "_forward_missing_to_warnings", fake_forward)

    assert run(tracker.finish_war(CHANNEL, ctx.channel)) is True
    assert order == ["lead_ping", "warning_forward"]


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


def test_war_end_skips_players_whose_alias_was_deleted(clean_db):
    """Old players removed from the aliases table must not reach the warning list."""
    db = clean_db
    gone = 299
    start = datetime.now(timezone.utc) - timedelta(hours=49)
    seed_war(db, war_start=start.isoformat(), phase="attack",
             missing_list=[{"name": "gone", "id": gone},
                           {"name": "sam", "id": SAM}],
             attack_counts={})
    seed_alias(db, SAM, "sam")
    ctx = make_ctx(channel_id=CHANNEL)

    assert run(war_cog().finish_war(CHANNEL, ctx.channel)) is True

    rows = db.rows("warnings")
    assert [row["discord_id"] for row in rows] == [SAM]
    assert [entry["name"] for entry in
            db.one("wars", channel_id=CHANNEL)["missing_list"]] == ["sam"]


def test_war_end_does_not_warn_a_renamed_player_who_already_attacked(clean_db):
    """A direct rename leaves the count under the old label; it still counts."""
    db = clean_db
    start = datetime.now(timezone.utc) - timedelta(hours=49)
    seed_war(db, war_start=start.isoformat(), phase="attack",
             missing_list=[{"name": "old sam", "id": SAM}],
             attack_counts={"old sam": 6})
    seed_alias(db, SAM, "sam")
    ctx = make_ctx(channel_id=CHANNEL)

    run(war_cog().finish_war(CHANNEL, ctx.channel))

    assert db.rows("warnings") == []
    assert db.one("wars", channel_id=CHANNEL)["missing_list"] == []


def test_war_end_warning_shows_the_current_alias_after_a_rename(clean_db):
    db = clean_db
    start = datetime.now(timezone.utc) - timedelta(hours=49)
    seed_war(db, war_start=start.isoformat(), phase="attack",
             missing_list=[{"name": "old sam", "id": SAM}],
             attack_counts={})
    seed_alias(db, SAM, "sam")
    ctx = make_ctx(channel_id=CHANNEL)

    run(war_cog().finish_war(CHANNEL, ctx.channel))

    row = db.rows("warnings")[0]
    assert row["alias_name"] == "sam"
    assert row["attacks"] == 0


def test_war_end_warning_keeps_attacks_logged_under_the_old_alias(clean_db):
    db = clean_db
    start = datetime.now(timezone.utc) - timedelta(hours=49)
    seed_war(db, war_start=start.isoformat(), phase="attack",
             missing_list=[{"name": "old sam", "id": SAM}],
             attack_counts={"old sam": 2})
    seed_alias(db, SAM, "sam")
    ctx = make_ctx(channel_id=CHANNEL)

    run(war_cog().finish_war(CHANNEL, ctx.channel))

    row = db.rows("warnings")[0]
    assert row["alias_name"] == "sam"
    assert row["attacks"] == 2
    assert "Missed 2/6" in row["reason"]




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


def test_attack_reminder_refreshes_the_missing_list_inside_the_window(clean_db):
    """The 12h ping must not trust a stale empty row when the window is open."""
    db = clean_db
    team_id = seed_team(db, war_channel_id=CHANNEL)
    seed_team_player(db, team_id, SAM, alias="sam")
    seed_team_player(db, team_id, BOB, alias="bob")
    start = datetime.now(timezone.utc) - timedelta(hours=36)
    war = seed_war(db, war_start=start.isoformat(), missing_list=[],
                   attack_counts={})
    _bot, guild, channel = _maze_bot()
    guild.members.append(FakeMember(SAM, "Sam", guild=guild))
    guild.members.append(FakeMember(BOB, "Bob", guild=guild))

    run(war_cog().send_reminder(channel, dict(war), start, "hours_12",
                                "12h warning"))

    content = channel.last_text()
    assert "<@200>" in content and "<@201>" in content, (
        f"the 12h reminder must name the players who still owe attacks: {content!r}")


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


def test_attack_reminder_skips_a_player_whose_alias_was_deleted(clean_db):
    """A player removed from the aliases table is off the team: never pinged."""
    db = clean_db
    gone = 299
    seed_alias(db, SAM, "sam")
    start = datetime.now(timezone.utc) - timedelta(hours=36)
    war = seed_war(db, war_start=start.isoformat(),
                   missing_list=[{"name": "gone", "id": gone}],
                   attack_counts={})
    _bot, guild, channel = _maze_bot()
    guild.members.append(FakeMember(gone, "Gone", guild=guild))

    guild.members.append(FakeMember(SAM, "Sam", guild=guild))

    run(war_cog().send_reminder(channel, war, start, "hours_6", "6h warning"))

    content = channel.last_text()
    assert f"<@{gone}>" not in content
    assert "gone" not in content
    assert f"<@{SAM}>" in content, "the current alias row is chased instead"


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

def test_attack_button_does_not_double_count_after_a_direct_rename(clean_db):
    """Old label + new label must still total the real attacks, once."""
    db = clean_db
    # Directly renamed in Supabase: only the new alias row exists, while the war
    # row still holds the old label and count.
    seed_alias(db, SAM, "sam")
    seed_war(db, missing_list=[{"name": "old sam", "id": SAM}],
             attack_counts={"old sam": 3})
    guild = FakeGuild(GUILD, me=FakeMember(999, "Bot", administrator=False))
    channel = guild.add_channel(FakeChannel(CHANNEL, guild=guild))
    user = FakeMember(SAM, "Sam", administrator=False, guild=guild)
    interaction = FakeInteraction(user=user, guild=guild, channel=channel)

    run(war_cog()._handle_attack_press(interaction))

    war = db.one("wars", channel_id=CHANNEL)
    assert war["attack_counts"] == {"sam": 6}, f"not folded: {war['attack_counts']}"
    assert war["missing_list"] == []
    assert db.rows("war_logs")[-1]["attacks"] == 3, "only the 3 new attacks logged"
    assert any("6/6" in text for text in interaction.texts)



# ------------------------------------------------------- missing window


def _war_started_hours_ago(db, hours, **overrides):
    start = datetime.now(timezone.utc) - timedelta(hours=hours)
    return seed_war(db, war_start=start.isoformat(), **overrides)


def test_missing_window_helpers_mark_the_last_12h():
    start = datetime(2026, 1, 1, tzinfo=timezone.utc)

    assert MISSING_WINDOW == timedelta(hours=12)
    assert missing_window_starts(start) == start + timedelta(hours=36)
    assert not missing_window_open(start, start + timedelta(hours=35, minutes=59))
    assert missing_window_open(start, start + timedelta(hours=36))
    assert missing_window_open(start, start + timedelta(hours=47, minutes=59))
    assert not missing_window_open(start, start + timedelta(hours=48))


def test_sync_is_silent_during_defence_and_clears_stale_rows(clean_db):
    """Defence + the first 12h of attack: persisted empty, never auto-filled."""
    db = clean_db
    seed_alias(db, SAM, "sam")
    war = _war_started_hours_ago(
        db, 10, phase="defence", missing_list=[{"name": "sam", "id": SAM}])

    entries, _skipped, _team = run(war_cog()._sync_missing(GUILD, CHANNEL, war))

    assert entries == []
    assert db.one("wars", channel_id=CHANNEL)["missing_list"] == []


def test_sync_in_the_last_12h_lists_every_non_reporter(clean_db):
    db = clean_db
    seed_alias(db, SAM, "sam")
    seed_alias(db, BOB, "bob")
    war = _war_started_hours_ago(db, 37, missing_list=[], attack_counts={})

    entries, _skipped, _team = run(war_cog()._sync_missing(GUILD, CHANNEL, war))

    assert [entry["name"] for entry in entries] == ["bob", "sam"]
    assert {int(entry["id"]) for entry in entries} == {SAM, BOB}
    assert [entry["name"] for entry in
            db.one("wars", channel_id=CHANNEL)["missing_list"]] == ["bob", "sam"]


def test_reporting_in_the_window_drops_the_player_immediately(clean_db):
    db = clean_db
    seed_alias(db, 900, "sam")
    _war_started_hours_ago(
        db, 37, missing_list=[{"name": "sam", "id": 900}], attack_counts={})
    ctx = make_ctx(channel_id=CHANNEL, author_id=900, display_name="Sam")
    message = FakeMessage(content="attacks done 6", author=ctx.author,
                          guild=ctx.guild, channel=ctx.channel)

    run(war_cog().on_message(message))

    row = db.one("wars", channel_id=CHANNEL)
    assert row["attack_counts"] == {"sam": 6}
    assert row["missing_list"] == [], "the reporter is dropped at once"


def test_downward_report_outside_the_window_does_not_re_add(clean_db):
    """A correction before the window must leave the silent list empty."""
    db = clean_db
    seed_alias(db, 900, "sam")
    _war_started_hours_ago(
        db, 30, phase="attack", missing_list=[], attack_counts={"sam": 6})
    ctx = make_ctx(channel_id=CHANNEL, author_id=900, display_name="Sam")
    message = FakeMessage(content="2 attacks done", author=ctx.author,
                          guild=ctx.guild, channel=ctx.channel)

    run(war_cog().on_message(message))

    row = db.one("wars", channel_id=CHANNEL)
    assert row["attack_counts"] == {"sam": 2}
    assert row["missing_list"] == []


def test_active_absence_is_excused(clean_db):
    db = clean_db
    now = datetime.now(timezone.utc)
    seed_alias(db, SAM, "sam")
    absent = {"name": "sam", "id": SAM,
              "start": (now - timedelta(hours=1)).isoformat(),
              "end": (now + timedelta(hours=1)).isoformat()}
    war = _war_started_hours_ago(db, 37, absent_list=[absent], missing_list=[])

    entries, _skipped, _team = run(war_cog()._sync_missing(GUILD, CHANNEL, war))

    assert entries == []
    assert [entry["name"] for entry in
            db.one("wars", channel_id=CHANNEL)["absent_list"]] == ["sam"]


def test_expired_absence_is_pruned_and_the_player_is_chased_again(clean_db):
    db = clean_db
    now = datetime.now(timezone.utc)
    seed_alias(db, SAM, "sam")
    ended = {"name": "sam", "id": SAM,
             "start": (now - timedelta(hours=5)).isoformat(),
             "end": (now - timedelta(hours=1)).isoformat()}
    war = _war_started_hours_ago(db, 37, absent_list=[ended], missing_list=[])

    entries, _skipped, _team = run(war_cog()._sync_missing(GUILD, CHANNEL, war))

    assert [entry["name"] for entry in entries] == ["sam"]
    row = db.one("wars", channel_id=CHANNEL)
    assert row["absent_list"] == [], "the ended absence is pruned and persisted"


def test_missing_commands_before_the_window_do_not_mutate(clean_db):
    db = clean_db
    seed_alias(db, SAM, "sam")
    _war_started_hours_ago(
        db, 10, phase="defence", missing_list=[{"name": "sam", "id": SAM}])
    ctx = make_ctx(channel_id=CHANNEL)
    tracker = war_cog()

    run(tracker.war_missing(ctx, "list", None))
    run(tracker.war_missing(ctx, "remove", "sam"))
    run(tracker.war_missing(ctx, "add", "sam"))

    text = "\n".join(ctx.texts)
    assert "starts in" in text.lower()
    assert "last 12h" in text.lower()
    assert [entry["name"] for entry in
            db.one("wars", channel_id=CHANNEL)["missing_list"]] == ["sam"], \
        "the list is not mutated before the window"


def test_board_hides_the_missing_field_before_the_window(clean_db):
    now = datetime.now(timezone.utc)
    war = {
        "channel_id": CHANNEL, "guild_id": GUILD, "is_active": True,
        "war_start": (now - timedelta(hours=10)).isoformat(),
        "phase": "defence", "missing_list": [{"name": "sam"}],
        "absent_list": [], "sent_pings": [],
    }
    embed = war_cog().build_embed(
        war, channel=FakeChannel(CHANNEL, name="team-a"))

    fields = {field.name: field.value for field in embed.fields}
    assert not any(name.startswith("⚠️ Missing") for name in fields)
    assert "Missing list starts in" in (embed.description or "")


def test_war_end_force_recomputes_the_final_list_and_forwards_warnings(clean_db):
    """The war-end warning still sees the final list, even though the window shut."""
    db = clean_db
    seed_alias(db, SAM, "sam")
    start = datetime.now(timezone.utc) - timedelta(hours=49)
    seed_war(db, war_start=start.isoformat(), phase="attack",
             missing_list=[], attack_counts={})
    ctx = make_ctx(channel_id=CHANNEL)

    assert run(war_cog().finish_war(CHANNEL, ctx.channel)) is True

    row = db.one("wars", channel_id=CHANNEL)
    assert [entry["name"] for entry in row["missing_list"]] == ["sam"]
    warnings = db.rows("warnings")
    assert [w["discord_id"] for w in warnings] == [SAM]
    assert warnings[0]["status"] == "pending"


def test_absent_list_command_shows_the_absence_period(clean_db):
    db = clean_db
    now = datetime.now(timezone.utc)
    seed_alias(db, SAM, "sam")
    absent = {"name": "sam", "id": SAM,
              "start": (now - timedelta(hours=2)).isoformat(),
              "end": (now + timedelta(hours=2)).isoformat()}
    _war_started_hours_ago(db, 37, absent_list=[absent])
    ctx = make_ctx(channel_id=CHANNEL)

    run(war_cog().war_absent(ctx, "list", None))

    text = "\n".join(ctx.texts)
    assert "sam" in text
    assert "→" in text and "UTC" in text, "the excused entry shows its period"


def test_future_absence_is_kept_but_does_not_excuse_yet(clean_db):
    """A dated absence that has not started is not pruned by the sync."""
    db = clean_db
    now = datetime.now(timezone.utc)
    seed_alias(db, SAM, "sam")
    future = {"name": "sam", "id": SAM,
              "start": (now + timedelta(hours=2)).isoformat(),
              "end": (now + timedelta(hours=4)).isoformat()}
    war = _war_started_hours_ago(db, 37, absent_list=[future], missing_list=[])

    entries, _skipped, _team = run(war_cog()._sync_missing(GUILD, CHANNEL, war))

    assert [entry["name"] for entry in entries] == ["sam"]
    row = db.one("wars", channel_id=CHANNEL)
    assert [entry["name"] for entry in row["absent_list"]] == ["sam"]
    assert row["absent_list"][0]["start"] == future["start"]
