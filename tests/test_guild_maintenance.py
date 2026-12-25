"""Stale-server reconciliation (migration-free cleanup).

Run with:  python3 -m pytest tests -q
"""

import database
from guild_maintenance import plan_absent_guilds


def test_plan_purges_members_of_absent_servers_and_deletes_their_rows():
    purge, delete = plan_absent_guilds(
        [
            {"guild_id": 100, "premium_status": "trial"},
            {"guild_id": 200, "premium_status": "trial"},
            {"guild_id": 300, "premium_status": "premium"},
        ],
        {100},
    )

    assert purge == [200, 300]
    assert delete == [200]


def test_plan_keeps_a_premium_server_row_so_its_history_survives():
    purge, delete = plan_absent_guilds(
        [{"guild_id": 300, "premium_status": "premium"}], set())

    assert purge == [300]
    assert delete == []


def test_plan_keeps_a_blacklisted_server_row_so_the_block_survives():
    purge, delete = plan_absent_guilds(
        [{"guild_id": 400, "premium_status": "trial", "is_blacklisted": True}],
        set(),
    )

    assert purge == [400]
    assert delete == []


def test_plan_skips_broken_and_missing_guild_ids():
    purge, delete = plan_absent_guilds(
        [
            {"guild_id": None, "premium_status": "trial"},
            {"guild_id": "not-a-number", "premium_status": "trial"},
            {"premium_status": "trial"},
        ],
        set(),
    )

    assert purge == [] and delete == []


def test_prune_absent_guilds_cleans_the_database(clean_db):
    db = clean_db
    db.seed("guilds", {"guild_id": 200, "premium_status": "trial"})
    db.seed("guilds", {"guild_id": 300, "premium_status": "premium"})
    db.seed("guild_members", {"guild_id": 100, "discord_id": 1, "is_staff": True})
    db.seed("guild_members", {"guild_id": 200, "discord_id": 2, "is_staff": False})
    db.seed("guild_members", {"guild_id": 300, "discord_id": 3, "is_staff": True})

    result = database.prune_absent_guilds({100})

    assert result == {"members_purged": [200, 300], "guilds_removed": [200]}
    assert [row["guild_id"] for row in db.rows("guilds")] == [100, 300]
    assert [row["guild_id"] for row in db.rows("guild_members")] == [100]
