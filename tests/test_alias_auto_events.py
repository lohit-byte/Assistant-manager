"""Integration tests for the automatic alias sync at the bot layer.

These drive the real event handlers and helpers in `bot/main.py` against the
offline fakes, so the end-to-end behaviour (scheduling, coalescing, safety
aborts, notices) is covered rather than only the pure planner.

Run with:  python3 -m pytest tests/test_alias_auto_events.py -q
"""

import asyncio

import pytest

from fakes import FakeChannel, FakeGuild, FakeMember, FakeRole, run

import main as botmain


# ------------------------------------------------------------------ helpers


@pytest.fixture(autouse=True)
def clean_alias_state():
    """Reset the module-level alias scheduling state between tests."""
    for task in list(botmain._alias_tasks.values()):
        task.cancel()
    botmain._alias_tasks.clear()
    botmain._alias_locks.clear()
    botmain._alias_notices.clear()
    botmain._alias_skip_log.clear()
    yield
    for task in list(botmain._alias_tasks.values()):
        task.cancel()
    botmain._alias_tasks.clear()
    botmain._alias_locks.clear()
    botmain._alias_notices.clear()
    botmain._alias_skip_log.clear()


def _member(member_id=1, name="Sam", roles=(), guild=None):
    member = FakeMember(member_id, name, guild=guild, administrator=False)
    member.roles = list(roles)
    return member


def _guild(members=(), roles=(), guild_id=100, chunked=True, member_count=None):
    guild = FakeGuild(guild_id)
    guild.roles = list(roles)
    guild.members = list(members)
    guild.chunked = chunked
    guild.member_count = len(guild.members) if member_count is None else member_count
    for member in guild.members:
        member.guild = guild
    return guild


def _team(db, team_id=1, role_id=10, channel_id=500, guild_id=100):
    db.seed("teams", {
        "id": team_id,
        "guild_id": guild_id,
        "team_role_id": role_id,
        "war_channel_id": channel_id,
        "race_channel_id": None,
    })


def _alias(db, member_id, name, guild_id=100):
    db.seed("aliases", {
        "guild_id": guild_id,
        "discord_id": member_id,
        "alias_name": name,
    })


def _alias_names(db):
    return {row["alias_name"] for row in db.rows("aliases")}


def _channel_bot(monkeypatch, *channels):
    """Point bot.get_channel at the supplied FakeChannels by id."""
    by_id = {channel.id: channel for channel in channels}
    monkeypatch.setattr(botmain.bot, "get_channel", lambda channel_id: by_id.get(channel_id))


def _fast_scheduler(monkeypatch):
    """Keep the real scheduler/runner but drop the 3 s onboarding delay."""
    real = botmain._schedule_alias_sync

    def schedule(guild, notice=None, delay=0):
        return real(guild, notice, delay=0)

    monkeypatch.setattr(botmain, "_schedule_alias_sync", schedule)


async def _drain_alias_tasks():
    """Await every scheduled alias pass until the queue is empty."""
    for _ in range(100):
        pending = [task for task in botmain._alias_tasks.values() if not task.done()]
        if not pending:
            await asyncio.sleep(0)
            if not botmain._alias_tasks:
                return
            continue
        await asyncio.gather(*pending)
        await asyncio.sleep(0)
    raise AssertionError("scheduled alias tasks did not finish")


# --------------------------------------------------------------- event flow


def test_member_join_adds_alias_silently(clean_db, monkeypatch):
    db = clean_db
    role = FakeRole(10, "Alpha")
    _team(db, role_id=10, channel_id=500)
    guild = _guild(roles=[role])
    member = _member(1, "Sam", [role], guild=guild)
    guild.members.append(member)
    guild.member_count = 1
    channel = FakeChannel(500, guild=guild)
    guild.add_channel(channel)
    _channel_bot(monkeypatch, channel)
    _fast_scheduler(monkeypatch)

    async def scenario():
        await botmain.on_member_join(member)
        await _drain_alias_tasks()

    run(scenario())

    assert db.one("aliases", guild_id=100, discord_id=1)["alias_name"] == "sam"
    assert channel.messages == []


def test_lost_team_role_removes_alias_and_posts_one_notice(clean_db, monkeypatch):
    db = clean_db
    role = FakeRole(10, "Alpha")
    _team(db, role_id=10, channel_id=500)
    stayer = _member(3, "Trey", [role])
    guild = _guild(members=[stayer], roles=[role])
    after = _member(1, "Sam", [], guild=guild)
    before = _member(1, "Sam", [role], guild=guild)
    guild.members.append(after)
    guild.member_count = 2
    _alias(db, 1, "sam")
    channel = FakeChannel(500, guild=guild)
    guild.add_channel(channel)
    _channel_bot(monkeypatch, channel)
    _fast_scheduler(monkeypatch)

    async def scenario():
        await botmain.on_member_update(before, after)
        await _drain_alias_tasks()

    run(scenario())

    assert db.one("aliases", guild_id=100, discord_id=1) is None
    assert len(channel.messages) == 1
    text = channel.messages[0][0]
    assert "lost the" in text
    assert role.name in text
    assert "sam" in text
    assert "war lists updated" in text


def test_member_remove_says_left_the_server_without_pinging(clean_db, monkeypatch):
    db = clean_db
    role = FakeRole(10, "Alpha")
    _team(db, role_id=10, channel_id=500)
    stayer = _member(3, "Trey", [role])
    guild = _guild(members=[stayer], roles=[role])
    leaver = _member(2, "Bob", [role], guild=guild)
    _alias(db, 2, "bob")
    channel = FakeChannel(500, guild=guild)
    guild.add_channel(channel)
    _channel_bot(monkeypatch, channel)
    _fast_scheduler(monkeypatch)

    async def scenario():
        await botmain.on_member_remove(leaver)
        await _drain_alias_tasks()

    run(scenario())

    assert db.one("aliases", guild_id=100, discord_id=2) is None
    assert len(channel.messages) == 1
    text = channel.messages[0][0]
    assert "left the server" in text
    assert "bob" in text
    assert "war lists updated" in text
    assert leaver.mention not in text


def test_gained_team_role_adds_alias_without_a_removal_notice(clean_db, monkeypatch):
    db = clean_db
    role = FakeRole(10, "Alpha")
    _team(db, role_id=10, channel_id=500)
    guild = _guild(roles=[role])
    before = _member(1, "Sam", [], guild=guild)
    after = _member(1, "Sam", [role], guild=guild)
    guild.members.append(after)
    guild.member_count = 1
    channel = FakeChannel(500, guild=guild)
    guild.add_channel(channel)
    _channel_bot(monkeypatch, channel)
    _fast_scheduler(monkeypatch)

    async def scenario():
        await botmain.on_member_update(before, after)
        await _drain_alias_tasks()

    run(scenario())

    assert db.one("aliases", guild_id=100, discord_id=1)["alias_name"] == "sam"
    assert channel.messages == []


def test_rapid_role_changes_coalesce_into_one_pass(clean_db, monkeypatch):
    db = clean_db
    role = FakeRole(10, "Alpha")
    _team(db, role_id=10, channel_id=500)
    guild = _guild(roles=[role])
    member = _member(1, "Sam", [role], guild=guild)
    guild.members.append(member)
    calls = []
    real_run = botmain._run_alias_sync

    async def counting_run(guild_arg, notices=None):
        # The runner no longer passes notices: they live in the module queue
        # until a pass consumes them, so a sweep can deliver them too.
        calls.append(list(botmain._alias_notices.get(guild_arg.id, [])))
        await real_run(guild_arg)

    monkeypatch.setattr(botmain, "_run_alias_sync", counting_run)

    async def scenario():
        botmain._schedule_alias_sync(guild, {"discord_id": 1, "kind": "left"}, delay=0)
        botmain._schedule_alias_sync(guild, {"discord_id": 2, "kind": "left"}, delay=0)
        assert len(botmain._alias_tasks) == 1
        await _drain_alias_tasks()

    run(scenario())

    assert len(calls) == 1
    assert len(calls[0]) == 2


def test_multi_team_member_keeps_alias_after_losing_one_role(clean_db, monkeypatch):
    db = clean_db
    role_a = FakeRole(10, "Alpha")
    role_b = FakeRole(20, "Bravo")
    _team(db, team_id=1, role_id=10, channel_id=500)
    _team(db, team_id=2, role_id=20, channel_id=501)
    guild = _guild(roles=[role_a, role_b])
    after = _member(1, "Sam", [role_b], guild=guild)
    before = _member(1, "Sam", [role_a, role_b], guild=guild)
    guild.members.append(after)
    guild.member_count = 1
    _alias(db, 1, "sam")
    channel_a = FakeChannel(500, guild=guild)
    channel_b = FakeChannel(501, guild=guild)
    guild.add_channel(channel_a)
    guild.add_channel(channel_b)
    _channel_bot(monkeypatch, channel_a, channel_b)
    _fast_scheduler(monkeypatch)

    async def scenario():
        await botmain.on_member_update(before, after)
        await _drain_alias_tasks()

    run(scenario())

    assert db.one("aliases", guild_id=100, discord_id=1)["alias_name"] == "sam"
    assert channel_a.messages == []
    assert channel_b.messages == []


# ------------------------------------------------------------------ safety


def test_non_premium_guild_skips_the_pass(clean_db, monkeypatch):
    db = clean_db
    db.rows("guilds")[0]["premium_status"] = "free"
    role = FakeRole(10, "Alpha")
    _team(db, role_id=10, channel_id=500)
    member = _member(1, "Sam", [role])
    guild = _guild(members=[member], roles=[role])
    _alias(db, 2, "departed")
    channel = FakeChannel(500, guild=guild)
    guild.add_channel(channel)
    _channel_bot(monkeypatch, channel)

    async def scenario():
        await botmain._run_alias_sync(guild)

    run(scenario())

    assert _alias_names(db) == {"departed"}
    assert channel.messages == []


def test_incomplete_member_cache_skips_destructive_pass(clean_db, monkeypatch):
    db = clean_db
    role = FakeRole(10, "Alpha")
    _team(db, role_id=10, channel_id=500)
    member = _member(1, "Sam", [role])
    guild = _guild(members=[member], roles=[role], chunked=False, member_count=1000)

    async def partial_chunk():
        # Discord answered with only part of the member list; chunked stays
        # False, which is what must stop the destructive pass.
        guild.chunked = False

    guild.chunk = partial_chunk
    _alias(db, 2, "departed")
    channel = FakeChannel(500, guild=guild)
    guild.add_channel(channel)
    _channel_bot(monkeypatch, channel)

    async def scenario():
        await botmain._run_alias_sync(guild)

    run(scenario())

    assert guild.chunked is False
    assert _alias_names(db) == {"departed"}
    assert channel.messages == []


def test_deleted_configured_team_role_aborts_the_pass(clean_db, monkeypatch):
    db = clean_db
    _team(db, role_id=10, channel_id=500)
    guild = _guild(members=[_member(1, "Sam", [])], roles=[])
    _alias(db, 2, "departed")
    channel = FakeChannel(500, guild=guild)
    guild.add_channel(channel)
    _channel_bot(monkeypatch, channel)

    scope = {"role_ids": {10}, "roster_ids": set(), "captain_ids": set(),
             "teams": [{"id": 1, "team_role_id": 10, "war_channel_id": 500}]}
    assert botmain._alias_scope(guild, scope) is None

    async def scenario():
        await botmain._run_alias_sync(guild)

    run(scenario())

    assert _alias_names(db) == {"departed"}
    assert channel.messages == []


def test_sweep_removes_departed_alias_without_a_notice(clean_db, monkeypatch):
    db = clean_db
    role = FakeRole(10, "Alpha")
    _team(db, role_id=10, channel_id=500)
    present = _member(3, "Trey", [role])
    guild = _guild(members=[present], roles=[role])
    _alias(db, 2, "departed")
    _alias(db, 3, "trey")
    channel = FakeChannel(500, guild=guild)
    guild.add_channel(channel)
    _channel_bot(monkeypatch, channel)

    async def scenario():
        await botmain._run_alias_sync(guild)

    run(scenario())

    assert _alias_names(db) == {"trey"}
    assert channel.messages == []
