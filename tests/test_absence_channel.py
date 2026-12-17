"""Offline tests for the absence-channel cog (no Discord, no network).

The cog watches one configured channel, parses dated absence posts and excuses
the named players in every active war of the guild. The database is the shared
``FakeDB`` from ``tests/conftest.py`` and the Discord surface is ``tests/fakes``.
"""

import types
from datetime import datetime, timedelta, timezone

import discord
import pytest

import database
from absence_logic import is_active
from cogs.absence import AbsenceWatcher
from fakes import (
    FakeBot,
    FakeChannel,
    FakeGuild,
    FakeMember,
    FakeMessage,
    call,
    make_ctx,
    run,
)

GUILD = 100
WAR_CHANNEL = 10
WAR_CHANNEL_2 = 11
ABSENCE_CHANNEL = 20


class RawEvent:
    """The slice of a raw Discord event payload the listeners read."""

    def __init__(self, guild_id=GUILD, channel_id=ABSENCE_CHANNEL, message_id=1,
                 data=None, cached_message=None):
        self.guild_id = guild_id
        self.channel_id = channel_id
        self.message_id = message_id
        self.data = data or {}
        self.cached_message = cached_message


def watcher():
    return AbsenceWatcher(FakeBot())


def seed_alias(db, discord_id, name, guild=GUILD):
    db.seed("users", {"discord_id": discord_id})
    db.seed("aliases", {"guild_id": guild, "discord_id": discord_id, "alias_name": name})


def configure_absence_channel(db, channel_id=ABSENCE_CHANNEL, guild=GUILD, **overrides):
    row = db.one("guilds", guild_id=guild)
    assert row is not None
    row["absence_channel_id"] = channel_id
    row.update(overrides)
    return row


def seed_war(db, channel_id=WAR_CHANNEL, guild=GUILD, **overrides):
    now = datetime.now(timezone.utc)
    row = {
        "channel_id": channel_id,
        "guild_id": guild,
        "war_start": (now - timedelta(hours=30)).isoformat(),
        "phase": "attack",
        "missing_list": [{"name": "sam", "id": 200}, {"name": "bob", "id": 201}],
        "absent_list": [],
        "missing_excluded": [],
        "attack_counts": {},
        "is_active": True,
    }
    row.update(overrides)
    db.seed("wars", row)
    return row


def make_guild(guild_id=GUILD, absence_channel=ABSENCE_CHANNEL,
               war_channels=(WAR_CHANNEL,)):
    bot = FakeBot()
    guild = FakeGuild(guild_id, me=FakeMember(999, "Bot", administrator=False))
    bot.guilds.append(guild)
    absence = guild.add_channel(
        FakeChannel(absence_channel, guild=guild, name="absence"))
    for channel_id in war_channels:
        guild.add_channel(FakeChannel(channel_id, guild=guild, name="war"))
    return bot, guild, absence


def make_message(guild, channel, content, author=None, message_id=None):
    if author is None:
        author = FakeMember(300, "Poster", administrator=False, guild=guild)
    return FakeMessage(content=content, author=author, guild=guild,
                       channel=channel, message_id=message_id)


def day_label(value):
    return f"{value.day} {value.strftime('%b')}"


def range_text(name, start, end):
    return f"{name} {day_label(start)} - {day_label(end)}"


def a_range(days=2):
    today = datetime.now(timezone.utc).date()
    return range_text("sam", today, today + timedelta(days=days))


def set_absence(db, channel_id, *entries, guild=GUILD):
    db.one("wars", channel_id=channel_id, guild_id=guild)["absent_list"] = list(entries)


# ---------------------------------------------------------------- happy path


def test_a_dated_post_excuses_the_player_in_every_active_war(clean_db):
    db = clean_db
    seed_alias(db, 200, "sam")
    seed_alias(db, 201, "bob")
    configure_absence_channel(db)
    seed_war(db)
    seed_war(db, channel_id=WAR_CHANNEL_2,
             missing_list=[{"name": "sam", "id": 200}])
    bot, guild, absence = make_guild()
    message = make_message(guild, absence, a_range())

    run(watcher().on_message(message))

    for channel_id in (WAR_CHANNEL, WAR_CHANNEL_2):
        war = db.one("wars", channel_id=channel_id)
        assert len(war["absent_list"]) == 1
        entry = war["absent_list"][0]
        assert entry["name"] == "sam"
        assert entry["id"] == 200
        assert entry["message_id"] == message.id
        assert entry["start"].endswith("+00:00")
        assert entry["end"].endswith("+00:00")
        assert is_active(entry) is True
    war = db.one("wars", channel_id=WAR_CHANNEL)
    assert all(item["name"] != "sam" for item in war["missing_list"])
    assert any(item["name"] == "bob" for item in war["missing_list"])
    reply = "\n".join(message.replies)
    assert "Excused" in reply
    assert "sam" in reply
    assert "UTC" in reply
    assert "3 days" in reply


def test_a_future_absence_does_not_clear_the_current_missing_list(clean_db):
    """An absence posted in advance must not stop the chase before it starts."""
    db = clean_db
    seed_alias(db, 200, "sam")
    configure_absence_channel(db)
    seed_war(db)
    bot, guild, absence = make_guild()
    today = datetime.now(timezone.utc).date()
    message = make_message(
        guild, absence,
        range_text("sam", today + timedelta(days=3), today + timedelta(days=5)))

    run(watcher().on_message(message))

    war = db.one("wars", channel_id=WAR_CHANNEL)
    assert [entry["name"] for entry in war["absent_list"]] == ["sam"]
    assert any(item["name"] == "sam" for item in war["missing_list"]), (
        "a future absence must leave the player on the current missing list")
    assert is_active(war["absent_list"][0]) is False


def test_a_post_naming_several_players_excuses_all_of_them(clean_db):
    db = clean_db
    seed_alias(db, 200, "sam")
    seed_alias(db, 201, "bob")
    configure_absence_channel(db)
    seed_war(db)
    bot, guild, absence = make_guild()
    today = datetime.now(timezone.utc).date()
    message = make_message(
        guild, absence,
        "sam, bob " + f"{day_label(today)} - {day_label(today + timedelta(days=2))}")

    run(watcher().on_message(message))

    war = db.one("wars", channel_id=WAR_CHANNEL)
    assert {entry["name"] for entry in war["absent_list"]} == {"sam", "bob"}
    assert war["missing_list"] == []
    assert len(message.replies) == 1
    assert "sam" in message.replies[0] and "bob" in message.replies[0]


def test_a_new_post_replaces_the_same_players_existing_absence(clean_db):
    db = clean_db
    seed_alias(db, 200, "sam")
    configure_absence_channel(db)
    seed_war(db)
    set_absence(db, WAR_CHANNEL, {
        "name": "sam", "id": 200,
        "start": "2026-01-01T00:00:00+00:00",
        "end": "2099-01-01T00:00:00+00:00",
        "message_id": 4000,
    })
    bot, guild, absence = make_guild()
    message = make_message(guild, absence, a_range(), message_id=5000)

    run(watcher().on_message(message))

    war = db.one("wars", channel_id=WAR_CHANNEL)
    assert len(war["absent_list"]) == 1
    assert war["absent_list"][0]["message_id"] == message.id


def test_an_expired_absence_is_pruned_when_a_new_post_is_saved(clean_db):
    db = clean_db
    seed_alias(db, 200, "sam")
    seed_alias(db, 201, "bob")
    configure_absence_channel(db)
    seed_war(db)
    yesterday = (datetime.now(timezone.utc) - timedelta(days=2)).isoformat()
    set_absence(db, WAR_CHANNEL, {
        "name": "bob", "id": 201,
        "start": yesterday, "end": yesterday, "message_id": 99,
    })
    bot, guild, absence = make_guild()
    message = make_message(guild, absence, a_range())

    run(watcher().on_message(message))

    war = db.one("wars", channel_id=WAR_CHANNEL)
    assert [entry["name"] for entry in war["absent_list"]] == ["sam"]


# ------------------------------------------------------------------- errors


def test_an_unknown_alias_gets_guidance_and_writes_nothing(clean_db):
    db = clean_db
    seed_alias(db, 200, "sam")
    configure_absence_channel(db)
    seed_war(db)
    bot, guild, absence = make_guild()
    message = make_message(guild, absence, "nobody 19 Nov - 21 Nov")

    run(watcher().on_message(message))

    assert "No alias" in "\n".join(message.replies)
    assert "nobody" in "\n".join(message.replies)
    assert db.ops("wars") == []


def test_a_post_without_an_active_war_is_saved_for_the_next_war(clean_db):
    db = clean_db
    seed_alias(db, 200, "sam")
    configure_absence_channel(db)
    seed_war(db, is_active=False)
    before_missing = [dict(item) for item in
                      db.one("wars", channel_id=WAR_CHANNEL)["missing_list"]]
    bot, guild, absence = make_guild()
    message = make_message(guild, absence, a_range())

    run(watcher().on_message(message))

    war = db.one("wars", channel_id=WAR_CHANNEL)
    assert [entry["name"] for entry in war["absent_list"]] == ["sam"]
    assert war["absent_list"][0]["message_id"] == message.id
    assert war["missing_list"] == before_missing
    reply = "\n".join(message.replies)
    assert "Saved" in reply
    assert "No active war" in reply
    assert "sam" in reply
    assert "3 days" in reply
    assert "Excused" not in reply


# ---------------------------------------------------------------- the gates


def test_a_post_in_another_channel_is_ignored(clean_db):
    db = clean_db
    seed_alias(db, 200, "sam")
    configure_absence_channel(db)
    seed_war(db)
    bot, guild, absence = make_guild()
    war_channel = guild.get_channel(WAR_CHANNEL)
    message = make_message(guild, war_channel, a_range())

    run(watcher().on_message(message))

    assert message.replies == []
    assert db.one("wars", channel_id=WAR_CHANNEL)["absent_list"] == []


def test_a_post_in_an_unconfigured_guild_is_ignored(clean_db):
    db = clean_db
    seed_alias(db, 200, "sam")
    configure_absence_channel(db)  # guild 100 is configured ...
    seed_war(db)
    db.seed("guilds", {
        "guild_id": 200, "is_blacklisted": False, "premium_status": "premium",
        "premium_ends_at": None, "trial_ends_at": "2099-01-01T00:00:00+00:00",
        "max_teams": 10, "absence_channel_id": 30,
    })
    seed_alias(db, 200, "sam", guild=200)
    seed_war(db, channel_id=31, guild=200)
    bot, guild, absence = make_guild(guild_id=200, absence_channel=30,
                                     war_channels=(31,))

    run(watcher().on_message(make_message(guild, absence, a_range())))

    assert db.one("wars", channel_id=WAR_CHANNEL)["absent_list"] == []
    assert [entry["name"] for entry
            in db.one("wars", channel_id=31)["absent_list"]] == ["sam"]


def test_bot_and_webhook_messages_are_ignored(clean_db):
    db = clean_db
    seed_alias(db, 200, "sam")
    configure_absence_channel(db)
    seed_war(db)
    bot, guild, absence = make_guild()

    bot_message = make_message(
        guild, absence, a_range(),
        author=FakeMember(999, "Bot", administrator=False, guild=guild))
    bot_message.author.bot = True
    run(watcher().on_message(bot_message))

    webhook_message = make_message(guild, absence, a_range())
    webhook_message.webhook_id = 1234
    run(watcher().on_message(webhook_message))

    assert bot_message.replies == []
    assert webhook_message.replies == []
    assert db.one("wars", channel_id=WAR_CHANNEL)["absent_list"] == []


def test_direct_messages_are_ignored(clean_db):
    db = clean_db
    seed_alias(db, 200, "sam")
    configure_absence_channel(db)
    seed_war(db)
    channel = FakeChannel(channel_id=ABSENCE_CHANNEL, guild=None, name="DM")
    message = FakeMessage(content=a_range(), author=FakeMember(300, "Sam"),
                          guild=None, channel=channel)

    run(watcher().on_message(message))

    assert db.one("wars", channel_id=WAR_CHANNEL)["absent_list"] == []


def test_a_non_premium_guild_is_ignored_silently(clean_db):
    db = clean_db
    seed_alias(db, 200, "sam")
    configure_absence_channel(db, premium_status="expired",
                              trial_ends_at="2020-01-01T00:00:00+00:00")
    seed_war(db)
    bot, guild, absence = make_guild()
    message = make_message(guild, absence, a_range())

    run(watcher().on_message(message))

    assert message.replies == []
    assert db.one("wars", channel_id=WAR_CHANNEL)["absent_list"] == []


# --------------------------------------------------------------- revocation


def test_deleting_the_post_revokes_the_absence(clean_db):
    db = clean_db
    seed_alias(db, 200, "sam")
    configure_absence_channel(db)
    seed_war(db)
    bot, guild, absence = make_guild()
    message = make_message(guild, absence, a_range())
    run(watcher().on_message(message))
    assert db.one("wars", channel_id=WAR_CHANNEL)["absent_list"]

    run(watcher().on_raw_message_delete(RawEvent(message_id=message.id)))

    assert db.one("wars", channel_id=WAR_CHANNEL)["absent_list"] == []


def test_deleting_another_message_keeps_the_absence(clean_db):
    db = clean_db
    seed_alias(db, 200, "sam")
    configure_absence_channel(db)
    seed_war(db)
    bot, guild, absence = make_guild()
    message = make_message(guild, absence, a_range())
    run(watcher().on_message(message))

    run(watcher().on_raw_message_delete(RawEvent(message_id=message.id + 500)))

    assert len(db.one("wars", channel_id=WAR_CHANNEL)["absent_list"]) == 1


def test_a_delete_in_another_channel_does_not_touch_the_war(clean_db):
    db = clean_db
    seed_alias(db, 200, "sam")
    configure_absence_channel(db)
    seed_war(db)
    bot, guild, absence = make_guild()
    message = make_message(guild, absence, a_range())
    run(watcher().on_message(message))

    run(watcher().on_raw_message_delete(RawEvent(
        channel_id=WAR_CHANNEL, message_id=message.id)))

    assert len(db.one("wars", channel_id=WAR_CHANNEL)["absent_list"]) == 1


def test_editing_the_post_replaces_the_stored_period(clean_db):
    db = clean_db
    seed_alias(db, 200, "sam")
    configure_absence_channel(db)
    seed_war(db)
    bot, guild, absence = make_guild()
    message = make_message(guild, absence, a_range(days=2))
    run(watcher().on_message(message))
    old_end = db.one("wars", channel_id=WAR_CHANNEL)["absent_list"][0]["end"]

    today = datetime.now(timezone.utc).date()
    new_content = range_text("sam", today, today + timedelta(days=5))
    run(watcher().on_raw_message_edit(RawEvent(
        message_id=message.id, data={"content": new_content})))

    absent = db.one("wars", channel_id=WAR_CHANNEL)["absent_list"]
    assert len(absent) == 1
    assert absent[0]["message_id"] == message.id
    assert absent[0]["end"] != old_end


def test_editing_only_a_pin_does_not_revoke_the_absence(clean_db):
    db = clean_db
    seed_alias(db, 200, "sam")
    configure_absence_channel(db)
    seed_war(db)
    bot, guild, absence = make_guild()
    message = make_message(guild, absence, a_range())
    run(watcher().on_message(message))

    run(watcher().on_raw_message_edit(RawEvent(
        message_id=message.id, data={"pinned": True})))

    assert len(db.one("wars", channel_id=WAR_CHANNEL)["absent_list"]) == 1


def test_editing_a_bot_message_is_ignored(clean_db):
    db = clean_db
    seed_alias(db, 200, "sam")
    configure_absence_channel(db)
    seed_war(db)
    bot, guild, absence = make_guild()
    message = make_message(guild, absence, a_range())
    run(watcher().on_message(message))

    run(watcher().on_raw_message_edit(RawEvent(
        message_id=message.id,
        data={"content": a_range(), "author": {"bot": True}})))

    assert len(db.one("wars", channel_id=WAR_CHANNEL)["absent_list"]) == 1


# ---------------------------------------------------------- listener wiring


def test_module_exposes_the_extension_setup_entrypoint():
    """bot/main.py loads cogs/<file>.py via load_extension, which needs setup()."""
    from cogs.absence import setup

    assert callable(setup)


def test_the_handlers_are_registered_discord_listeners(clean_db):
    assert getattr(AbsenceWatcher.on_message, "__cog_listener__", False)
    assert getattr(AbsenceWatcher.on_raw_message_delete, "__cog_listener__", False)
    assert getattr(AbsenceWatcher.on_raw_message_edit, "__cog_listener__", False)
    assert callable(getattr(AbsenceWatcher, "cog_load", None))
    assert callable(getattr(AbsenceWatcher, "cog_unload", None))


# ------------------------------------------------------------- server time zone
#
# ``guilds.timezone`` makes dated posts wall-clock days in that zone; the stored
# window is still UTC. Unset or invalid values keep the old UTC behaviour.


def test_a_dated_post_uses_the_server_time_zone(clean_db):
    db = clean_db
    seed_alias(db, 200, "sam")
    configure_absence_channel(db, timezone="Asia/Kolkata")
    seed_war(db)
    bot, guild, absence = make_guild()
    message = make_message(guild, absence, "sam 2099-06-15")

    run(watcher().on_message(message))

    entry = db.one("wars", channel_id=WAR_CHANNEL)["absent_list"][0]
    # 15 Jun 00:00-23:59:59 IST -> 14 Jun 18:30Z .. 15 Jun 18:29:59Z.
    assert entry["start"] == "2099-06-14T18:30:00+00:00"
    assert entry["end"] == "2099-06-15T18:29:59+00:00"
    assert "IST" in "\n".join(message.replies)


def test_an_unset_or_invalid_server_time_zone_falls_back_to_utc(clean_db):
    db = clean_db
    seed_alias(db, 200, "sam")
    seed_war(db)
    bot, guild, absence = make_guild()

    for stored in (None, "Mars/Olympus"):
        configure_absence_channel(db, timezone=stored)
        message = make_message(guild, absence, "sam 2099-06-15")
        run(watcher().on_message(message))
        entry = db.one("wars", channel_id=WAR_CHANNEL)["absent_list"][-1]
        assert entry["start"] == "2099-06-15T00:00:00+00:00", stored
        assert entry["end"] == "2099-06-15T23:59:59+00:00", stored


# ----------------------------------------------------- time zone staff command


def test_staff_can_set_show_and_reset_the_server_time_zone(clean_db):
    db = clean_db
    configure_absence_channel(db)
    ctx = make_ctx(guild_id=GUILD, channel_id=ABSENCE_CHANNEL)
    cog = watcher()

    run(call(AbsenceWatcher.absence_group, cog, ctx, "timezone",
             args="Asia/Kolkata"))
    assert db.one("guilds", guild_id=GUILD)["timezone"] == "Asia/Kolkata"
    assert "Asia/Kolkata" in ctx.texts[-1]

    run(call(AbsenceWatcher.absence_group, cog, ctx, "timezone"))
    assert "Asia/Kolkata" in ctx.texts[-1]

    run(call(AbsenceWatcher.absence_group, cog, ctx, "timezone", args="off"))
    assert db.one("guilds", guild_id=GUILD)["timezone"] is None
    assert "UTC" in ctx.texts[-1]

    run(call(AbsenceWatcher.absence_group, cog, ctx, "timezone"))
    assert "UTC" in ctx.texts[-1]


def test_a_new_time_zone_applies_to_the_next_absence_post(clean_db):
    db = clean_db
    seed_alias(db, 200, "sam")
    configure_absence_channel(db)
    seed_war(db)
    bot, guild, absence = make_guild()
    ctx = make_ctx(guild_id=GUILD, channel_id=ABSENCE_CHANNEL)
    cog = watcher()

    run(call(AbsenceWatcher.absence_group, cog, ctx, "timezone",
             args="Asia/Kolkata"))
    message = make_message(guild, absence, "sam 2099-06-15")
    run(cog.on_message(message))

    entry = db.one("wars", channel_id=WAR_CHANNEL)["absent_list"][0]
    assert entry["start"] == "2099-06-14T18:30:00+00:00"
    assert entry["end"] == "2099-06-15T18:29:59+00:00"


def test_an_unknown_time_zone_is_refused_and_nothing_is_saved(clean_db):
    db = clean_db
    configure_absence_channel(db)
    ctx = make_ctx(guild_id=GUILD, channel_id=ABSENCE_CHANNEL)

    run(call(AbsenceWatcher.absence_group, watcher(), ctx, "timezone",
             args="Mars/Olympus"))

    assert db.one("guilds", guild_id=GUILD).get("timezone") is None
    assert "IANA" in ctx.texts[-1]


def test_the_time_zone_command_is_staff_only(clean_db):
    db = clean_db
    configure_absence_channel(db)
    ctx = make_ctx(guild_id=GUILD, channel_id=ABSENCE_CHANNEL,
                   administrator=False)

    run(call(AbsenceWatcher.absence_group, watcher(), ctx, "timezone",
             args="Asia/Kolkata"))

    assert db.one("guilds", guild_id=GUILD).get("timezone") is None
    assert "War permission" in ctx.texts[-1]


# ------------------------------------------------------- database failure paths


class _BrokenTimezoneQuery:
    """Chainable query proxy that fails only a guilds ``timezone`` read."""

    def __init__(self, query):
        self._query = query

    def select(self, cols="*"):
        if "timezone" in cols:
            raise RuntimeError("timezone column unavailable")
        return self._query.select(cols)

    def __getattr__(self, name):
        return getattr(self._query, name)


class _BrokenTimezoneDB:
    def __init__(self, db):
        self._db = db

    def table(self, name):
        query = self._db.table(name)
        return _BrokenTimezoneQuery(query) if name == "guilds" else query


class _BrokenGuildsWriteDB:
    def __init__(self, db):
        self._db = db

    def table(self, name):
        if name == "guilds":
            return _BrokenGuildsWriteQuery()
        return self._db.table(name)


class _BrokenGuildsWriteQuery:
    def update(self, payload):
        raise RuntimeError("guilds write blocked")


def test_a_failed_timezone_read_falls_back_to_utc_without_raising(
        clean_db, monkeypatch, capsys):
    db = clean_db
    seed_alias(db, 200, "sam")
    configure_absence_channel(db)
    seed_war(db)
    bot, guild, absence = make_guild()
    message = make_message(guild, absence, "sam 2099-06-15")
    monkeypatch.setattr("cogs.absence.supabase", _BrokenTimezoneDB(db))

    run(watcher().on_message(message))

    entry = db.one("wars", channel_id=WAR_CHANNEL)["absent_list"][0]
    assert entry["start"] == "2099-06-15T00:00:00+00:00"
    assert "Absence timezone lookup failed" in capsys.readouterr().out


def test_a_failed_timezone_save_is_printed_and_reported_not_raised(
        clean_db, monkeypatch, capsys):
    db = clean_db
    configure_absence_channel(db)
    ctx = make_ctx(guild_id=GUILD, channel_id=ABSENCE_CHANNEL)
    monkeypatch.setattr("cogs.absence.supabase", _BrokenGuildsWriteDB(db))

    run(call(AbsenceWatcher.absence_group, watcher(), ctx, "timezone",
             args="Asia/Kolkata"))

    assert db.one("guilds", guild_id=GUILD).get("timezone") is None
    assert "Couldn't save" in ctx.texts[-1]
    assert "Absence timezone save failed" in capsys.readouterr().out

# ------------------------------------------------- author inference + days
#
# The parser resolves the author's own alias when the post names no player, and
# still lets a staff member name someone else in prose.


def test_author_fallback_excuses_an_aliased_author_and_counts_days(clean_db):
    db = clean_db
    seed_alias(db, 200, "fbw oofer")
    configure_absence_channel(db)
    seed_war(db)
    bot, guild, absence = make_guild()
    author = FakeMember(200, "FBW Oofer", administrator=False, guild=guild)
    today = datetime.now(timezone.utc).date()
    content = (f"Requesting a leave from {day_label(today)} to "
               f"{day_label(today + timedelta(days=3))}")
    message = make_message(guild, absence, content, author=author)

    run(watcher().on_message(message))

    war = db.one("wars", channel_id=WAR_CHANNEL)
    assert [(entry.get("name"), entry.get("id"))
            for entry in war["absent_list"]] == [("fbw oofer", 200)]
    entry = war["absent_list"][0]
    assert datetime.fromisoformat(entry["start"]).date() == today
    assert datetime.fromisoformat(entry["end"]).date() == today + timedelta(days=3)
    reply = " ".join(message.replies)
    assert "Excused" in reply
    assert "fbw oofer" in reply
    assert "4 days" in reply
    assert "UTC" in reply


def test_a_staff_post_naming_another_alias_uses_that_alias(clean_db):
    db = clean_db
    seed_alias(db, 200, "sam")
    seed_alias(db, 202, "staffer")
    configure_absence_channel(db)
    seed_war(db)
    bot, guild, absence = make_guild()
    author = FakeMember(202, "Staffer", administrator=False, guild=guild)
    today = datetime.now(timezone.utc).date()
    message = make_message(
        guild, absence, range_text("sam", today, today + timedelta(days=2)),
        author=author)

    run(watcher().on_message(message))

    war = db.one("wars", channel_id=WAR_CHANNEL)
    assert [(entry.get("name"), entry.get("id"))
            for entry in war["absent_list"]] == [("sam", 200)]
    reply = " ".join(message.replies)
    assert "Excused" in reply
    assert "sam" in reply
    assert "3 days" in reply
    assert "staffer" not in reply


def test_an_author_without_an_alias_gets_guidance_and_writes_nothing(clean_db):
    db = clean_db
    configure_absence_channel(db)
    seed_war(db)
    bot, guild, absence = make_guild()
    author = FakeMember(301, "NoAlias", administrator=False, guild=guild)
    message = make_message(
        guild, absence, "Requesting a leave from 18th to 21st", author=author)

    run(watcher().on_message(message))

    reply = "\n".join(message.replies)
    assert "alias" in reply.lower()
    assert "!alias add" in reply
    assert db.one("wars", channel_id=WAR_CHANNEL)["absent_list"] == []


def test_a_post_with_no_war_row_says_it_could_not_be_saved(clean_db):
    db = clean_db
    seed_alias(db, 200, "sam")
    configure_absence_channel(db)
    bot, guild, absence = make_guild()
    message = make_message(guild, absence, a_range())

    run(watcher().on_message(message))

    reply = " ".join(message.replies)
    assert "Couldn't save" in reply
    assert "sam" in reply
    assert "3 days" in reply
    assert "war" in reply.lower()
    assert "!war defence ends <time>" in reply
    assert "update" not in db.ops("wars")


# ---------------------------------------------------- pending across wars


def test_pending_absence_stays_on_the_players_team_not_another_active_war(clean_db):
    db = clean_db
    db.seed("teams", {"id": 1, "guild_id": GUILD, "name": "Alpha",
                      "war_channel_id": WAR_CHANNEL})
    db.seed("teams", {"id": 2, "guild_id": GUILD, "name": "Bravo",
                      "war_channel_id": WAR_CHANNEL_2})
    db.seed("team_players", {"team_id": 1, "discord_id": 500})
    db.seed("team_players", {"team_id": 2, "discord_id": 600})
    seed_alias(db, 500, "sam")
    seed_alias(db, 600, "bob")
    configure_absence_channel(db)
    seed_war(db, channel_id=WAR_CHANNEL, is_active=False)
    seed_war(db, channel_id=WAR_CHANNEL_2,
             missing_list=[{"name": "bob", "id": 600}])
    bot, guild, absence = make_guild(war_channels=(WAR_CHANNEL, WAR_CHANNEL_2))
    author = FakeMember(500, "Sam", administrator=False, guild=guild)
    message = make_message(guild, absence, a_range(), author=author)

    run(watcher().on_message(message))

    alpha = db.one("wars", channel_id=WAR_CHANNEL)
    bravo = db.one("wars", channel_id=WAR_CHANNEL_2)
    assert [(entry.get("name"), entry.get("id"))
            for entry in alpha["absent_list"]] == [("sam", 500)]
    assert alpha["missing_list"] == [
        {"name": "sam", "id": 200}, {"name": "bob", "id": 201}]
    assert bravo["absent_list"] == []
    assert bravo["missing_list"] == [{"name": "bob", "id": 600}]
    reply = " ".join(message.replies)
    assert "Saved" in reply
    assert "No active war" in reply
    assert "3 days" in reply
    assert "Excused" not in reply


def test_deleting_a_pending_post_revokes_it_from_the_inactive_war(clean_db):
    db = clean_db
    seed_alias(db, 200, "sam")
    configure_absence_channel(db)
    seed_war(db, is_active=False)
    bot, guild, absence = make_guild()
    message = make_message(guild, absence, a_range())
    run(watcher().on_message(message))
    assert db.one("wars", channel_id=WAR_CHANNEL)["absent_list"]

    run(watcher().on_raw_message_delete(RawEvent(message_id=message.id)))

    assert db.one("wars", channel_id=WAR_CHANNEL)["absent_list"] == []


def test_editing_a_pending_post_replaces_its_stored_period(clean_db):
    db = clean_db
    seed_alias(db, 200, "sam")
    configure_absence_channel(db)
    seed_war(db, is_active=False)
    bot, guild, absence = make_guild()
    today = datetime.now(timezone.utc).date()
    message = make_message(
        guild, absence, range_text("sam", today, today + timedelta(days=2)))
    run(watcher().on_message(message))
    old_end = db.one("wars", channel_id=WAR_CHANNEL)["absent_list"][0]["end"]

    new_end = today + timedelta(days=5)
    run(watcher().on_raw_message_edit(RawEvent(
        message_id=message.id,
        data={"content": range_text("sam", today, new_end)})))

    absent = db.one("wars", channel_id=WAR_CHANNEL)["absent_list"]
    assert len(absent) == 1
    assert absent[0]["message_id"] == message.id
    assert absent[0]["end"] != old_end


def test_deleting_a_post_revokes_entries_from_every_war_row(clean_db):
    db = clean_db
    seed_alias(db, 200, "sam")
    configure_absence_channel(db)
    seed_war(db, channel_id=WAR_CHANNEL)
    seed_war(db, channel_id=WAR_CHANNEL_2, is_active=False)
    bot, guild, absence = make_guild(war_channels=(WAR_CHANNEL, WAR_CHANNEL_2))
    message = make_message(guild, absence, a_range())
    run(watcher().on_message(message))
    assert db.one("wars", channel_id=WAR_CHANNEL)["absent_list"]
    assert db.one("wars", channel_id=WAR_CHANNEL_2)["absent_list"]

    run(watcher().on_raw_message_delete(RawEvent(message_id=message.id)))

    assert db.one("wars", channel_id=WAR_CHANNEL)["absent_list"] == []
    assert db.one("wars", channel_id=WAR_CHANNEL_2)["absent_list"] == []


# ---------------------------------------------------------------- backfill
#
# Startup backfill scans the absence channel's recent history so posts made
# while the bot was offline are tracked. The fake history is just a list.


class HistoryChannel(FakeChannel):
    """FakeChannel whose ``history()`` yields a fixed list of messages."""

    def __init__(self, *args, messages=(), error=None, **kwargs):
        super().__init__(*args, **kwargs)
        self.history_messages = list(messages)
        self.history_error = error
        self.history_calls = []

    def history(self, limit=100, after=None, oldest_first=False, **kwargs):
        self.history_calls.append(
            {"limit": limit, "after": after, "oldest_first": oldest_first})
        messages = list(self.history_messages)
        error = self.history_error

        async def iterator():
            if error is not None:
                raise error
            for item in messages:
                yield item

        return iterator()


class NoReadHistoryChannel(HistoryChannel):
    """A channel the bot can see but cannot read history from."""

    def permissions_for(self, member):
        return types.SimpleNamespace(read_message_history=False)


def make_backfill_guild(messages=(), error=None, **kwargs):
    bot, guild, _absence = make_guild(**kwargs)
    channel = HistoryChannel(
        ABSENCE_CHANNEL, guild=guild, name="absence",
        messages=messages, error=error)
    guild.add_channel(channel)
    return bot, guild, channel


def timed_message(guild, channel, content, author, created_at, **kwargs):
    message = make_message(guild, channel, content, author=author, **kwargs)
    message.created_at = created_at
    return message


def bot_author(guild, member_id=900):
    author = FakeMember(member_id, "Bot", administrator=False, guild=guild)
    author.bot = True
    return author


def forbidden_history():
    response = types.SimpleNamespace(status=403, reason="Forbidden")
    return discord.Forbidden(response, "Missing Access")


def test_backfill_applies_old_posts_silently_and_replies_once_to_recent(clean_db):
    db = clean_db
    seed_alias(db, 200, "fbw oofer")
    seed_alias(db, 201, "sam")
    configure_absence_channel(db)
    seed_war(db)
    now = datetime.now(timezone.utc)
    bot, guild, absence = make_backfill_guild()
    old_author = FakeMember(200, "FBW Oofer", administrator=False, guild=guild)
    recent_author = FakeMember(201, "Sam", administrator=False, guild=guild)
    today = now.date()
    old_content = (f"Requesting a leave from {day_label(today)} to "
                   f"{day_label(today + timedelta(days=3))}")
    recent_content = (f"I have sem exams From {day_label(today)} to "
                      f"{day_label(today + timedelta(days=2))}")
    old = timed_message(guild, absence, old_content, old_author,
                        now - timedelta(days=5))
    recent = timed_message(guild, absence, recent_content, recent_author,
                           now - timedelta(hours=1))
    ancient = timed_message(guild, absence, old_content, old_author,
                            now - timedelta(days=40))
    bot_message = timed_message(guild, absence, old_content,
                                bot_author(guild), now - timedelta(minutes=10))
    webhook = timed_message(guild, absence, old_content,
                            FakeMember(901, "Webhook", guild=guild),
                            now - timedelta(minutes=5))
    webhook.webhook_id = 12345
    chatter = timed_message(guild, absence, "thanks", recent_author,
                            now - timedelta(minutes=1))
    absence.history_messages = [ancient, old, recent, bot_message, webhook,
                               chatter]

    run(AbsenceWatcher(bot).backfill(now=now))

    war = db.one("wars", channel_id=WAR_CHANNEL)
    saved = {(entry.get("name"), entry.get("id"))
             for entry in war["absent_list"]}
    assert ("fbw oofer", 200) in saved
    assert ("sam", 201) in saved
    assert ancient.replies == []
    assert old.replies == []
    assert bot_message.replies == []
    assert webhook.replies == []
    assert chatter.replies == []
    reply = " ".join(recent.replies)
    assert "Excused" in reply
    assert "sam" in reply
    assert "3 days" in reply
    assert absence.history_calls[-1]["limit"] == 200
    assert absence.history_calls[-1]["oldest_first"] is True

    assert all(entry.get("message_id") != ancient.id
               for entry in war["absent_list"])
    before = [dict(entry) for entry in war["absent_list"]]
    replies_before = list(recent.replies)
    run(AbsenceWatcher(bot).backfill(now=now))
    assert db.one("wars", channel_id=WAR_CHANNEL)["absent_list"] == before
    assert recent.replies == replies_before


def test_backfill_skips_a_message_already_tracked_in_an_inactive_war(clean_db):
    db = clean_db
    seed_alias(db, 200, "sam")
    configure_absence_channel(db)
    seed_war(db)
    seed_war(db, channel_id=WAR_CHANNEL_2, is_active=False, absent_list=[{
        "name": "sam", "id": 200,
        "start": "2099-01-01T00:00:00+00:00",
        "end": "2099-01-02T23:59:59+00:00",
        "message_id": 777,
    }])
    now = datetime.now(timezone.utc)
    bot, guild, absence = make_backfill_guild()
    author = FakeMember(200, "Sam", administrator=False, guild=guild)
    message = timed_message(guild, absence, "sam 18th to 21st", author,
                            now - timedelta(hours=1), message_id=777)
    absence.history_messages = [message]

    run(AbsenceWatcher(bot).backfill(now=now))

    assert db.one("wars", channel_id=WAR_CHANNEL)["absent_list"] == []
    assert message.replies == []


def test_backfill_skips_a_non_premium_guild(clean_db):
    db = clean_db
    seed_alias(db, 200, "sam")
    configure_absence_channel(db, premium_status="expired",
                              trial_ends_at="2020-01-01T00:00:00+00:00")
    seed_war(db)
    now = datetime.now(timezone.utc)
    bot, guild, absence = make_backfill_guild()
    message = timed_message(guild, absence, "sam 18th to 21st",
                            FakeMember(200, "Sam", guild=guild),
                            now - timedelta(hours=1))
    absence.history_messages = [message]

    run(AbsenceWatcher(bot).backfill(now=now))

    assert db.one("wars", channel_id=WAR_CHANNEL)["absent_list"] == []
    assert message.replies == []
    assert absence.history_calls == []


def test_backfill_stops_when_history_cannot_be_read(clean_db, capsys):
    db = clean_db
    seed_alias(db, 200, "sam")
    configure_absence_channel(db)
    seed_war(db)
    now = datetime.now(timezone.utc)
    bot, guild, _absence = make_guild()
    channel = NoReadHistoryChannel(ABSENCE_CHANNEL, guild=guild, name="absence")
    guild.add_channel(channel)
    message = timed_message(guild, channel, "sam 18th to 21st",
                            FakeMember(200, "Sam", guild=guild),
                            now - timedelta(hours=1))
    channel.history_messages = [message]

    run(AbsenceWatcher(bot).backfill(now=now))

    assert db.one("wars", channel_id=WAR_CHANNEL)["absent_list"] == []
    assert message.replies == []
    assert channel.history_calls == []
    out = capsys.readouterr().out
    assert "Absence backfill guild 100" in out
    assert "read_message_history" in out


def test_backfill_never_raises_when_history_is_forbidden(clean_db, capsys):
    db = clean_db
    seed_alias(db, 200, "sam")
    configure_absence_channel(db)
    seed_war(db)
    now = datetime.now(timezone.utc)
    bot, guild, absence = make_backfill_guild(error=forbidden_history())

    run(AbsenceWatcher(bot).backfill(now=now))

    assert db.one("wars", channel_id=WAR_CHANNEL)["absent_list"] == []
    out = capsys.readouterr().out
    assert "Absence backfill guild 100" in out
    assert "history" in out.lower()


def test_cog_load_starts_one_backfill_and_unload_cancels_it(clean_db):
    async def scenario():
        cog = watcher()
        await cog.cog_load()
        first = cog._backfill_task
        assert first is not None
        await cog.cog_load()
        assert cog._backfill_task is first
        await cog.cog_unload()
        assert cog._backfill_task is None

    run(scenario())

# --------------------------------------------- review: ordering + status
#
# A comment is a Discord message; ids grow with time. An older backfill post
# must never replace a same-player entry that came from a newer message, and an
# ended period is never stored.


def test_backfill_does_not_replace_a_newer_tracked_absence_or_reply(clean_db):
    db = clean_db
    seed_alias(db, 200, "sam")
    configure_absence_channel(db)
    seed_war(db)
    now = datetime.now(timezone.utc)
    today = now.date()
    bot, guild, absence = make_backfill_guild()
    author = FakeMember(200, "Sam", administrator=False, guild=guild)
    newer = timed_message(
        guild, absence, range_text("sam", today, today + timedelta(days=2)),
        author, now - timedelta(minutes=10), message_id=2000)
    older = timed_message(
        guild, absence, range_text("sam", today, today + timedelta(days=6)),
        author, now - timedelta(hours=1), message_id=1000)
    # The restart scan sees both posts oldest-first: the older one is ignored
    # (newer tracked entry wins), the already-tracked newer one is skipped.
    absence.history_messages = [older, newer]

    run(AbsenceWatcher(bot).on_message(newer))
    assert len(newer.replies) == 1
    run(AbsenceWatcher(bot).backfill(now=now))

    war = db.one("wars", channel_id=WAR_CHANNEL)
    assert len(war["absent_list"]) == 1
    entry = war["absent_list"][0]
    assert entry["message_id"] == 2000
    assert datetime.fromisoformat(entry["end"]).date() == today + timedelta(days=2)
    assert older.replies == []
    assert len(newer.replies) == 1


def test_backfill_applies_an_older_post_when_no_newer_entry_exists(clean_db):
    db = clean_db
    seed_alias(db, 200, "sam")
    configure_absence_channel(db)
    seed_war(db)
    now = datetime.now(timezone.utc)
    today = now.date()
    bot, guild, absence = make_backfill_guild()
    author = FakeMember(200, "Sam", administrator=False, guild=guild)
    older = timed_message(
        guild, absence, range_text("sam", today, today + timedelta(days=3)),
        author, now - timedelta(days=2), message_id=1000)
    absence.history_messages = [older]

    run(AbsenceWatcher(bot).backfill(now=now))

    war = db.one("wars", channel_id=WAR_CHANNEL)
    assert [entry.get("message_id") for entry in war["absent_list"]] == [1000]
    assert older.replies == []


def test_backfill_keeps_a_dashboard_added_absence_without_a_message_id(clean_db):
    """A historical replay must not replace a current manual/dashboard entry."""
    db = clean_db
    seed_alias(db, 200, "sam")
    configure_absence_channel(db)
    seed_war(db)
    now = datetime.now(timezone.utc)
    today = now.date()
    original = {
        "name": "sam", "id": 200,
        "start": (now - timedelta(hours=1)).isoformat(),
        "end": (now + timedelta(days=2)).isoformat(),
        "raw": "Added in dashboard",
    }
    set_absence(db, WAR_CHANNEL, dict(original))
    bot, guild, absence = make_backfill_guild()
    author = FakeMember(200, "Sam", administrator=False, guild=guild)
    old_post = timed_message(
        guild, absence, range_text("sam", today, today + timedelta(days=5)),
        author, now - timedelta(hours=2), message_id=1000)
    absence.history_messages = [old_post]

    run(AbsenceWatcher(bot).backfill(now=now))

    war = db.one("wars", channel_id=WAR_CHANNEL)
    assert war["absent_list"] == [original]
    assert old_post.replies == []


def test_backfill_skips_an_ended_old_post(clean_db):
    db = clean_db
    seed_alias(db, 200, "sam")
    configure_absence_channel(db)
    seed_war(db)
    now = datetime.now(timezone.utc)
    today = now.date()
    bot, guild, absence = make_backfill_guild()
    author = FakeMember(200, "Sam", administrator=False, guild=guild)
    ended = timed_message(
        guild, absence,
        range_text("sam", today - timedelta(days=10),
                   today - timedelta(days=8)),
        author, now - timedelta(days=2), message_id=1000)
    absence.history_messages = [ended]

    run(AbsenceWatcher(bot).backfill(now=now))

    assert db.one("wars", channel_id=WAR_CHANNEL)["absent_list"] == []
    assert ended.replies == []


def test_a_channel_post_replaces_an_entry_without_a_numeric_message_id(clean_db):
    """Legacy/manual rows cannot out-rank a new post; the post replaces them."""
    db = clean_db
    seed_alias(db, 200, "sam")
    configure_absence_channel(db)
    seed_war(db)
    now = datetime.now(timezone.utc)
    set_absence(db, WAR_CHANNEL, {
        "name": "sam", "id": 200,
        "start": (now - timedelta(days=1)).isoformat(),
        "end": (now + timedelta(days=3)).isoformat(),
        "message_id": "manual",
    })
    bot, guild, absence = make_guild()
    message = make_message(guild, absence, a_range())

    run(watcher().on_message(message))

    absent = db.one("wars", channel_id=WAR_CHANNEL)["absent_list"]
    assert len(absent) == 1
    assert absent[0]["message_id"] == message.id
    assert "Excused" in "\n".join(message.replies)


def test_a_channel_post_replaces_a_manual_undated_excuse(clean_db):
    """A staff `!war absent add` row is replaced by the player's dated post."""
    db = clean_db
    seed_alias(db, 200, "sam")
    configure_absence_channel(db)
    seed_war(db)
    NOW = datetime.now(timezone.utc)
    set_absence(db, WAR_CHANNEL, {"name": "sam", "id": 200})
    bot, guild, absence = make_guild()
    message = make_message(
        guild, absence,
        range_text("sam", NOW.date(), NOW.date() + timedelta(days=2)))

    run(watcher().on_message(message))

    absent = db.one("wars", channel_id=WAR_CHANNEL)["absent_list"]
    assert len(absent) == 1
    assert absent[0]["message_id"] == message.id
    assert absent[0]["start"].startswith(NOW.date().isoformat())
    missing = db.one("wars", channel_id=WAR_CHANNEL)["missing_list"]
    assert all(item["name"] != "sam" for item in missing)
    assert any(item["name"] == "bob" for item in missing)
    assert "Excused" in "\n".join(message.replies)


# ------------------------------------------------ review: future / ended


def test_a_future_absence_is_saved_not_excused_and_says_when_it_starts(clean_db):
    db = clean_db
    seed_alias(db, 200, "sam")
    configure_absence_channel(db)
    seed_war(db)
    bot, guild, absence = make_guild()
    today = datetime.now(timezone.utc).date()
    start = today + timedelta(days=3)
    end = today + timedelta(days=5)
    message = make_message(guild, absence, range_text("sam", start, end))

    run(watcher().on_message(message))

    war = db.one("wars", channel_id=WAR_CHANNEL)
    assert [entry["name"] for entry in war["absent_list"]] == ["sam"]
    assert any(item["name"] == "sam" for item in war["missing_list"])
    reply = " ".join(message.replies)
    assert "Excused" not in reply
    assert "Saved" in reply
    assert "It starts" in reply
    assert f"{start.day} {start.strftime('%b')}" in reply
    assert "3 days" in reply


def test_a_future_absence_pending_between_wars_says_no_active_war(clean_db):
    db = clean_db
    seed_alias(db, 200, "sam")
    configure_absence_channel(db)
    seed_war(db, is_active=False)
    bot, guild, absence = make_guild()
    today = datetime.now(timezone.utc).date()
    message = make_message(
        guild, absence,
        range_text("sam", today + timedelta(days=3), today + timedelta(days=5)))

    run(watcher().on_message(message))

    reply = " ".join(message.replies)
    assert "Saved" in reply
    assert "It starts" in reply
    assert "No active war" in reply
    assert "3 days" in reply
    assert "Excused" not in reply


def test_a_live_post_for_an_ended_period_is_not_saved_and_says_so(clean_db):
    db = clean_db
    seed_alias(db, 200, "sam")
    configure_absence_channel(db)
    seed_war(db)
    bot, guild, absence = make_guild()
    today = datetime.now(timezone.utc).date()
    message = make_message(
        guild, absence,
        range_text("sam", today - timedelta(days=5), today - timedelta(days=3)))

    run(watcher().on_message(message))

    war = db.one("wars", channel_id=WAR_CHANNEL)
    assert war["absent_list"] == []
    assert any(item["name"] == "sam" for item in war["missing_list"])
    reply = " ".join(message.replies)
    assert "already ended" in reply
    assert "wasn't saved" in reply
    assert "sam" in reply
    assert "3 days" in reply
    assert "update" not in db.ops("wars")


def test_a_single_day_absence_says_one_day(clean_db):
    db = clean_db
    seed_alias(db, 200, "sam")
    configure_absence_channel(db)
    seed_war(db)
    bot, guild, absence = make_guild()
    message = make_message(guild, absence, a_range(days=0))

    run(watcher().on_message(message))

    reply = " ".join(message.replies)
    assert "Excused" in reply
    assert "1 day" in reply
    assert "1 days" not in reply


# ---------------------------------------------------- review: raw edits


def test_editing_an_author_fallback_post_replaces_period_and_replies(clean_db):
    db = clean_db
    seed_alias(db, 200, "fbw oofer")
    configure_absence_channel(db)
    seed_war(db)
    bot, guild, absence = make_guild()
    today = datetime.now(timezone.utc).date()
    author = FakeMember(200, "FBW Oofer", administrator=False, guild=guild)
    original = (f"Requesting a leave from {day_label(today)} to "
                f"{day_label(today + timedelta(days=2))}")
    message = make_message(guild, absence, original, author=author)
    run(watcher().on_message(message))
    assert len(message.replies) == 1
    old_end = db.one("wars", channel_id=WAR_CHANNEL)["absent_list"][0]["end"]

    new_content = (f"Requesting a leave from {day_label(today)} to "
                   f"{day_label(today + timedelta(days=5))}")
    run(watcher().on_raw_message_edit(RawEvent(
        message_id=message.id, data={"content": new_content},
        cached_message=message)))

    absent = db.one("wars", channel_id=WAR_CHANNEL)["absent_list"]
    assert len(absent) == 1
    assert absent[0]["name"] == "fbw oofer"
    assert absent[0]["message_id"] == message.id
    assert absent[0]["end"] != old_end
    assert datetime.fromisoformat(absent[0]["end"]).date() == today + timedelta(days=5)
    assert len(message.replies) == 2
    reply = message.replies[-1]
    assert "Excused" in reply
    assert "fbw oofer" in reply
    assert "6 days" in reply


def test_an_edit_fetches_the_post_when_nothing_is_cached(clean_db):
    db = clean_db
    seed_alias(db, 200, "sam")
    configure_absence_channel(db)
    seed_war(db)
    bot, guild, absence = make_guild()
    today = datetime.now(timezone.utc).date()
    message = make_message(guild, absence, a_range())
    run(watcher().on_message(message))
    absence.sent_messages.append(message)  # the fake channel's history

    new_content = range_text("sam", today, today + timedelta(days=5))
    run(AbsenceWatcher(bot).on_raw_message_edit(RawEvent(
        message_id=message.id, data={"content": new_content})))

    absent = db.one("wars", channel_id=WAR_CHANNEL)["absent_list"]
    assert len(absent) == 1
    assert datetime.fromisoformat(absent[0]["end"]).date() == today + timedelta(days=5)
    assert len(message.replies) == 2


def test_a_failed_non_blank_edit_keeps_the_old_entry_and_replies(clean_db):
    db = clean_db
    seed_alias(db, 200, "sam")
    configure_absence_channel(db)
    seed_war(db)
    bot, guild, absence = make_guild()
    message = make_message(guild, absence, a_range())
    run(watcher().on_message(message))
    old_end = db.one("wars", channel_id=WAR_CHANNEL)["absent_list"][0]["end"]

    run(watcher().on_raw_message_edit(RawEvent(
        message_id=message.id, data={"content": "sam not a date"},
        cached_message=message)))

    absent = db.one("wars", channel_id=WAR_CHANNEL)["absent_list"]
    assert len(absent) == 1
    assert absent[0]["end"] == old_end
    assert len(message.replies) == 2
    assert "date" in message.replies[-1].lower()


def test_an_edit_keeps_the_old_entry_when_the_author_cannot_be_resolved(
        clean_db, capsys):
    db = clean_db
    seed_alias(db, 200, "fbw oofer")
    configure_absence_channel(db)
    seed_war(db)
    bot, guild, absence = make_guild()
    today = datetime.now(timezone.utc).date()
    author = FakeMember(200, "FBW Oofer", administrator=False, guild=guild)
    content = (f"Requesting a leave from {day_label(today)} to "
               f"{day_label(today + timedelta(days=2))}")
    message = make_message(guild, absence, content, author=author)
    run(watcher().on_message(message))
    old_end = db.one("wars", channel_id=WAR_CHANNEL)["absent_list"][0]["end"]

    new_content = (f"Requesting a leave from {day_label(today)} to "
                   f"{day_label(today + timedelta(days=5))}")
    run(watcher().on_raw_message_edit(RawEvent(
        message_id=message.id, data={"content": new_content})))

    absent = db.one("wars", channel_id=WAR_CHANNEL)["absent_list"]
    assert len(absent) == 1
    assert absent[0]["end"] == old_end
    assert len(message.replies) == 1
    assert "Absence edit fetch failed" in capsys.readouterr().out


def test_a_blank_edit_still_revokes_the_absence(clean_db):
    db = clean_db
    seed_alias(db, 200, "sam")
    configure_absence_channel(db)
    seed_war(db)
    bot, guild, absence = make_guild()
    message = make_message(guild, absence, a_range())
    run(watcher().on_message(message))

    run(watcher().on_raw_message_edit(RawEvent(
        message_id=message.id, data={"content": "   "},
        cached_message=message)))

    assert db.one("wars", channel_id=WAR_CHANNEL)["absent_list"] == []
    assert len(message.replies) == 1


def test_editing_to_another_player_revokes_the_old_entry(clean_db):
    db = clean_db
    seed_alias(db, 200, "sam")
    seed_alias(db, 201, "bob")
    configure_absence_channel(db)
    seed_war(db)
    bot, guild, absence = make_guild()
    today = datetime.now(timezone.utc).date()
    message = make_message(
        guild, absence, range_text("sam", today, today + timedelta(days=2)))
    run(watcher().on_message(message))

    run(watcher().on_raw_message_edit(RawEvent(
        message_id=message.id,
        data={"content": range_text("bob", today, today + timedelta(days=2))},
        cached_message=message)))

    absent = db.one("wars", channel_id=WAR_CHANNEL)["absent_list"]
    assert [entry["name"] for entry in absent] == ["bob"]
