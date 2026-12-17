"""War lifecycle tests: starting the next war vs. re-basing the current one.

A wars row can be left ``is_active=True`` when the bot was offline at the end
of its 48h timeline. Starting the next war then must not re-base that finished
war: the old missing list is announced and persisted, and a brand new war
starts with a fresh timer and roster-seeded missing list.
"""

from datetime import datetime, timezone, timedelta

from fakes import make_ctx

from test_bot import (
    CHANNEL,
    _war_started_fields,
    seed_team,
    seed_team_player,
    seed_war,
    start_war,
    war_cog,
)

END_TITLE = "The War Has Ended!"


def seed_roster(db):
    """Team on this channel with two alias-holding players (sam, bob)."""
    team_id = seed_team(db, war_channel_id=CHANNEL)
    seed_team_player(db, team_id, 200, alias="sam")
    seed_team_player(db, team_id, 201, alias="bob")
    return team_id


def _end_announcements(channel):
    return [
        embed for content, embed in channel.messages
        if embed is not None and END_TITLE in str(getattr(embed, "title", ""))
    ]


def _missing_names(row):
    return [entry["name"] for entry in row["missing_list"]]


def test_start_after_a_stale_ended_war_announces_it_then_starts_fresh(clean_db):
    """Offline at the 48h mark: the stale active row is closed, then reset."""
    db = clean_db
    seed_roster(db)
    now = datetime.now(timezone.utc)
    old_start = now - timedelta(hours=50)
    seed_war(db, war_start=old_start.isoformat(), phase="attack",
             missing_list=[{"name": "ghost"}], attack_counts={"ghost": 2})
    ctx = make_ctx(channel_id=CHANNEL)

    # defence ends 24h -> the new war starts exactly now.
    start_war(war_cog(), ctx, phase="defence", time_left="24h")

    # The finished war's missing list was reported before the reset.
    announcements = _end_announcements(ctx.channel)
    assert announcements, "the ended war was never announced"
    assert "ghost" in announcements[0].description

    row = db.one("wars", channel_id=CHANNEL)
    assert row["is_active"] is True
    assert _missing_names(row) == [], "a fresh war starts with a silent missing list"
    assert "ghost" not in _missing_names(row)
    assert row["attack_counts"] == {}
    new_start = datetime.fromisoformat(row["war_start"])
    assert abs((new_start - now).total_seconds()) < 120
    # The fresh-war embed is still sent.
    assert "Missing list" in _war_started_fields(ctx)


def test_rebasing_a_truly_active_war_keeps_reports_and_missing_entries(clean_db):
    """Mid-war re-issue must keep everything players already reported."""
    db = clean_db
    seed_roster(db)
    now = datetime.now(timezone.utc)
    seed_war(db, war_start=(now - timedelta(hours=1)).isoformat(), phase="defence",
             missing_list=[{"name": "bob", "id": 201}], attack_counts={"sam": 6})
    ctx = make_ctx(channel_id=CHANNEL)

    start_war(war_cog(), ctx, phase="attack", time_left="10h")

    row = db.one("wars", channel_id=CHANNEL)
    assert row["missing_list"] == [{"name": "bob", "id": 201}]
    assert row["attack_counts"] == {"sam": 6}
    assert not _end_announcements(ctx.channel)


def test_start_after_a_properly_finished_war_resets_the_missing_list(clean_db):
    """A closed war (is_active=False) is not re-announced; the new one starts empty."""
    db = clean_db
    seed_roster(db)
    now = datetime.now(timezone.utc)
    seed_war(db, war_start=(now - timedelta(hours=60)).isoformat(), phase="ended",
             is_active=False, missing_list=[{"name": "ghost"}],
             attack_counts={"ghost": 3})
    ctx = make_ctx(channel_id=CHANNEL)

    start_war(war_cog(), ctx, phase="defence", time_left="24h")

    row = db.one("wars", channel_id=CHANNEL)
    assert row["is_active"] is True
    assert row["phase"] == "defence"
    assert _missing_names(row) == [], "fresh wars never seed the roster"
    assert row["attack_counts"] == {}
    assert not _end_announcements(ctx.channel)
    new_start = datetime.fromisoformat(row["war_start"])
    assert abs((new_start - now).total_seconds()) < 120


def test_a_failed_finish_reports_the_error_and_leaves_the_stale_row(clean_db):
    """A transient DB error must not overwrite the old row with a new war."""
    db = clean_db
    seed_roster(db)
    now = datetime.now(timezone.utc)
    old_start = (now - timedelta(hours=50)).isoformat()
    seed_war(db, war_start=old_start, phase="attack",
             missing_list=[{"name": "ghost"}], attack_counts={"ghost": 2})
    ctx = make_ctx(channel_id=CHANNEL)
    cog = war_cog()

    async def _finish_fails(*_args, **_kwargs):
        return False

    cog.finish_war = _finish_fails

    start_war(cog, ctx, phase="defence", time_left="24h")

    row = db.one("wars", channel_id=CHANNEL)
    assert row["is_active"] is True
    assert row["war_start"] == old_start
    assert row["missing_list"] == [{"name": "ghost"}]
    assert row["attack_counts"] == {"ghost": 2}
    assert any("Could not close the previous war" in text for text in ctx.texts)


def test_a_fresh_war_carries_forward_unfinished_dated_absences(clean_db):
    """A leave that spans a war boundary (or was posted between wars) survives."""
    db = clean_db
    seed_roster(db)
    now = datetime.now(timezone.utc)
    started = (now - timedelta(hours=1)).isoformat()
    finished = (now - timedelta(days=2)).isoformat()
    seed_war(
        db,
        war_start=(now - timedelta(hours=60)).isoformat(),
        phase="ended",
        is_active=False,
        absent_list=[
            {"name": "sam", "id": 200, "start": started,
             "end": (now + timedelta(days=2)).isoformat(), "message_id": 77},
            {"name": "bob", "id": 201, "start": finished,
             "end": (now - timedelta(days=1)).isoformat(), "message_id": 78},
            {"name": "cara", "id": 202},  # manual, undated: not carried
        ],
    )
    ctx = make_ctx(channel_id=CHANNEL)

    start_war(war_cog(), ctx, phase="defence", time_left="24h")

    row = db.one("wars", channel_id=CHANNEL)
    entries = {entry["name"]: entry for entry in row["absent_list"]}
    assert set(entries) == {"sam"}, "only the unfinished dated leave is carried"
    assert entries["sam"]["message_id"] == 77
    assert entries["sam"]["start"] == started
