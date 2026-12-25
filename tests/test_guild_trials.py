"""Trial abuse protection: one trial per guild and per owner."""

import database


def test_new_guild_gets_a_trial_and_records_guild_and_owner(clean_db):
    row = database.get_or_create_guild(501, 7001)

    assert row["premium_status"] == "trial"
    assert row["trial_ends_at"]
    assert row["owner_discord_id"] == 7001
    assert clean_db.one("guild_trials", guild_id=501)["owner_discord_id"] == 7001
    assert clean_db.one("owner_trials", owner_discord_id=7001)["guild_id"] == 501
    assert database.check_premium_status(501) is True


def test_second_guild_from_the_same_owner_starts_without_a_trial(clean_db):
    database.get_or_create_guild(501, 7001)

    row = database.get_or_create_guild(502, 7001)

    assert row["premium_status"] == "expired"
    assert database.check_premium_status(502) is False
    # The owner's one claim stays on the first guild.
    assert clean_db.one("owner_trials", owner_discord_id=7001)["guild_id"] == 501


def test_re_adding_a_removed_guild_never_restarts_its_trial(clean_db):
    database.get_or_create_guild(501, 7001)
    # The stale sweep deletes the non-premium guild row; trial history survives it.
    clean_db.table("guilds").delete().eq("guild_id", 501).execute()

    row = database.get_or_create_guild(501, 7002)

    assert row["premium_status"] == "expired"
    assert database.check_premium_status(501) is False
    # A new owner does not get the guild's old trial either.
    assert database.get_or_create_guild(501, 7003)["premium_status"] == "expired"


def test_guild_created_without_an_owner_still_gets_only_one_trial(clean_db):
    first = database.get_or_create_guild(504)
    assert first["premium_status"] == "trial"

    clean_db.table("guilds").delete().eq("guild_id", 504).execute()
    assert database.get_or_create_guild(504, 7004)["premium_status"] == "expired"


def test_blacklisted_owner_gets_no_guild_trial(clean_db):
    clean_db.seed("users", {"discord_id": 7003, "is_blacklisted": True})

    row = database.get_or_create_guild(503, 7003)

    assert row["premium_status"] == "expired"
    assert database.check_premium_status(503) is False
