"""Offline tests for persistent staff undo (❌) across bot restarts.

The undo mapping used to live only in ``WarTracker.done_replies``. A restart
wiped it, so an old report could no longer be undone. These tests cover the
``war_logs.message_id`` fallback using the offline fakes from ``tests/fakes.py``
(no Discord, no Supabase).
"""

from datetime import datetime, timedelta, timezone

from fakes import (
    FakeBot,
    FakeChannel,
    FakeGuild,
    FakeMember,
    FakeMessage,
    FakeReactionPayload,
    make_ctx,
    run,
)

from cogs.war import WarTracker

GUILD = 100
CHANNEL = 10
PLAYER = 200
STAFF = 1
MESSAGE_ID = 555


def _iso(hours_ago=0):
    return (datetime.now(timezone.utc) - timedelta(hours=hours_ago)).isoformat()


def seed_war(db, **overrides):
    """An active war 37h in: attack phase, missing list window open."""
    row = {
        "channel_id": CHANNEL,
        "guild_id": GUILD,
        "war_start": _iso(37),
        "phase": "attack",
        "missing_list": [],
        "absent_list": [],
        "attack_counts": {"sam": 6},
        "is_active": True,
    }
    row.update(overrides)
    db.seed("wars", row)
    return row


def seed_log(db, war, **overrides):
    """The self-report row the bot wrote before it restarted."""
    row = {
        "message_id": MESSAGE_ID,
        "guild_id": GUILD,
        "channel_id": CHANNEL,
        "player_name": "sam",
        "discord_id": PLAYER,
        "attacks": 6,
        "source": "self",
        "created_at": _iso(),
        "war_start": war["war_start"],
    }
    row.update(overrides)
    db.seed("war_logs", row)
    return row


def boot_tracker():
    """A tracker with a fresh (restart-empty) done_replies and a staff member."""
    bot = FakeBot()
    guild = FakeGuild(GUILD, me=FakeMember(999, "Bot", administrator=False))
    bot.guilds.append(guild)
    channel = guild.add_channel(FakeChannel(CHANNEL, guild=guild))
    guild.members.append(FakeMember(1, "Staff", administrator=True, guild=guild))
    return WarTracker(bot), channel


def reaction(message_id=MESSAGE_ID):
    return FakeReactionPayload(
        guild_id=GUILD, channel_id=CHANNEL, message_id=message_id, user_id=STAFF)


def test_undo_after_restart_rebuilds_the_entry_from_the_war_log(clean_db):
    db = clean_db
    war = seed_war(db)
    seed_log(db, war)
    tracker, channel = boot_tracker()
    assert tracker.done_replies == {}, "a restart starts with an empty mapping"

    run(tracker.on_raw_reaction_add(reaction()))

    war_row = db.one("wars", channel_id=CHANNEL)
    assert war_row["attack_counts"] == {"sam": 0}
    assert any(entry.get("name") == "sam" for entry in war_row["missing_list"])
    undo_logs = [row for row in db.rows("war_logs") if row.get("source") == "undo"]
    assert [(row["player_name"], row["attacks"]) for row in undo_logs] == [("sam", -6)]
    assert channel.messages and "re-added to missing" in channel.messages[0][0]
    # The persisted marker is cleared, so a second ❌ cannot undo it again.
    report_row = [row for row in db.rows("war_logs")
                  if row.get("source") == "self"][0]
    assert report_row["message_id"] is None


def test_double_undo_is_ignored(clean_db):
    db = clean_db
    war = seed_war(db)
    seed_log(db, war)
    tracker, channel = boot_tracker()

    run(tracker.on_raw_reaction_add(reaction()))
    run(tracker.on_raw_reaction_add(reaction()))

    war_row = db.one("wars", channel_id=CHANNEL)
    assert war_row["attack_counts"] == {"sam": 0}
    assert [entry.get("name") for entry in war_row["missing_list"]] == ["sam"], (
        "the second ❌ must not re-add the player twice")
    assert len([row for row in db.rows("war_logs")
                if row.get("source") == "undo"]) == 1
    assert len(channel.messages) == 1, "the second ❌ must be silent"


def test_undo_ignores_a_report_from_a_previous_war(clean_db):
    db = clean_db
    war = seed_war(db)
    seed_log(db, war, war_start=_iso(120))  # an older war owns this report
    tracker, channel = boot_tracker()

    run(tracker.on_raw_reaction_add(reaction()))

    war_row = db.one("wars", channel_id=CHANNEL)
    assert war_row["attack_counts"] == {"sam": 6}
    assert war_row["missing_list"] == []
    assert not [row for row in db.rows("war_logs") if row.get("source") == "undo"]
    assert channel.messages == []
    report_row = [row for row in db.rows("war_logs")
                  if row.get("source") == "self"][0]
    assert report_row["message_id"] == MESSAGE_ID, "an old war must keep its marker"


def test_memory_entry_still_undoes_without_a_database_lookup(clean_db):
    db = clean_db
    seed_war(db)
    tracker, channel = boot_tracker()
    tracker.done_replies[MESSAGE_ID] = {"name": "sam", "id": PLAYER}

    run(tracker.on_raw_reaction_add(reaction()))

    assert db.one("wars", channel_id=CHANNEL)["attack_counts"] == {"sam": 0}
    assert "select" not in db.ops("war_logs"), "a memory hit must skip the fallback"
    assert channel.messages


def test_a_broken_war_logs_lookup_behaves_as_no_undo(clean_db, monkeypatch, capsys):
    db = clean_db
    war = seed_war(db)
    seed_log(db, war)
    tracker, channel = boot_tracker()

    class _BrokenWarLogsDB:
        def __init__(self, db):
            self._db = db

        def table(self, name):
            if name == "war_logs":
                raise RuntimeError("relation war_logs does not exist")
            return self._db.table(name)

    monkeypatch.setattr("cogs.war.supabase", _BrokenWarLogsDB(db))

    run(tracker.on_raw_reaction_add(reaction()))

    war_row = db.one("wars", channel_id=CHANNEL)
    assert war_row["attack_counts"] == {"sam": 6}, "a failed lookup must not raise"
    assert channel.messages == []
    assert not [row for row in db.rows("war_logs") if row.get("source") == "undo"]
    assert "Failed to load the persisted war undo" in capsys.readouterr().out


def test_self_report_stores_the_message_id_so_a_restart_can_undo(clean_db):
    """The text report path persists message.id; a new tracker can still undo."""
    db = clean_db
    db.seed("users", {"discord_id": 900})
    db.seed("aliases", {"guild_id": GUILD, "discord_id": 900, "alias_name": "sam"})
    seed_war(db, missing_list=[{"name": "sam"}], attack_counts={})
    ctx = make_ctx(channel_id=CHANNEL, author_id=900, display_name="Sam")
    message = FakeMessage(content="attacks done 6", author=ctx.author,
                          guild=ctx.guild, channel=ctx.channel)

    run(WarTracker(ctx.bot).on_message(message))

    report = [row for row in db.rows("war_logs") if row.get("source") == "self"][-1]
    assert report["message_id"] == message.id
    assert db.one("wars", channel_id=CHANNEL)["attack_counts"] == {"sam": 6}

    # Simulate the restart: same guild, brand-new tracker with empty memory.
    ctx.guild.members.append(FakeMember(STAFF, "Staff", administrator=True,
                                       guild=ctx.guild))
    restarted = WarTracker(ctx.bot)
    assert restarted.done_replies == {}
    run(restarted.on_raw_reaction_add(
        FakeReactionPayload(guild_id=GUILD, channel_id=CHANNEL,
                            message_id=message.id, user_id=STAFF)))

    war_row = db.one("wars", channel_id=CHANNEL)
    assert war_row["attack_counts"] == {"sam": 0}
    assert any(entry.get("name") == "sam" for entry in war_row["missing_list"])
