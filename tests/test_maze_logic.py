import asyncio
import sys
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "bot"))
sys.path.insert(0, str(Path(__file__).resolve().parent))

from cogs.player_alerts import PlayerAlerts  # noqa: E402
from fakes import FakeBot, FakeMember  # noqa: E402
from maze_logic import due_moments, moment_key, next_moments  # noqa: E402


class MazeLogicTests(unittest.TestCase):
    def test_due_and_grace(self):
        now = datetime(2030, 1, 1, tzinfo=timezone.utc)
        moments = [{"percent": "10%", "at": (now - timedelta(minutes=5)).isoformat()}]
        self.assertEqual(len(due_moments(moments, now, [])), 1)

        old = [{"percent": "10%", "at": (now - timedelta(minutes=90)).isoformat()}]
        self.assertEqual(due_moments(old, now, []), [])

    def test_dedupe_and_next(self):
        now = datetime(2030, 1, 1, tzinfo=timezone.utc)
        at = (now - timedelta(minutes=1)).isoformat()
        moments = [{"percent": "20%", "at": at}]
        key = moment_key(7, "20%", at)
        self.assertEqual(due_moments(moments, now, [key], event_id=7), [])

        future = [{"percent": "20%", "at": (now + timedelta(minutes=30)).isoformat()}]
        self.assertEqual(len(next_moments(future, now)), 1)


# --------------------------------------------------------------------------
# Player Pass DM delivery for confirmed platform-calendar maze_events.
# --------------------------------------------------------------------------


def _iso(value):
    return value.astimezone(timezone.utc).isoformat()


class _DmBot(FakeBot):
    """A bot whose users are reachable even with no shared guild (DM only)."""

    def __init__(self, members=()):
        super().__init__()
        self._users = {int(member.id): member for member in members}

    def get_user(self, user_id):
        return self._users.get(int(user_id))

    async def fetch_user(self, user_id):
        return self._users.get(int(user_id))


class _BrokenMember(FakeMember):
    async def send(self, *args, **kwargs):
        raise RuntimeError("DMs are closed")


def _seed_maze(db, now, *, pass_overrides=None, sub=None, status="confirmed",
               note="Maze Island", maze_type="7d", start=None, window_hours=5):
    """A platform-calendar ``maze_events`` row: legacy shape, no title/moments/published.

    The event starts ``window_hours`` + 1 minute ago, so the discount window that
    opens at ``event_start + window_hours`` (the built-in 7-day table's 20% at
    +5 h) came due one minute ago.
    """
    start = start if start is not None else now - timedelta(hours=window_hours, minutes=1)
    db.seed("maze_events", {
        "id": 5,
        "event_start": _iso(start),
        "event_end": _iso(start + timedelta(days=7)),
        "maze_type": maze_type,
        "status": status,
        "source": "calendar",
        "confirmed_by_guild": None,
        "confirmed_by_user": None,
        "note": note,
    })
    pass_row = {
        "discord_id": 42,
        "kind": "player_monthly",
        "status": "active",
        "source": "manual",
        "external_ref": "trial:42",
        "starts_at": _iso(now - timedelta(hours=1)),
        "expires_at": _iso(now + timedelta(days=6)),
    }
    if pass_overrides:
        pass_row.update(pass_overrides)
    db.seed("player_passes", pass_row)
    if sub is not None:
        db.seed("maze_subscriptions", sub)
    return start + timedelta(hours=window_hours)


def _seed_windows(db, windows):
    """The operator-edited discount ladder stored on ``maze_settings`` row id=1."""
    db.seed("maze_settings", {"id": 1, "windows": windows})


def test_maze_player_dm_reaches_a_trial_holder_without_a_guild(clean_db):
    db = clean_db
    now = datetime.now(timezone.utc)
    player = FakeMember(42, "Trial Player")
    moment_at = _seed_maze(db, now)

    asyncio.run(PlayerAlerts(_DmBot([player]))._reconcile())

    assert len(player.dms) == 1
    text = player.dms[0][0] or ""
    assert "20%" in text and "Maze Island" in text
    sub = db.one("maze_subscriptions", discord_id=42, event_id=5)
    assert sub is not None
    assert sub["sent_moments"] == [moment_key(5, "20%", _iso(moment_at))]


def test_maze_player_dm_is_not_repeated_on_the_next_reconcile(clean_db):
    db = clean_db
    now = datetime.now(timezone.utc)
    player = FakeMember(42, "Trial Player")
    _seed_maze(db, now)
    cog = PlayerAlerts(_DmBot([player]))

    asyncio.run(cog._reconcile())
    asyncio.run(cog._reconcile())

    assert len(player.dms) == 1
    assert len(db.rows("maze_subscriptions")) == 1


def test_maze_player_dm_skips_when_alerts_were_turned_off(clean_db):
    db = clean_db
    now = datetime.now(timezone.utc)
    player = FakeMember(42, "Trial Player")
    _seed_maze(db, now, sub={
        "id": 1, "discord_id": 42, "event_id": 5,
        "alerts_enabled": False, "sent_moments": [], "last_error": None,
    })

    asyncio.run(PlayerAlerts(_DmBot([player]))._reconcile())

    assert player.dms == []
    assert db.one("maze_subscriptions", discord_id=42)["sent_moments"] == []


def test_maze_player_dm_stops_after_the_pass_expires(clean_db):
    db = clean_db
    now = datetime.now(timezone.utc)
    player = FakeMember(42, "Trial Player")
    _seed_maze(db, now, pass_overrides={"expires_at": _iso(now - timedelta(seconds=1))})

    asyncio.run(PlayerAlerts(_DmBot([player]))._reconcile())

    assert player.dms == []
    assert db.rows("maze_subscriptions") == []


def test_maze_player_dm_uses_the_confirmed_calendar_only(clean_db):
    db = clean_db
    now = datetime.now(timezone.utc)
    player = FakeMember(42, "Trial Player")
    _seed_maze(db, now, status="scheduled")

    asyncio.run(PlayerAlerts(_DmBot([player]))._reconcile())

    assert player.dms == []
    assert db.rows("maze_subscriptions") == []


def test_maze_player_dm_ignores_cancelled_events(clean_db):
    db = clean_db
    now = datetime.now(timezone.utc)
    player = FakeMember(42, "Trial Player")
    _seed_maze(db, now, status="cancelled")

    asyncio.run(PlayerAlerts(_DmBot([player]))._reconcile())

    assert player.dms == []


def test_maze_player_dm_respects_the_grace_window(clean_db):
    db = clean_db
    now = datetime.now(timezone.utc)
    player = FakeMember(42, "Trial Player")
    # The 20% window opened 90 minutes ago: outside the 60-minute grace window.
    _seed_maze(db, now, start=now - timedelta(hours=5, minutes=90))

    asyncio.run(PlayerAlerts(_DmBot([player]))._reconcile())

    assert player.dms == []


def test_maze_player_dm_derives_an_event_name_when_note_is_missing(clean_db):
    db = clean_db
    now = datetime.now(timezone.utc)
    player = FakeMember(42, "Trial Player")
    _seed_maze(db, now, note=None, maze_type="7d")

    asyncio.run(PlayerAlerts(_DmBot([player]))._reconcile())

    assert len(player.dms) == 1
    assert "7-day maze" in (player.dms[0][0] or "")


def test_maze_player_dm_names_a_3d_maze_from_maze_type(clean_db):
    db = clean_db
    now = datetime.now(timezone.utc)
    player = FakeMember(42, "Trial Player")
    _seed_maze(db, now, note=None, maze_type="3d")

    asyncio.run(PlayerAlerts(_DmBot([player]))._reconcile())

    assert len(player.dms) == 1
    assert "3-day maze" in (player.dms[0][0] or "")


def test_maze_player_dm_records_last_error_when_discord_rejects_it(clean_db):
    db = clean_db
    now = datetime.now(timezone.utc)
    blocked = _BrokenMember(42, "Blocked Player")
    _seed_maze(db, now)

    asyncio.run(PlayerAlerts(_DmBot([blocked]))._reconcile())

    sub = db.one("maze_subscriptions", discord_id=42, event_id=5)
    assert sub is not None
    assert sub["sent_moments"] == []
    assert "DMs are closed" in sub["last_error"]


# --------------------------------------------------------------------------
# The operator's maze_settings.windows table drives player alerts too.
# Layout: [[start_hour, end_hour, "percent"], ...]; NULL = built-in table.
# --------------------------------------------------------------------------


def test_maze_player_dm_uses_the_operator_window_table(clean_db):
    db = clean_db
    now = datetime.now(timezone.utc)
    player = FakeMember(42, "Trial Player")
    start = now - timedelta(hours=6, minutes=1)
    _seed_maze(db, now, start=start)
    _seed_windows(db, [[0, 2, "40%"], [6, 7, "15%"]])
    cog = PlayerAlerts(_DmBot([player]))

    asyncio.run(cog._reconcile())
    asyncio.run(cog._reconcile())

    assert len(player.dms) == 1
    assert "15%" in (player.dms[0][0] or "")
    sub = db.one("maze_subscriptions", discord_id=42, event_id=5)
    assert sub["sent_moments"] == [
        moment_key(5, "15%", _iso(start + timedelta(hours=6)))
    ]


def test_maze_player_dm_falls_back_when_windows_are_null(clean_db):
    db = clean_db
    now = datetime.now(timezone.utc)
    player = FakeMember(42, "Trial Player")
    moment_at = _seed_maze(db, now)
    _seed_windows(db, None)

    asyncio.run(PlayerAlerts(_DmBot([player]))._reconcile())

    assert len(player.dms) == 1
    assert "20%" in (player.dms[0][0] or "")
    sub = db.one("maze_subscriptions", discord_id=42, event_id=5)
    assert sub["sent_moments"] == [moment_key(5, "20%", _iso(moment_at))]


def test_maze_player_dm_falls_back_on_malformed_windows(clean_db):
    db = clean_db
    now = datetime.now(timezone.utc)
    player = FakeMember(42, "Trial Player")
    moment_at = _seed_maze(db, now)
    _seed_windows(db, [["0", "2"]])

    asyncio.run(PlayerAlerts(_DmBot([player]))._reconcile())

    assert len(player.dms) == 1
    assert "20%" in (player.dms[0][0] or "")
    sub = db.one("maze_subscriptions", discord_id=42, event_id=5)
    assert sub["sent_moments"] == [moment_key(5, "20%", _iso(moment_at))]


def test_maze_player_dm_falls_back_on_impossible_windows(clean_db):
    db = clean_db
    now = datetime.now(timezone.utc)
    player = FakeMember(42, "Trial Player")
    moment_at = _seed_maze(db, now)
    # Out of order (the 10% block starts before the 15% block ends): unusable.
    _seed_windows(db, [[7, 8, "15%"], [6, 7, "10%"]])

    asyncio.run(PlayerAlerts(_DmBot([player]))._reconcile())

    assert len(player.dms) == 1
    assert "20%" in (player.dms[0][0] or "")
    sub = db.one("maze_subscriptions", discord_id=42, event_id=5)
    assert sub["sent_moments"] == [moment_key(5, "20%", _iso(moment_at))]


def test_maze_player_dm_works_when_the_settings_row_is_missing(clean_db):
    db = clean_db
    now = datetime.now(timezone.utc)
    player = FakeMember(42, "Trial Player")
    moment_at = _seed_maze(db, now)

    asyncio.run(PlayerAlerts(_DmBot([player]))._reconcile())

    assert len(player.dms) == 1
    assert "20%" in (player.dms[0][0] or "")
    sub = db.one("maze_subscriptions", discord_id=42, event_id=5)
    assert sub["sent_moments"] == [moment_key(5, "20%", _iso(moment_at))]


if __name__ == "__main__":
    unittest.main()
