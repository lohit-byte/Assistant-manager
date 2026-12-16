"""Adversarial edge cases for automatic alias reconciliation.

These exercise only the pure planner in ``alias_logic`` and the database
entry point ``database.auto_reconcile_aliases`` (plus the scope query that
feeds it).  The Discord event wiring is covered by tests/test_alias_auto.py.

Run with:  python3 -m pytest tests/test_alias_auto_extra.py -q
"""

import pytest

import database
from alias_logic import (
    normalise_alias_name,
    plan_alias_reconcile,
    player_member_ids,
)

_MISSING = object()


def _member(member_id, name, role_ids=(), username=_MISSING, bot=False):
    if username is _MISSING:
        username = name.lower() if isinstance(name, str) else None
    return {
        "discord_id": member_id,
        "display_name": name,
        "username": username,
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


def _alias_pairs(rows):
    return {(row.get("discord_id"), row.get("alias_name")) for row in rows}


def _fail_writes(monkeypatch, db, table_name, op="upsert"):
    """Make ``table_name.op`` raise, leaving every other DB call untouched."""

    class _Proxy:
        def table(self, name):
            query = db.table(name)
            if name == table_name:
                def boom(*args, **kwargs):
                    raise RuntimeError(f"{table_name} {op} failed")

                setattr(query, op, boom)
            return query

    monkeypatch.setattr(database, "supabase", _Proxy())


# --------------------------------------------------------------------- plan


def test_plan_union_keeps_other_teams_role_roster_and_captain_players():
    members = [
        _member(1, "Sam", [10]),
        _member(2, "Bob", [20]),
        _member(3, "Rory"),
        _member(4, "Cap"),
    ]
    existing = [
        {"alias_name": "sam", "discord_id": 1},
        {"alias_name": "bob", "discord_id": 2},
        {"alias_name": "rory", "discord_id": 3},
        {"alias_name": "cap", "discord_id": 4},
    ]

    players = player_member_ids(members, {10, 20}, {3}, {4})
    plan = plan_alias_reconcile(existing, members, players)

    assert players == {1, 2, 3, 4}
    assert plan == {"add": [], "remove": [], "rename": [], "conflicts": []}


def test_plan_role_plus_roster_overlap_is_one_player_not_a_duplicate():
    members = [_member(1, "Sam", [10])]
    players = player_member_ids(members, {10}, {1}, {1})
    plan = plan_alias_reconcile(
        [{"alias_name": "sam", "discord_id": 1}], members, players)

    assert players == {1}
    assert plan == {"add": [], "remove": [], "rename": [], "conflicts": []}


def test_plan_adds_roster_only_and_captain_only_players():
    members = [_member(3, "Rory"), _member(4, "Cap")]
    players = player_member_ids(members, set(), {3}, {4})

    plan = plan_alias_reconcile([], members, players)

    assert _alias_pairs(plan["add"]) == {(3, "rory"), (4, "cap")}
    assert plan["remove"] == []
    assert plan["conflicts"] == []


def test_plan_frees_several_departed_names_in_the_same_pass():
    existing = [
        {"alias_name": "old name", "discord_id": 9},
        {"alias_name": "bob", "discord_id": 8},
    ]
    members = [_member(5, "Old Name", [10]), _member(6, "Bob", [10])]

    plan = plan_alias_reconcile(existing, members, {5, 6})

    assert _alias_pairs(plan["remove"]) == {(9, "old name"), (8, "bob")}
    assert _alias_pairs(plan["add"]) == {(5, "old name"), (6, "bob")}
    assert plan["conflicts"] == []


def test_plan_duplicate_existing_names_removes_only_the_departed_owner():
    existing = [
        {"alias_name": "dup", "discord_id": 9},
        {"alias_name": "dup", "discord_id": 1},
    ]
    plan = plan_alias_reconcile(
        existing, [_member(1, "Dup", [10])], {1})

    assert plan["remove"] == [{"discord_id": 9, "alias_name": "dup"}]
    assert plan["add"] == []
    assert plan["conflicts"] == []


def test_plan_falls_back_to_username_and_reports_a_third_collision():
    existing = [{"alias_name": "sam", "discord_id": 1}]
    members = [
        _member(1, "Sam", [10]),
        _member(2, "Sam", [10], username="sam_two"),
        _member(3, "Sam", [10], username="sam"),
    ]

    plan = plan_alias_reconcile(existing, members, {1, 2, 3})

    assert plan["add"] == [{"discord_id": 2, "alias_name": "sam_two"}]
    assert plan["conflicts"] == [{"discord_id": 3, "display_name": "sam"}]
    assert plan["remove"] == []


def test_plan_blank_names_use_the_id_as_conflict_label_and_username_as_fallback():
    members = [
        _member(2, None, [10], username=None),
        _member(3, None, [10], username="Ghost"),
    ]

    plan = plan_alias_reconcile([], members, {2, 3})

    assert plan["add"] == [{"discord_id": 3, "alias_name": "ghost"}]
    assert plan["conflicts"] == [{"discord_id": 2, "display_name": "2"}]


def test_plan_invisible_characters_cannot_smuggle_a_duplicate_name():
    existing = [{"alias_name": "sam", "discord_id": 1}]
    members = [
        _member(1, "Sam", [10]),
        _member(2, "S\u200bam", [10], username="\ufeffS\u200bam"),
        _member(3, "Zero\u200bWidth", [10]),
    ]

    plan = plan_alias_reconcile(existing, members, {1, 2, 3})

    assert plan["add"] == [{"discord_id": 3, "alias_name": "zerowidth"}]
    assert plan["conflicts"] == [{"discord_id": 2, "display_name": "sam"}]
    assert plan["remove"] == []


def test_plan_truncates_names_to_fifty_and_keeps_truncated_collisions_apart():
    long_name = "A" * 60
    plan = plan_alias_reconcile(
        [], [_member(1, long_name, [10])], {1})
    assert plan["add"] == [{"discord_id": 1, "alias_name": "a" * 50}]
    assert normalise_alias_name(long_name) == "a" * 50

    collision = plan_alias_reconcile(
        [],
        [_member(1, "B" * 51, [10]), _member(2, "B" * 50 + "x", [10])],
        {1, 2},
    )
    assert collision["add"] == [{"discord_id": 1, "alias_name": "b" * 50}]
    assert collision["conflicts"] == [
        {"discord_id": 2, "display_name": "b" * 50}]


def test_plan_never_adds_an_alias_for_a_bot_account():
    members = [
        _member(1, "Botty", [10], bot=True),
        _member(2, "Human", [10]),
    ]
    players = player_member_ids(members, {10})

    plan = plan_alias_reconcile([], members, players)

    assert plan["add"] == [{"discord_id": 2, "alias_name": "human"}]
    assert plan["conflicts"] == []
    # A bot that happens to hold a team role is still in the player union, so
    # an existing alias is not torn down by the planner.
    assert plan_alias_reconcile(
        [{"alias_name": "botty", "discord_id": 1}], members, players,
    )["remove"] == []


def test_plan_accepts_string_ids_and_ignores_none_in_the_player_set():
    existing = [{"alias_name": "sam", "discord_id": "1"}]
    members = [
        _member("1", "Sam", [10]),
        _member(2, "Bob", [10]),
        _member(3, "Ghost", [10]),
    ]

    plan = plan_alias_reconcile(existing, members, {"1", 2, None})

    assert plan["add"] == [{"discord_id": 2, "alias_name": "bob"}]
    assert plan["remove"] == []
    assert plan["conflicts"] == []


def test_plan_unlinked_alias_row_is_kept_and_its_name_stays_reserved():
    existing = [{"alias_name": "legacy", "discord_id": None}]
    members = [
        _member(2, "Legacy", [10], username="legacy2"),
        _member(3, "Legacy", [10], username="legacy"),
    ]

    plan = plan_alias_reconcile(existing, members, {2, 3})

    assert plan["remove"] == []
    assert plan["add"] == [{"discord_id": 2, "alias_name": "legacy2"}]
    assert plan["conflicts"] == [{"discord_id": 3, "display_name": "legacy"}]


def test_plan_non_numeric_linked_id_is_left_alone_instead_of_crashing():
    existing = [{"alias_name": "mystery", "discord_id": "not-a-snowflake"}]
    plan = plan_alias_reconcile(
        existing, [_member(1, "Sam", [10])], {1})

    assert plan["remove"] == []
    assert plan["add"] == [{"discord_id": 1, "alias_name": "sam"}]


# ----------------------------------------------------------------- database


def test_get_team_member_scope_exposes_teams_rows_and_normalises_ids(clean_db):
    db = clean_db
    db.seed(
        "teams",
        {"id": 1, "guild_id": 100, "team_role_id": "10",
         "war_channel_id": 500, "race_channel_id": 501},
        {"id": 2, "guild_id": 100, "team_role_id": 20,
         "war_channel_id": 502, "race_channel_id": None},
        {"id": 3, "guild_id": 200, "team_role_id": 30,
         "war_channel_id": 900, "race_channel_id": None},
    )
    db.seed("team_players",
            {"team_id": 1, "discord_id": "3"},
            {"team_id": 2, "discord_id": 4})
    db.seed("team_captains", {"team_id": 1, "discord_id": "5"})

    scope = database.get_team_member_scope(100)

    assert scope["role_ids"] == {10, 20}
    assert scope["roster_ids"] == {3, 4}
    assert scope["captain_ids"] == {5}
    assert scope["team_count"] == 2
    assert {row["id"] for row in scope["teams"]} == {1, 2}
    assert all("war_channel_id" in row for row in scope["teams"])


def test_get_team_member_scope_returns_none_when_the_teams_select_fails(clean_db):
    db = clean_db
    db.seed("teams", {"id": 1, "guild_id": 100, "team_role_id": 10,
                      "war_channel_id": 500, "race_channel_id": None})
    db.fail_select("teams", "team_role_id", "42703 column does not exist")

    assert database.get_team_member_scope(100) is None


def test_get_team_member_scope_returns_none_when_the_roster_select_fails(clean_db):
    db = clean_db
    db.seed("teams", {"id": 1, "guild_id": 100, "team_role_id": 10,
                      "war_channel_id": 500, "race_channel_id": None})
    db.fail_select("team_players", "discord_id")

    assert database.get_team_member_scope(100) is None


def test_get_team_member_scope_tolerates_a_captain_select_failure(clean_db):
    db = clean_db
    db.seed("teams", {"id": 1, "guild_id": 100, "team_role_id": 10,
                      "war_channel_id": 500, "race_channel_id": None})
    db.seed("team_players", {"team_id": 1, "discord_id": 3})
    db.fail_select("team_captains", "discord_id")

    scope = database.get_team_member_scope(100)

    assert scope is not None
    assert scope["role_ids"] == {10}
    assert scope["roster_ids"] == {3}
    assert scope["captain_ids"] == set()


def test_auto_reconcile_uses_the_guild_wide_union_across_teams(clean_db):
    db = clean_db
    db.seed(
        "teams",
        {"id": 1, "guild_id": 100, "team_role_id": 10,
         "war_channel_id": 500, "race_channel_id": None},
        {"id": 2, "guild_id": 100, "team_role_id": 20,
         "war_channel_id": 502, "race_channel_id": None},
    )
    db.seed("team_players", {"team_id": 2, "discord_id": 3})
    db.seed("team_captains", {"team_id": 2, "discord_id": "4"})
    for member_id, name in ((1, "Sam"), (2, "Bob"), (3, "Rory"), (4, "Cap")):
        db.seed("aliases",
                {"guild_id": 100, "discord_id": member_id, "alias_name": name.lower()})
    members = [
        _member(1, "Sam", [10]),
        _member(2, "Bob", [20]),
        _member(3, "Rory"),
        _member(4, "Cap"),
        _member(5, "New", [10]),
    ]

    result = database.auto_reconcile_aliases(
        100, members, database.get_team_member_scope(100))

    assert result["disabled"] is None
    assert result["removed"] == []
    assert result["removed_count"] == 0
    assert result["added"] == [{"discord_id": 5, "alias_name": "new"}]
    assert _alias_pairs(db.rows("aliases")) == {
        (1, "sam"), (2, "bob"), (3, "rory"), (4, "cap"), (5, "new")}


def test_auto_reconcile_freed_name_survives_the_add_remove_order(clean_db):
    db = clean_db
    db.seed("aliases", {"guild_id": 100, "discord_id": 9, "alias_name": "bob"})

    result = database.auto_reconcile_aliases(
        100, [_member(2, "Bob", [10])], _scope({10}))

    assert result["added"] == [{"discord_id": 2, "alias_name": "bob"}]
    assert result["removed"] == [{"discord_id": 9, "alias_name": "bob"}]
    assert _alias_pairs(db.rows("aliases")) == {(2, "bob")}


def test_auto_reconcile_is_idempotent_on_the_second_run(clean_db):
    db = clean_db
    db.seed("aliases", {"guild_id": 100, "discord_id": 1, "alias_name": "sam"})
    members = [_member(1, "Sam", [10]), _member(2, "Bob", [10])]
    scope = _scope({10})

    first = database.auto_reconcile_aliases(100, members, scope)
    assert first["added"] == [{"discord_id": 2, "alias_name": "bob"}]
    assert first["removed"] == []
    snapshot = _alias_pairs(db.rows("aliases"))

    db.calls.clear()
    second = database.auto_reconcile_aliases(100, members, scope)

    assert second["disabled"] is None
    assert second["added"] == []
    assert second["removed"] == []
    assert second["removed_count"] == 0
    assert _alias_pairs(db.rows("aliases")) == snapshot
    assert db.ops("aliases") == ["select"]
    assert db.ops("users") == []


def test_auto_reconcile_keeps_unlinked_string_and_non_numeric_rows(clean_db):
    db = clean_db
    db.seed(
        "aliases",
        {"guild_id": 100, "discord_id": None, "alias_name": "legacy"},
        {"guild_id": 100, "discord_id": "2", "alias_name": "bob"},
        {"guild_id": 100, "discord_id": "not-a-snowflake",
         "alias_name": "mystery"},
    )
    members = [_member(1, "Sam", [10]), _member(2, "Bob", [10])]

    result = database.auto_reconcile_aliases(100, members, _scope({10}))

    assert result["removed"] == []
    assert result["added"] == [{"discord_id": 1, "alias_name": "sam"}]
    assert _alias_pairs(db.rows("aliases")) == {
        (None, "legacy"), ("2", "bob"), ("not-a-snowflake", "mystery"),
        (1, "sam")}


def test_auto_reconcile_does_not_add_an_alias_for_a_bot(clean_db):
    db = clean_db
    members = [
        _member(1, "Botty", [10], bot=True),
        _member(2, "Human", [10]),
    ]

    result = database.auto_reconcile_aliases(100, members, _scope({10}))

    assert result["added"] == [{"discord_id": 2, "alias_name": "human"}]
    assert _alias_pairs(db.rows("aliases")) == {(2, "human")}


def test_auto_reconcile_scope_none_does_not_even_read_aliases(clean_db):
    db = clean_db
    db.seed("aliases", {"guild_id": 100, "discord_id": 9, "alias_name": "gone"})

    result = database.auto_reconcile_aliases(
        100, [_member(1, "Sam", [10])], None)

    assert result["disabled"] == "team scope lookup failed"
    assert result["added"] == []
    assert result["removed"] == []
    assert db.rows("aliases") == [
        {"guild_id": 100, "discord_id": 9, "alias_name": "gone"}]
    assert db.ops("aliases") == []


@pytest.mark.parametrize(
    "scope, reason",
    [
        (_scope(), "no team role, roster or captain is configured"),
        (_scope({10}), "no current member matches the configured team scope"),
    ],
)
def test_auto_reconcile_disabled_scopes_preserve_every_alias(
        clean_db, scope, reason):
    db = clean_db
    db.seed("aliases", {"guild_id": 100, "discord_id": 9, "alias_name": "gone"})

    result = database.auto_reconcile_aliases(
        100, [_member(1, "Sam", [])], scope)

    assert result["disabled"] == reason
    assert result["added"] == []
    assert result["removed"] == []
    assert db.rows("aliases") == [
        {"guild_id": 100, "discord_id": 9, "alias_name": "gone"}]
    assert "delete" not in db.ops("aliases")
    assert "upsert" not in db.ops("aliases")


def test_auto_reconcile_aliases_select_failure_deletes_nothing(clean_db):
    db = clean_db
    db.seed("aliases", {"guild_id": 100, "discord_id": 9, "alias_name": "gone"})
    db.fail_select("aliases", "alias_name, discord_id",
                   "42703 column does not exist")

    result = database.auto_reconcile_aliases(
        100, [_member(1, "Sam", [10]), _member(2, "Bob", [10])], _scope({10}))

    assert result["disabled"] == (
        "alias lookup failed: 42703 column does not exist")
    assert result["added"] == []
    assert result["removed"] == []
    assert db.rows("aliases") == [
        {"guild_id": 100, "discord_id": 9, "alias_name": "gone"}]
    assert "delete" not in db.ops("aliases")
    assert "upsert" not in db.ops("aliases")


def test_auto_reconcile_users_write_failure_aborts_before_removal(
        clean_db, monkeypatch):
    db = clean_db
    db.seed("aliases", {"guild_id": 100, "discord_id": 9, "alias_name": "gone"})
    _fail_writes(monkeypatch, db, "users", "upsert")

    result = database.auto_reconcile_aliases(
        100, [_member(2, "Bob", [10])], _scope({10}))

    assert result["disabled"] == "alias write failed: users upsert failed"
    assert result["added"] == []
    # The pass bails out before the destructive half: the departed alias and
    # the war history must still be there.
    assert db.rows("aliases") == [
        {"guild_id": 100, "discord_id": 9, "alias_name": "gone"}]
    assert "delete" not in db.ops("aliases")


def test_auto_reconcile_aliases_upsert_failure_aborts_before_removal(
        clean_db, monkeypatch):
    db = clean_db
    db.seed("aliases", {"guild_id": 100, "discord_id": 9, "alias_name": "gone"})
    _fail_writes(monkeypatch, db, "aliases", "upsert")

    result = database.auto_reconcile_aliases(
        100, [_member(2, "Bob", [10])], _scope({10}))

    assert result["disabled"] == "alias write failed: aliases upsert failed"
    assert result["added"] == []
    assert db.rows("aliases") == [
        {"guild_id": 100, "discord_id": 9, "alias_name": "gone"}]
    assert "delete" not in db.ops("aliases")


def test_auto_reconcile_war_cleanup_keeps_attack_counts_and_inactive_wars(
        clean_db):
    db = clean_db
    db.seed(
        "aliases",
        {"guild_id": 100, "discord_id": 1, "alias_name": "sam"},
        {"guild_id": 100, "discord_id": 2, "alias_name": "bob"},
        {"guild_id": 100, "discord_id": 9, "alias_name": "gone"},
    )
    db.seed("wars", {
        "guild_id": 100, "channel_id": 500, "is_active": True, "map": "maze",
        "missing_list": [{"id": 9, "name": "gone"}, {"id": 1, "name": "sam"}],
        "absent_list": [{"name": "GONE"}, {"id": 2, "name": "bob"}],
        "attack_counts": {"1": 4, "9": 2},
    })
    db.seed("wars", {
        "guild_id": 100, "channel_id": 501, "is_active": False,
        "missing_list": [{"id": 9, "name": "gone"}],
        "absent_list": [],
        "attack_counts": {"9": 7},
    })
    members = [_member(1, "Sam", [10]), _member(2, "Bob", [10])]

    result = database.auto_reconcile_aliases(100, members, _scope({10}))

    assert result["removed"] == [{"discord_id": 9, "alias_name": "gone"}]
    assert result["removed_count"] == 1
    active = db.one("wars", channel_id=500)
    assert [entry["id"] for entry in active["missing_list"]] == [1]
    assert [entry["id"] for entry in active["absent_list"]] == [2]
    assert active["attack_counts"] == {"1": 4, "9": 2}
    assert active["map"] == "maze"
    inactive = db.one("wars", channel_id=501)
    assert inactive["missing_list"] == [{"id": 9, "name": "gone"}]
    assert inactive["attack_counts"] == {"9": 7}


def test_auto_reconcile_name_conflict_reports_and_writes_nothing(clean_db):
    db = clean_db
    db.seed("aliases", {"guild_id": 100, "discord_id": 1, "alias_name": "sam"})
    members = [
        _member(1, "Sam", [10]),
        _member(2, "Sam", [10], username="sam"),
    ]

    result = database.auto_reconcile_aliases(100, members, _scope({10}))

    assert result["added"] == []
    assert result["removed"] == []
    assert result["conflicts"] == [{"discord_id": 2, "display_name": "sam"}]
    assert db.rows("aliases") == [
        {"guild_id": 100, "discord_id": 1, "alias_name": "sam"}]
    assert db.ops("aliases") == ["select"]


def test_auto_reconcile_stores_the_normalised_truncated_name(clean_db):
    db = clean_db
    noisy = "  \u200b" + "X" * 60 + "  "

    result = database.auto_reconcile_aliases(
        100, [_member(2, noisy, [10])], _scope({10}))

    assert result["added"] == [{"discord_id": 2, "alias_name": "x" * 50}]
    assert _alias_pairs(db.rows("aliases")) == {(2, "x" * 50)}
