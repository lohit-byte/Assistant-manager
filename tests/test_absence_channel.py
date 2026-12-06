"""Offline tests for the absence-channel cog (no Discord, no network).

The cog watches one configured channel, parses dated absence posts and excuses
the named players in every active war of the guild. The database is the shared
``FakeDB`` from ``tests/conftest.py`` and the Discord surface is ``tests/fakes``.
"""

from datetime import datetime, timedelta, timezone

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
                 data=None):
        self.guild_id = guild_id
        self.channel_id = channel_id
        self.message_id = message_id
        self.data = data or {}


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
        "message_id": 4242,
    })
    bot, guild, absence = make_guild()
    message = make_message(guild, absence, a_range())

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


def test_a_post_without_an_active_war_says_so_and_stores_nothing(clean_db):
    db = clean_db
    seed_alias(db, 200, "sam")
    configure_absence_channel(db)
    seed_war(db, is_active=False)
    bot, guild, absence = make_guild()
    message = make_message(guild, absence, a_range())

    run(watcher().on_message(message))

    assert "No active war" in "\n".join(message.replies)
    assert "update" not in db.ops("wars")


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
