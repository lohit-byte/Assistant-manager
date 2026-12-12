"""Automatic alias sync: team-scope driven add/remove, notices, war cleanup.

Run with:  python3 -m pytest tests -q
"""

import asyncio

import pytest

from fakes import FakeGuild, FakeMember, FakeRole

import database
import main as botmain
from alias_logic import (
    plan_alias_reconcile,
    player_member_ids,
    scope_has_players,
)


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


def _member(member_id, name, role_ids=(), username=None, bot=False):
    return {
        "discord_id": member_id,
        "display_name": name,
        "username": username if username is not None else name.lower(),
        "bot": bot,
        "role_ids": list(role_ids),
    }


def _scope(role_ids=(), roster_ids=(), captain_ids=(), teams=()):
    return {
        "role_ids": set(role_ids),
        "roster_ids": set(roster_ids),
        "captain_ids": set(captain_ids),
        "team_count": len(teams),
        "teams": list(teams),
    }


# ------------------------------------------------------------------ pure plan


def test_scope_has_players_requires_a_signal():
    assert scope_has_players() is False
    assert scope_has_players({10}, set(), set()) is True
    assert scope_has_players(set(), {1}, set()) is True
    assert scope_has_players(set(), set(), {1}) is True


def test_plan_keeps_a_player_who_holds_another_teams_role():
    # Team A checks its role 10; member 2 is in Team B (role 20) and keeps the
    # alias because the player set is the union of every team's signals.
    members = [_member(1, "Sam", [10]), _member(2, "Bob", [20])]
    players = player_member_ids(members, {10, 20})
    plan = plan_alias_reconcile(
        [{"alias_name": "sam", "discord_id": 1},
         {"alias_name": "bob", "discord_id": 2}],
        members, players,
    )
    assert plan["add"] == []
    assert plan["remove"] == []


def test_plan_adds_players_and_removes_departed_and_non_players():
    existing = [
        {"alias_name": "sam", "discord_id": 1},
        {"alias_name": "gone", "discord_id": 9},
        {"alias_name": "visitor", "discord_id": 4},
        {"alias_name": "legacy", "discord_id": None},
    ]
    members = [_member(1, "Sam", [10]), _member(2, "Bob", [10]),
               _member(4, "Visitor", [])]
    plan = plan_alias_reconcile(existing, members, {1, 2})
    assert plan["add"] == [{"discord_id": 2, "alias_name": "bob"}]
    assert {(row["discord_id"], row["alias_name"]) for row in plan["remove"]} == {
        (9, "gone"), (4, "visitor")}
    # Name-only legacy rows cannot be verified and are never removed.
    kept_names = {row["alias_name"] for row in existing
                  if row["discord_id"] is None}
    assert kept_names == {"legacy"}


def test_plan_frees_a_departed_players_name_in_the_same_pass():
    plan = plan_alias_reconcile(
        [{"alias_name": "old name", "discord_id": 9}],
        [_member(5, "Old Name", [10])],
        {5},
    )
    assert plan["remove"] == [{"discord_id": 9, "alias_name": "old name"}]
    assert plan["add"] == [{"discord_id": 5, "alias_name": "old name"}]


def test_plan_reports_a_name_conflict_instead_of_replacing_the_owner():
    plan = plan_alias_reconcile(
        [{"alias_name": "sam", "discord_id": 1}],
        [_member(1, "Sam", [10]), _member(2, "Sam", [10], username="sam")],
        {1, 2},
    )
    assert plan["add"] == []
    assert plan["conflicts"] == [{"discord_id": 2, "display_name": "sam"}]


def test_plan_skips_bot_accounts():
    plan = plan_alias_reconcile(
        [], [_member(1, "Botty", [10], bot=True)], {1})
    assert plan["add"] == []


# ------------------------------------------------------------------ database


def test_auto_reconcile_writes_aliases_and_clears_active_war_lists(clean_db):
    db = clean_db
    db.seed("teams", {"id": 1, "guild_id": 100, "team_role_id": 10,
                      "war_channel_id": 500, "race_channel_id": None})
    db.seed("aliases", {"guild_id": 100, "discord_id": 9, "alias_name": "gone"})
    db.seed("wars", {
        "guild_id": 100, "channel_id": 500, "is_active": True,
        "missing_list": [{"id": 9, "name": "gone"}, {"id": 1, "name": "sam"}],
        "absent_list": [],
    })
    members = [_member(1, "Sam", [10]), _member(2, "Bob", [10]),
               _member(4, "Visitor", [])]
    scope = _scope({10}, teams=[{"id": 1, "team_role_id": 10,
                                 "war_channel_id": 500}])

    result = database.auto_reconcile_aliases(100, members, scope)

    assert result["disabled"] is None
    assert {row["alias_name"] for row in result["added"]} == {"sam", "bob"}
    assert result["removed"] == [{"discord_id": 9, "alias_name": "gone"}]
    assert {row["alias_name"] for row in db.rows("aliases")} == {"sam", "bob"}
    war = db.one("wars", channel_id=500)
    assert [entry["id"] for entry in war["missing_list"]] == [1]


def test_auto_reconcile_keeps_roster_and_captain_players(clean_db):
    db = clean_db
    db.seed("aliases", {"guild_id": 100, "discord_id": 1, "alias_name": "sam"},
            {"guild_id": 100, "discord_id": 2, "alias_name": "bob"})
    members = [_member(1, "Sam", []), _member(2, "Bob", [])]
    scope = _scope(roster_ids={1}, captain_ids={2})

    result = database.auto_reconcile_aliases(100, members, scope)

    assert result["removed"] == []
    assert {row["alias_name"] for row in db.rows("aliases")} == {"sam", "bob"}


def test_auto_reconcile_is_disabled_without_a_team_signal(clean_db):
    db = clean_db
    db.seed("aliases", {"guild_id": 100, "discord_id": 9, "alias_name": "gone"})
    result = database.auto_reconcile_aliases(
        100, [_member(1, "Sam", [])], _scope())
    assert result["disabled"]
    assert db.rows("aliases")


def test_auto_reconcile_is_disabled_when_scope_matches_nobody(clean_db):
    db = clean_db
    db.seed("aliases", {"guild_id": 100, "discord_id": 9, "alias_name": "gone"})
    # Role 10 is configured but nobody in the cache holds it (stale role or a
    # partial cache): deleting aliases here would be the mass-wipe bug.
    result = database.auto_reconcile_aliases(
        100, [_member(1, "Sam", [])], _scope({10}))
    assert result["disabled"]
    assert db.rows("aliases")


def test_auto_reconcile_disabled_on_failed_scope_lookup(clean_db):
    result = database.auto_reconcile_aliases(100, [_member(1, "Sam", [10])], None)
    assert result["disabled"] == "team scope lookup failed"


def test_auto_reconcile_multi_team_keeps_the_other_teams_players(clean_db):
    db = clean_db
    db.seed("aliases",
            {"guild_id": 100, "discord_id": 1, "alias_name": "sam"},
            {"guild_id": 100, "discord_id": 2, "alias_name": "bob"})
    members = [_member(1, "Sam", [10]), _member(2, "Bob", [20])]
    scope = _scope({10, 20})

    result = database.auto_reconcile_aliases(100, members, scope)

    assert result["removed"] == []
    assert result["added"] == []


# -------------------------------------------------------------- bot helpers


def test_alias_scope_aborts_when_the_configured_team_role_is_deleted():
    guild = FakeGuild()
    guild.roles = [FakeRole(5)]
    assert botmain._alias_scope(guild, _scope({10})) is None
    scoped = botmain._alias_scope(guild, _scope({10, 5}))
    assert scoped["role_ids"] == {5}


def test_alias_notice_lines_name_the_role_and_channel():
    guild = FakeGuild()
    role = FakeRole(10, "FBW")
    guild.roles = [role]
    scope = _scope({10}, teams=[{"id": 1, "team_role_id": 10,
                                 "war_channel_id": 500}])
    notices = [{"discord_id": 2, "name": "Pooch", "kind": "role",
                "lost_role_ids": [10], "role_ids": []}]
    removed = [{"discord_id": 2, "alias_name": "fbw poochlolkite"}]

    grouped = botmain._alias_notice_lines(guild, removed, notices, scope)

    assert list(grouped) == [500]
    assert grouped[500] == [
        "Pooch lost the FBW role. Alias `fbw poochlolkite` removed; "
        "war lists updated."
    ]


def test_alias_notice_skips_sweep_removals_without_an_event():
    guild = FakeGuild()
    scope = _scope({10}, teams=[{"id": 1, "team_role_id": 10,
                                 "war_channel_id": 500}])
    grouped = botmain._alias_notice_lines(
        guild, [{"discord_id": 2, "alias_name": "x"}], [], scope)
    assert grouped == {}


def test_alias_member_rows_carry_roles_for_the_planner():
    guild = FakeGuild()
    member = FakeMember(2, "Pooch", guild=guild, administrator=False)
    member.roles = [FakeRole(10)]
    guild.members = [member]
    rows = botmain._alias_member_rows(guild)
    assert rows == [{
        "discord_id": 2, "display_name": "Pooch", "username": "pooch",
        "bot": False, "role_ids": [10],
    }]

def test_alias_scope_flags_a_partially_deleted_role_for_add_only():
    guild = FakeGuild()
    guild.roles = [FakeRole(20)]
    scoped = botmain._alias_scope(guild, _scope({10, 20}))
    assert scoped["role_ids"] == {20}
    assert scoped["removals_safe"] is False


def test_auto_reconcile_add_only_when_allow_removals_is_false(clean_db):
    db = clean_db
    db.seed("aliases", {"guild_id": 100, "discord_id": 9, "alias_name": "gone"})
    result = database.auto_reconcile_aliases(
        100, [_member(1, "Sam", [10])], _scope({10}), allow_removals=False)
    assert result["added"] == [{"discord_id": 1, "alias_name": "sam"}]
    assert result["removed"] == []
    assert result["removals_skipped"] is True
    assert {row["alias_name"] for row in db.rows("aliases")} == {"gone", "sam"}


def test_auto_reconcile_keeps_captain_only_alias_when_captain_read_fails(clean_db):
    db = clean_db
    db.seed("teams", {"id": 1, "guild_id": 100, "team_role_id": None,
                      "war_channel_id": 500, "race_channel_id": None})
    # A roster player keeps the pass enabled, so the captain-only alias is a
    # planned removal rather than an early "no player signal" abort.
    db.seed("team_players", {"team_id": 1, "discord_id": 1})
    db.seed("team_captains", {"team_id": 1, "discord_id": 2})
    db.seed("aliases", {"guild_id": 100, "discord_id": 2, "alias_name": "cap"})
    db.fail_select("team_captains", "discord_id", "captain read failed")

    scope = database.get_team_member_scope(100)
    assert scope["captains_ok"] is False
    result = database.auto_reconcile_aliases(
        100, [_member(1, "Roster", []), _member(2, "Cap", [])], scope)

    assert result["removed"] == []
    assert result["removals_skipped"] is True
    assert result["added"] == [{"discord_id": 1, "alias_name": "roster"}]
    assert {row["alias_name"] for row in db.rows("aliases")} == {"cap", "roster"}


def test_plain_batches_split_a_long_notice_list():
    lines = ["x" * 1500, "y" * 1500, "z"]
    batches = list(botmain._plain_batches(lines))
    assert len(batches) == 2
    assert all(len(batch) <= 1900 for batch in batches)
    assert "z" in batches[-1]


def test_notice_stays_queued_when_a_pass_is_skipped(clean_db):
    db = clean_db
    guild = FakeGuild()
    botmain._alias_notices[guild.id] = [
        {"discord_id": 9, "name": "Gone", "kind": "left"}]
    db.rows("guilds")[0]["premium_status"] = "free"

    asyncio.run(botmain._run_alias_sync(guild))

    assert botmain._alias_notices.get(guild.id)


def test_sweep_picks_up_the_role_saved_on_the_dashboard(clean_db):
    db = clean_db
    role = FakeRole(20, "Bravo")
    db.seed("teams", {"id": 1, "guild_id": 100, "team_role_id": 20,
                      "war_channel_id": 500, "race_channel_id": None})
    guild = FakeGuild()
    guild.roles = [role]
    member = FakeMember(2, "Bob", guild=guild, administrator=False)
    member.roles = [role]
    guild.members = [member]

    asyncio.run(botmain._run_alias_sync(guild))

    assert {row["alias_name"] for row in db.rows("aliases")} == {"bob"}
