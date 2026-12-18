"""Legendary League war timeline tests.

A Legendary war runs 48h defence + 24h attack (72h); standard wars stay
24h + 24h (48h). wars.war_end stores the real end, and rows written before that
column existed must still behave exactly as the old fixed 48h clock.
"""

from datetime import datetime, timezone, timedelta

from fakes import make_ctx

from test_bot import (
    CHANNEL,
    start_war,
    war_cog,
)
from cogs.war import (
    ATTACK,
    MAX_DEFENCE,
    WAR,
    missing_window_eta,
    missing_window_open,
    missing_window_starts,
    parse_time,
    phase_at,
    phase_bounds,
    war_end_at,
)


def test_parse_time_accepts_days():
    assert parse_time("1d") == timedelta(days=1)
    assert parse_time("1d1h") == timedelta(days=1, hours=1)
    assert parse_time("1d59m") == timedelta(days=1, minutes=59)
    assert parse_time("2d") == timedelta(days=2)
    assert parse_time("1d1h30m") == timedelta(days=1, hours=1, minutes=30)
    assert parse_time("20h") == timedelta(hours=20)
    assert parse_time("0d") is None


def test_legendary_timeline_uses_war_end():
    start = datetime(2026, 12, 16, 1, 29, tzinfo=timezone.utc)
    end = start + timedelta(hours=72)
    assert phase_at(start, start + timedelta(hours=30), end) == "defence"
    assert phase_at(start, start + timedelta(hours=48), end) == "attack"
    assert phase_at(start, start + timedelta(hours=72), end) == "ended"
    assert phase_bounds(start, "defence", end) == (start, start + timedelta(hours=48))
    assert phase_bounds(start, "attack", end) == (start + timedelta(hours=48), end)
    assert missing_window_starts(start, end) == end - timedelta(hours=12)
    assert missing_window_open(start, end - timedelta(hours=13), end) is False
    assert missing_window_open(start, end - timedelta(hours=11), end) is True
    assert missing_window_eta(start, end - timedelta(hours=11), end) == "is live now"


def test_old_rows_without_war_end_keep_the_48h_timeline():
    start = datetime(2026, 1, 1, tzinfo=timezone.utc)
    assert war_end_at({"war_start": start.isoformat()}) == start + WAR
    assert phase_at(start, start + timedelta(hours=25)) == "attack"
    assert phase_bounds(start, "defence") == (start, start + timedelta(hours=24))
    assert missing_window_starts(start) == start + timedelta(hours=36)
    assert missing_window_open(start, start + timedelta(hours=37)) is True


def test_defence_accepts_48h_and_stores_the_real_war_end(clean_db):
    db = clean_db
    ctx = make_ctx(channel_id=CHANNEL)
    cog = war_cog()
    now = datetime.now(timezone.utc)
    start_war(cog, ctx, phase="defence", time_left="1d23h")

    row = db.one("wars", channel_id=CHANNEL)
    end = datetime.fromisoformat(row["war_end"])
    start = datetime.fromisoformat(row["war_start"])
    assert abs((end - (now + timedelta(hours=71))).total_seconds()) < 120
    assert abs((start - (now - timedelta(hours=1))).total_seconds()) < 120
    assert row["phase"] == "defence"


def test_standard_defence_keeps_the_old_war_start(clean_db):
    db = clean_db
    ctx = make_ctx(channel_id=CHANNEL)
    cog = war_cog()
    now = datetime.now(timezone.utc)
    start_war(cog, ctx, phase="defence", time_left="20h")

    row = db.one("wars", channel_id=CHANNEL)
    end = datetime.fromisoformat(row["war_end"])
    start = datetime.fromisoformat(row["war_start"])
    assert abs((start - (now - timedelta(hours=4))).total_seconds()) < 120
    assert abs((end - (now + timedelta(hours=44))).total_seconds()) < 120


def test_attack_keeps_the_24h_tail_and_stores_war_end(clean_db):
    db = clean_db
    ctx = make_ctx(channel_id=CHANNEL)
    cog = war_cog()
    now = datetime.now(timezone.utc)
    start_war(cog, ctx, phase="attack", time_left="20h")

    row = db.one("wars", channel_id=CHANNEL)
    end = datetime.fromisoformat(row["war_end"])
    start = datetime.fromisoformat(row["war_start"])
    assert abs((end - (now + timedelta(hours=20))).total_seconds()) < 120
    assert abs((start - (now - timedelta(hours=28))).total_seconds()) < 120
    assert row["phase"] == "attack"


def test_defence_cap_is_48h_and_attack_cap_stays_24h(clean_db):
    db = clean_db
    cog = war_cog()

    ctx = make_ctx(channel_id=CHANNEL)
    start_war(cog, ctx, phase="defence", time_left="2d1h")
    assert not db.rows("wars")
    assert any("48 hours" in text for text in ctx.texts)

    ctx2 = make_ctx(channel_id=CHANNEL)
    start_war(cog, ctx2, phase="attack", time_left="1d1h")
    assert not db.rows("wars")
    assert any("24 hours" in text for text in ctx2.texts)


def test_legendary_rebase_keeps_the_48h_defence(clean_db):
    db = clean_db
    ctx = make_ctx(channel_id=CHANNEL)
    cog = war_cog()
    start_war(cog, ctx, phase="defence", time_left="1d23h")

    now = datetime.now(timezone.utc)
    start_war(cog, ctx, phase="defence", time_left="20h")

    row = db.one("wars", channel_id=CHANNEL)
    end = datetime.fromisoformat(row["war_end"])
    start = datetime.fromisoformat(row["war_start"])
    assert abs((end - (now + timedelta(hours=44))).total_seconds()) < 120
    assert abs((start - (now - timedelta(hours=28))).total_seconds()) < 120
    assert row["phase"] == "defence"


def test_caps_match_the_game():
    assert ATTACK == timedelta(hours=24)
    assert MAX_DEFENCE == timedelta(hours=48)
    assert WAR == timedelta(hours=48)
