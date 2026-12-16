"""Pure rename planning for automatic aliases.

These cover alias_logic.plan_alias_renames and its integration into
plan_alias_reconcile (no Discord, no database). The database write path and
the bot events live in test_alias_rename_engine.py / test_alias_rename_commands.py.

Run with:  python3 -m pytest tests -q
"""

from alias_logic import plan_alias_reconcile, plan_alias_renames

_MISSING = object()


def _member(member_id, name, role_ids=(10,), username=_MISSING, bot=False):
    if username is _MISSING:
        username = name.lower() if isinstance(name, str) else None
    return {
        "discord_id": member_id,
        "display_name": name,
        "username": username,
        "bot": bot,
        "role_ids": list(role_ids),
    }


def _row(member_id, name, managed_by=_MISSING):
    row = {"guild_id": 100, "discord_id": member_id, "alias_name": name}
    if managed_by is not _MISSING:
        row["managed_by"] = managed_by
    return row


def _renames(result):
    return {(entry["discord_id"], entry["old"], entry["new"])
            for entry in result["rename"]}


def test_auto_row_is_renamed_to_the_members_nickname():
    result = plan_alias_renames(
        [_row(1, "fbw daniel5k")],
        [_member(1, "FBW Thorder")],
        {1},
    )

    assert result == {
        "rename": [{"discord_id": 1, "old": "fbw daniel5k",
                    "new": "fbw thorder"}],
        "conflicts": [],
    }


def test_row_without_managed_by_defaults_to_auto():
    result = plan_alias_renames(
        [{"alias_name": "old", "discord_id": 1}],
        [_member(1, "New")],
        {1},
    )
    assert _renames(result) == {(1, "old", "new")}
    assert result["conflicts"] == []


def test_staff_managed_row_is_left_alone():
    result = plan_alias_renames(
        [_row(1, "staff name", managed_by="staff")],
        [_member(1, "Different")],
        {1},
    )
    assert result == {"rename": [], "conflicts": []}


def test_name_taken_by_another_player_reports_conflict_and_keeps_the_alias():
    # Member 2 owns "bob" and keeps it (their nickname is also "bob").
    # Member 1 is called "Bob" too and has no other candidate.
    result = plan_alias_renames(
        [_row(1, "alice"), _row(2, "bob")],
        [_member(1, "Bob", username="bob"),
         _member(2, "Bob", username="bob")],
        {1, 2},
    )

    assert result["rename"] == []
    assert result["conflicts"] == [{"discord_id": 1, "display_name": "bob"}]


def test_name_taken_by_name_only_row_is_not_taken_over():
    result = plan_alias_renames(
        [_row(1, "old"), {"alias_name": "legacy", "discord_id": None}],
        [_member(1, "Legacy", username="legacy2")],
        {1},
    )

    assert _renames(result) == {(1, "old", "legacy2")}
    assert result["conflicts"] == []


def test_two_members_swap_names_in_one_pass():
    result = plan_alias_renames(
        [_row(1, "alice"), _row(2, "bob")],
        [_member(1, "Bob"), _member(2, "Alice")],
        {1, 2},
    )

    assert _renames(result) == {
        (1, "alice", "bob"),
        (2, "bob", "alice"),
    }
    assert result["conflicts"] == []


def test_chain_of_renames_resolves_into_the_free_name():
    result = plan_alias_renames(
        [_row(1, "alice"), _row(2, "bob")],
        [_member(1, "Bob"), _member(2, "Carol")],
        {1, 2},
    )

    assert _renames(result) == {
        (1, "alice", "bob"),
        (2, "bob", "carol"),
    }
    assert result["conflicts"] == []


def test_username_is_the_fallback_when_the_nickname_is_taken():
    # Member 2 legitimately keeps "taken"; member 1's nickname collides with it.
    result = plan_alias_renames(
        [_row(1, "old"), _row(2, "taken")],
        [_member(1, "Taken", username="fresh"),
         _member(2, "Taken", username="taken")],
        {1, 2},
    )

    assert _renames(result) == {(1, "old", "fresh")}
    assert result["conflicts"] == []


def test_username_fallback_without_any_collision():
    result = plan_alias_renames(
        [_row(1, "old")],
        [_member(1, "Taken", username="fresh")],
        {1},
    )
    # The display name itself is free, so it wins over the username.
    assert _renames(result) == {(1, "old", "taken")}

    result = plan_alias_renames(
        [_row(1, "old"), _row(2, "taken")],
        [_member(1, "Taken", username="fresh"),
         _member(2, "Taken", username="taken")],
        {1, 2},
    )
    assert _renames(result) == {(1, "old", "fresh")}


def test_removed_rows_name_is_available_in_the_same_pass():
    # Departed member 9's alias is removed by the reconcile pass, so member 1
    # may take the freed name.
    result = plan_alias_renames(
        [_row(1, "old"), _row(9, "alice")],
        [_member(1, "Alice")],
        {1},
    )

    assert _renames(result) == {(1, "old", "alice")}
    assert result["conflicts"] == []


def test_unrelated_departed_row_does_not_free_a_kept_players_name():
    # Member 9 has left, but their name is not a candidate for anyone.
    result = plan_alias_renames(
        [_row(1, "alice"), _row(9, "gone")],
        [_member(1, "Bob")],
        {1},
    )
    assert _renames(result) == {(1, "alice", "bob")}


def test_unchanged_name_produces_no_rename():
    result = plan_alias_renames(
        [_row(1, "sam")],
        [_member(1, "Sam")],
        {1},
    )
    assert result == {"rename": [], "conflicts": []}


def test_member_outside_the_player_scope_is_not_renamed():
    result = plan_alias_renames(
        [_row(1, "old")],
        [_member(1, "New")],
        set(),
    )
    assert result == {"rename": [], "conflicts": []}


# ------------------------------------------- reconcile integration (pure)


def test_reconcile_returns_renames_and_keeps_add_remove_behaviour():
    plan = plan_alias_reconcile(
        [_row(1, "fbw daniel5k"), _row(9, "gone")],
        [_member(1, "FBW Thorder")],
        {1},
    )

    assert plan["rename"] == [{"discord_id": 1, "old": "fbw daniel5k",
                               "new": "fbw thorder"}]
    assert plan["remove"] == [{"discord_id": 9, "alias_name": "gone"}]
    assert plan["add"] == []
    assert plan["conflicts"] == []


def test_reconcile_add_can_use_a_name_freed_by_a_rename():
    # Member 1 was "bob" and is now "Alice"; member 2 (new) is called "Bob".
    plan = plan_alias_reconcile(
        [_row(1, "bob")],
        [_member(1, "Alice"), _member(2, "Bob")],
        {1, 2},
    )

    assert plan["rename"] == [{"discord_id": 1, "old": "bob", "new": "alice"}]
    assert plan["add"] == [{"discord_id": 2, "alias_name": "bob"}]
    assert plan["conflicts"] == []


def test_reconcile_completed_without_changes_reports_no_rename():
    plan = plan_alias_reconcile(
        [_row(1, "sam")], [_member(1, "Sam")], {1})
    assert plan == {
        "add": [], "remove": [], "rename": [], "conflicts": [],
    }


def test_reconcile_reports_rename_conflicts_with_add_conflicts():
    plan = plan_alias_reconcile(
        [_row(1, "alice"), _row(2, "bob")],
        [_member(1, "Bob", username="bob"),
         _member(2, "Bob", username="bob")],
        {1, 2},
    )
    assert plan["rename"] == []
    assert plan["conflicts"] == [{"discord_id": 1, "display_name": "bob"}]


def test_staff_managed_alias_of_a_departed_member_is_kept_and_reserves_its_name():
    plan = plan_alias_reconcile(
        [_row(9, "alice", managed_by="staff")],
        [_member(1, "Alice")],
        {1},
    )

    assert plan["remove"] == []
    assert plan["rename"] == []
    # The pinned name still belongs to member 9, so the newcomer cannot take it.
    assert plan["add"] == []
    assert plan["conflicts"] == [{"discord_id": 1, "display_name": "alice"}]


def test_staff_managed_alias_of_a_non_player_member_is_not_removed():
    plan = plan_alias_reconcile(
        [_row(4, "visitor", managed_by="staff")],
        [_member(1, "Sam"), _member(4, "Visitor", role_ids=())],
        {1},
    )

    assert plan["remove"] == []
    assert plan["rename"] == []
    assert plan["add"] == [{"discord_id": 1, "alias_name": "sam"}]
    assert plan["conflicts"] == []
