"""Alias rename engine: DB apply path, reconcile ordering and bot notices.

Covers requirement 3/4/6/7: in-place alias renames with war-data migration,
safe ordering for chains/swaps and failures, allow_removals safety, the
automatic sweep and the on_member_update trigger.

Run with:  python3 -m pytest tests/test_alias_rename_engine.py -q
"""

import asyncio

import pytest

import fakes as fakes_mod
from fakes import FakeChannel, FakeGuild, FakeMember, FakeRole, run

import database
import main as botmain


@pytest.fixture(autouse=True)
def _clean_alias_state():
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


# ------------------------------------------------------------------ helpers


def _member(member_id, display_name, role_ids=(), username=None):
    return {
        "discord_id": member_id,
        "display_name": display_name,
        "username": (display_name.lower() if username is None
                     else username),
        "role_ids": list(role_ids),
        "bot": False,
    }


def _scope(role_ids=(), teams=()):
    role_ids = set(role_ids)
    return {
        "role_ids": role_ids,
        "roster_ids": set(),
        "captain_ids": set(),
        "captains_ok": True,
        "team_count": len(teams),
        "teams": list(teams),
    }


def _team(db, team_id=1, role_id=10, channel_id=500, guild_id=100):
    db.seed("teams", {
        "id": team_id,
        "guild_id": guild_id,
        "team_role_id": role_id,
        "war_channel_id": channel_id,
        "race_channel_id": None,
    })


def _fake_member(member_id, display_name, roles=(), guild=None,
                 username=None):
    member = FakeMember(member_id, display_name, name=username, guild=guild,
                        administrator=False)
    member.roles = list(roles)
    return member


def _guild(members=(), roles=(), guild_id=100):
    guild = FakeGuild(guild_id)
    guild.roles = list(roles)
    guild.members = list(members)
    guild.chunked = True
    guild.member_count = len(guild.members)
    for member in guild.members:
        member.guild = guild
    return guild


def _channel_bot(monkeypatch, *channels):
    by_id = {channel.id: channel for channel in channels}
    monkeypatch.setattr(botmain.bot, "get_channel",
                        lambda channel_id: by_id.get(channel_id))


def _fast_scheduler(monkeypatch):
    real = botmain._schedule_alias_sync

    def schedule(guild, notice=None, delay=0):
        return real(guild, notice, delay=0)

    monkeypatch.setattr(botmain, "_schedule_alias_sync", schedule)


async def _drain_alias_tasks():
    for _ in range(100):
        pending = [task for task in botmain._alias_tasks.values()
                   if not task.done()]
        if not pending:
            await asyncio.sleep(0)
            if not botmain._alias_tasks:
                return
            continue
        await asyncio.gather(*pending)
        await asyncio.sleep(0)
    raise AssertionError("scheduled alias tasks did not finish")


def _war(db, channel_id=500, **overrides):
    row = {
        "guild_id": 100,
        "channel_id": channel_id,
        "is_active": True,
        "attack_counts": {},
        "missing_list": [],
        "absent_list": [],
        "missing_excluded": [],
    }
    row.update(overrides)
    db.seed("wars", row)
    return row


# ------------------------------------------------------- apply_alias_renames


def test_apply_alias_renames_migrates_war_data_and_returns_renamed(clean_db):
    db = clean_db
    db.seed("aliases", {"guild_id": 100, "discord_id": 1,
                        "alias_name": "old"})
    _war(db, attack_counts={"old": 3, "other": 1},
         missing_list=[{"id": 1, "name": "old"}],
         absent_list=["old"], missing_excluded=["OLD"])

    result = database.apply_alias_renames(
        100, [{"discord_id": 1, "old": "old", "new": "new"}])

    assert result == [{"discord_id": 1, "old": "old", "new": "new"}]
    assert db.one("aliases", guild_id=100, discord_id=1)["alias_name"] == "new"
    war = db.one("wars", guild_id=100, channel_id=500)
    assert war["attack_counts"] == {"new": 3, "other": 1}
    assert war["missing_list"] == [{"id": 1, "name": "new"}]
    assert war["absent_list"] == ["new"]
    assert war["missing_excluded"] == ["new"]


def test_apply_alias_renames_handles_a_swap_without_losing_war_counts(clean_db):
    db = clean_db
    db.seed("aliases", {"guild_id": 100, "discord_id": 1,
                        "alias_name": "alice"})
    db.seed("aliases", {"guild_id": 100, "discord_id": 2,
                        "alias_name": "bob"})
    _war(db, attack_counts={"alice": 1, "bob": 2},
         missing_list=["alice"], absent_list=["bob"])

    result = database.apply_alias_renames(100, [
        {"discord_id": 1, "old": "alice", "new": "bob"},
        {"discord_id": 2, "old": "bob", "new": "alice"},
    ])

    assert result == [
        {"discord_id": 1, "old": "alice", "new": "bob"},
        {"discord_id": 2, "old": "bob", "new": "alice"},
    ]
    assert db.one("aliases", guild_id=100, discord_id=1)["alias_name"] == "bob"
    assert db.one("aliases", guild_id=100, discord_id=2)["alias_name"] == "alice"
    assert {row["alias_name"] for row in db.rows("aliases")} == {"alice", "bob"}
    war = db.one("wars", guild_id=100, channel_id=500)
    assert war["attack_counts"] == {"bob": 1, "alice": 2}
    assert war["missing_list"] == ["bob"]
    assert war["absent_list"] == ["alice"]


def test_apply_alias_renames_orders_a_chain_and_keeps_each_players_war_data(
        clean_db):
    db = clean_db
    db.seed("aliases", {"guild_id": 100, "discord_id": 1,
                        "alias_name": "a"})
    db.seed("aliases", {"guild_id": 100, "discord_id": 2,
                        "alias_name": "b"})
    _war(db, attack_counts={"a": 1, "b": 2}, missing_list=["a", "b"])

    result = database.apply_alias_renames(100, [
        {"discord_id": 1, "old": "a", "new": "b"},
        {"discord_id": 2, "old": "b", "new": "c"},
    ])

    assert result == [
        {"discord_id": 1, "old": "a", "new": "b"},
        {"discord_id": 2, "old": "b", "new": "c"},
    ]
    assert db.one("aliases", guild_id=100, discord_id=1)["alias_name"] == "b"
    assert db.one("aliases", guild_id=100, discord_id=2)["alias_name"] == "c"
    war = db.one("wars", guild_id=100, channel_id=500)
    assert war["attack_counts"] == {"b": 1, "c": 2}
    assert war["missing_list"] == ["b", "c"]


def test_apply_alias_renames_skips_a_target_held_by_another_row(clean_db):
    db = clean_db
    db.seed("aliases", {"guild_id": 100, "discord_id": 1,
                        "alias_name": "old"})
    db.seed("aliases", {"guild_id": 100, "discord_id": 2,
                        "alias_name": "taken"})

    result = database.apply_alias_renames(
        100, [{"discord_id": 1, "old": "old", "new": "taken"}])

    assert result == []
    assert db.one("aliases", guild_id=100, discord_id=1)["alias_name"] == "old"
    assert db.one("aliases", guild_id=100, discord_id=2)["alias_name"] == "taken"


def test_apply_alias_renames_rolls_back_a_failed_swap(clean_db, monkeypatch):
    db = clean_db
    db.seed("aliases", {"guild_id": 100, "discord_id": 1,
                        "alias_name": "alice"})
    db.seed("aliases", {"guild_id": 100, "discord_id": 2,
                        "alias_name": "bob"})
    _war(db, attack_counts={"alice": 1, "bob": 2})
    original_execute = fakes_mod._Query.execute

    def flaky_execute(query):
        if query.name == "aliases" and query.op == "update":
            current = dict(query.filters).get("alias_name", "")
            if (str(current).startswith("__alias_tmp_")
                    and query.payload.get("alias_name") == "bob"):
                raise RuntimeError("swap interrupted")
        return original_execute(query)

    monkeypatch.setattr(fakes_mod._Query, "execute", flaky_execute)

    result = database.apply_alias_renames(100, [
        {"discord_id": 1, "old": "alice", "new": "bob"},
        {"discord_id": 2, "old": "bob", "new": "alice"},
    ])

    assert result == []
    assert db.one("aliases", guild_id=100, discord_id=1)["alias_name"] == "alice"
    assert db.one("aliases", guild_id=100, discord_id=2)["alias_name"] == "bob"
    assert {row["alias_name"] for row in db.rows("aliases")} == {"alice", "bob"}
    war = db.one("wars", guild_id=100, channel_id=500)
    assert war["attack_counts"] == {"alice": 1, "bob": 2}


# ------------------------------------------------- auto_reconcile ordering


def test_auto_reconcile_does_not_rename_onto_a_name_freed_only_by_skipped_removal(
        clean_db):
    db = clean_db
    # Row 9 is absent from the member cache; with removals off its name is kept.
    db.seed("aliases", {"guild_id": 100, "discord_id": 9,
                        "alias_name": "sam"})
    db.seed("aliases", {"guild_id": 100, "discord_id": 1,
                        "alias_name": "old", "managed_by": "auto"})

    result = database.auto_reconcile_aliases(
        100, [_member(1, "Sam", [10])], _scope({10}), allow_removals=False)

    assert result["removals_skipped"] is True
    assert result["removed"] == []
    assert result["renamed"] == []
    assert result["conflicts"] == [{"discord_id": 1, "display_name": "sam"}]
    assert {row["alias_name"] for row in db.rows("aliases")} == {"sam", "old"}
    assert db.one("aliases", guild_id=100, discord_id=1)["alias_name"] == "old"


def test_failed_rename_does_not_abort_adds_removals_and_retries_next_pass(
        clean_db, monkeypatch):
    db = clean_db
    db.seed("aliases", {"guild_id": 100, "discord_id": 1,
                        "alias_name": "old", "managed_by": "auto"})
    db.seed("aliases", {"guild_id": 100, "discord_id": 9,
                        "alias_name": "gone", "managed_by": "auto"})
    members = [
        _member(1, "New", [10]),
        _member(2, "Bob", [10]),
        _member(3, "Old", [10]),
    ]
    scope = _scope({10}, [{"id": 1, "team_role_id": 10,
                           "war_channel_id": 500}])
    original_execute = fakes_mod._Query.execute
    state = {"fail": True}

    def flaky_execute(query):
        if (state["fail"] and query.name == "aliases"
                and query.op == "update"
                and query.payload.get("alias_name") == "new"):
            raise RuntimeError("rename write failed")
        return original_execute(query)

    monkeypatch.setattr(fakes_mod._Query, "execute", flaky_execute)

    first = database.auto_reconcile_aliases(100, members, scope)

    assert first["disabled"] is None
    assert first["renamed"] == []
    # The safe add still lands and the departed row still goes away.
    assert first["added"] == [{"discord_id": 2, "alias_name": "bob"}]
    assert first["removed"] == [{"discord_id": 9, "alias_name": "gone"}]
    assert first["removed_count"] == 1
    # Member 3's "old" cannot be added yet: the failed rename still holds it.
    assert {row["alias_name"] for row in db.rows("aliases")} == {"old", "bob"}

    state["fail"] = False
    second = database.auto_reconcile_aliases(100, members, scope)

    assert second["disabled"] is None
    assert second["renamed"] == [
        {"discord_id": 1, "old": "old", "new": "new"}]
    assert second["added"] == [{"discord_id": 3, "alias_name": "old"}]
    assert db.one("aliases", guild_id=100, discord_id=1)["alias_name"] == "new"
    assert db.one("aliases", guild_id=100, discord_id=2)["alias_name"] == "bob"
    assert db.one("aliases", guild_id=100, discord_id=3)["alias_name"] == "old"


# ------------------------------------------------------- bot trigger/notices


def test_sweep_catches_an_offline_rename_and_posts_the_line(
        clean_db, monkeypatch):
    db = clean_db
    role = FakeRole(10, "Alpha")
    _team(db, role_id=10, channel_id=500)
    member = _fake_member(1, "New Name", [role])
    guild = _guild(members=[member], roles=[role])
    db.seed("users", {"discord_id": 1})
    db.seed("aliases", {"guild_id": 100, "discord_id": 1,
                        "alias_name": "old name", "managed_by": "auto"})
    channel = FakeChannel(500, guild=guild)
    guild.add_channel(channel)
    _channel_bot(monkeypatch, channel)

    async def scenario():
        # A sweep has no queued Discord event notices.
        await botmain._run_alias_sync(guild)

    run(scenario())

    assert db.one("aliases", guild_id=100, discord_id=1)["alias_name"] == "new name"
    assert len(channel.messages) == 1
    line = channel.messages[0][0]
    assert line == "old name renamed to new name; war lists updated."


def test_on_member_update_nickname_change_triggers_the_rename_and_posts(
        clean_db, monkeypatch):
    db = clean_db
    role = FakeRole(10, "Alpha")
    _team(db, role_id=10, channel_id=500)
    before = _fake_member(1, "Old Name", [role])
    after = _fake_member(1, "New Name", [role])
    guild = _guild(roles=[role])
    guild.members = [after]
    guild.member_count = 1
    after.guild = guild
    before.guild = guild
    db.seed("users", {"discord_id": 1})
    db.seed("aliases", {"guild_id": 100, "discord_id": 1,
                        "alias_name": "old name", "managed_by": "auto"})
    channel = FakeChannel(500, guild=guild)
    guild.add_channel(channel)
    _channel_bot(monkeypatch, channel)
    _fast_scheduler(monkeypatch)

    async def scenario():
        await botmain.on_member_update(before, after)
        await _drain_alias_tasks()

    run(scenario())

    assert db.one("aliases", guild_id=100, discord_id=1)["alias_name"] == "new name"
    assert len(channel.messages) == 1
    assert channel.messages[0][0] == (
        "old name renamed to new name; war lists updated.")


def test_on_member_update_schedules_only_on_name_or_role_changes(
        clean_db, monkeypatch):
    db = clean_db
    role = FakeRole(10, "Alpha")
    _team(db, role_id=10, channel_id=500)
    guild = _guild(roles=[role])
    before = _fake_member(1, "Old Name", [role], guild=guild)
    after = _fake_member(1, "New Name", [role], guild=guild)
    guild.members = [after]
    guild.member_count = 1
    calls = []

    def schedule(guild_obj, notice=None, delay=None):
        calls.append((guild_obj.id, notice))

    monkeypatch.setattr(botmain, "_schedule_alias_sync", schedule)

    run(botmain.on_member_update(before, after))
    assert calls == [(100, None)]

    calls.clear()
    run(botmain.on_member_update(after, after))
    assert calls == []


def test_roster_only_multi_team_rename_notice_goes_to_the_team_channel(
        clean_db, monkeypatch):
    db = clean_db
    _team(db, team_id=1, role_id=10, channel_id=500)
    _team(db, team_id=2, role_id=20, channel_id=501)
    db.seed("team_players", {"team_id": 2, "discord_id": 1})
    db.seed("users", {"discord_id": 1})
    db.seed("aliases", {"guild_id": 100, "discord_id": 1,
                        "alias_name": "old", "managed_by": "auto"})
    roles = [FakeRole(10, "Alpha"), FakeRole(20, "Bravo")]
    member = _fake_member(1, "New", [], guild=None)
    guild = _guild(members=[member], roles=roles)
    alpha = FakeChannel(500, guild=guild)
    bravo = FakeChannel(501, guild=guild)
    guild.add_channel(alpha)
    guild.add_channel(bravo)
    _channel_bot(monkeypatch, alpha, bravo)

    run(botmain._run_alias_sync(guild))

    assert alpha.texts() == []
    assert bravo.texts() == ["old renamed to new; war lists updated."]


def test_partial_removal_keeps_the_failed_notice_queued_and_posts_only_removed(
        clean_db, monkeypatch):
    db = clean_db
    role = FakeRole(10, "Alpha")
    _team(db, role_id=10, channel_id=500)
    present = _fake_member(2, "Sam", [role])
    guild = _guild(members=[present], roles=[role])
    db.seed("users", {"discord_id": 2})
    db.seed("aliases",
            {"guild_id": 100, "discord_id": 2, "alias_name": "sam",
             "managed_by": "auto"},
            {"guild_id": 100, "discord_id": 8, "alias_name": "gone-ok",
             "managed_by": "auto"},
            {"guild_id": 100, "discord_id": 9, "alias_name": "gone-fail",
             "managed_by": "auto"})
    botmain._alias_notices[guild.id] = [
        {"discord_id": 8, "name": "Gone Ok", "kind": "left", "role_ids": []},
        {"discord_id": 9, "name": "Gone Fail", "kind": "left", "role_ids": []},
    ]
    channel = FakeChannel(500, guild=guild)
    guild.add_channel(channel)
    _channel_bot(monkeypatch, channel)
    original_execute = fakes_mod._Query.execute

    def flaky_execute(query):
        if (query.name == "aliases" and query.op == "delete"
                and dict(query.filters).get("alias_name") == "gone-fail"):
            raise RuntimeError("delete failed")
        return original_execute(query)

    monkeypatch.setattr(fakes_mod._Query, "execute", flaky_execute)

    run(botmain._run_alias_sync(guild))

    assert db.one("aliases", guild_id=100, discord_id=8) is None
    assert db.one("aliases", guild_id=100, discord_id=9) is not None
    texts = channel.texts()
    assert len(texts) == 1
    assert "Gone Ok" in texts[0] and "gone-ok" in texts[0]
    assert "gone-fail" not in texts[0]
    queued = botmain._alias_notices.get(guild.id) or []
    assert [notice["discord_id"] for notice in queued] == [9]
