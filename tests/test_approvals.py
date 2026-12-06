"""Offline tests for the Phase 2 owner approval queue.

Spec: docs/design/2026-12-06-owner-staff-permissions.md
Run with: python3 -m pytest tests -q
Nothing here touches Discord or Supabase: conftest.py installs the offline fakes.
"""

import asyncio
import re
from datetime import datetime, timedelta, timezone
from pathlib import Path

import pytest

import approvals
import database
from cogs.admin import Admin
from fakes import FakeBot, FakeGuild, FakeInteraction, FakeMember, call, make_ctx
from test_bot import admin_cog

GUILD = 100


def run(coro):
    return asyncio.run(coro)


def _now():
    return datetime.now(timezone.utc)


def _guild(guild_id=GUILD):
    return FakeGuild(guild_id)


def _member(member_id, guild=None, administrator=False, manage_guild=False):
    member = FakeMember(member_id, "Member", administrator=administrator,
                        guild=guild or _guild())
    member.guild_permissions.manage_guild = manage_guild
    return member


def _seed_change(db, **overrides):
    row = {
        "id": 1,
        "guild_id": GUILD,
        "actor_discord_id": 555,
        "kind": "delete_team",
        "payload": {"team_id": 7},
        "summary": "Delete team Alpha",
        "status": "pending",
        "created_at": _now().isoformat(),
        "notified_at": None,
        "decided_at": None,
        "decided_by": None,
        "applied_at": None,
        "error": None,
    }
    row.update(overrides)
    db.seed("pending_changes", row)
    return row


# ------------------------------------------------------- contract parity


def test_kinds_and_labels_match_the_dashboard_contract():
    root = Path(__file__).resolve().parents[1]
    text = (root / "dashboard" / "lib" / "approvals.ts").read_text(encoding="utf-8")

    kinds_block = re.search(r"APPROVAL_KINDS\s*=\s*\[(.*?)\]", text, re.S).group(1)
    kinds = tuple(re.findall(r"'([a-z_]+)'", kinds_block))
    assert kinds == approvals.KINDS

    labels_block = re.search(
        r"APPROVAL_KIND_LABELS[^=]*=\s*\{(.*?)\}", text, re.S).group(1)
    labels = dict(re.findall(r"(\w+):\s*'([^']+)'", labels_block))
    assert labels == approvals.KIND_LABELS


def test_every_kind_has_a_validator_and_an_applier():
    assert set(approvals.KINDS) == set(approvals._VALIDATORS)
    assert set(approvals.KINDS) == set(approvals.APPLIERS)


# ------------------------------------------------------------ queue writes


def test_queue_change_inserts_one_pending_row(clean_db):
    change_id = approvals.queue_change(
        GUILD, 555, "delete_team", {"team_id": 7}, "Delete team Alpha")

    assert change_id == 1
    row = clean_db.one("pending_changes", id=change_id)
    assert row["guild_id"] == GUILD
    assert row["actor_discord_id"] == 555
    assert row["kind"] == "delete_team"
    assert row["payload"] == {"team_id": 7}
    assert row["summary"] == "Delete team Alpha"
    assert row["status"] == "pending"
    assert row["created_at"]
    assert len(clean_db.rows("pending_changes")) == 1


def test_repeat_request_replaces_the_older_pending_row(clean_db):
    first = approvals.queue_change(
        GUILD, 555, "delete_team", {"team_id": 7}, "Delete team Alpha")
    second = approvals.queue_change(
        GUILD, 555, "delete_team", {"team_id": 7}, "Delete team Alpha again")

    rows = clean_db.rows("pending_changes")
    assert first is not None and second is not None
    assert len(rows) == 1
    assert rows[0]["summary"] == "Delete team Alpha again"


def test_repeat_request_with_other_details_does_not_replace(clean_db):
    approvals.queue_change(GUILD, 555, "delete_team", {"team_id": 7}, "Delete team Alpha")
    approvals.queue_change(GUILD, 555, "delete_team", {"team_id": 8}, "Delete team Beta")

    assert len(clean_db.rows("pending_changes")) == 2


def test_queue_change_refuses_unknown_kinds_and_never_crashes(clean_db):
    assert approvals.queue_change(GUILD, 555, "drop_everything", {}, "no") is None
    assert clean_db.rows("pending_changes") == []


def test_creator_bypasses_the_queue(clean_db, monkeypatch):
    monkeypatch.setenv("CREATOR_DISCORD_IDS", "555")
    called = []

    async def apply():
        called.append(True)

    member = _member(555)
    status = run(approvals.maybe_queue(
        member, "delete_team", {"team_id": 7}, "Delete team", apply))

    assert status == "applied"
    assert called == [True]
    assert clean_db.rows("pending_changes") == []


def test_server_owner_bypasses_the_queue(clean_db):
    guild = _guild()
    owner = guild.owner
    called = []

    def apply():
        called.append(True)

    status = run(approvals.maybe_queue(
        owner, "delete_team", {"team_id": 7}, "Delete team", apply))

    assert status == "applied"
    assert called == [True]
    assert clean_db.rows("pending_changes") == []


def test_discord_admin_is_queued_not_bypassed(clean_db):
    called = []
    admin = _member(501, administrator=True)
    manager = _member(502, manage_guild=True)

    for member in (admin, manager):
        status = run(approvals.maybe_queue(
            member, "delete_team", {"team_id": 7}, "Delete team",
            lambda: called.append(True)))
        assert status == "queued"
    assert called == []
    assert len(clean_db.rows("pending_changes")) == 2
    assert clean_db.rows("pending_changes")[0]["actor_discord_id"] == 501


def test_non_owner_is_queued_and_apply_is_not_called(clean_db):
    called = []
    member = _member(601)

    status = run(approvals.maybe_queue(
        member, "remove_staff", {"discord_id": 7}, "Remove staff",
        lambda: called.append(True)))

    assert status == "queued"
    assert called == []
    row = clean_db.rows("pending_changes")[0]
    assert row["kind"] == "remove_staff"
    assert row["payload"] == {"discord_id": 7}


def test_invalid_payload_is_refused_before_queueing(clean_db):
    called = []
    status = run(approvals.maybe_queue(
        _member(601), "delete_team", {}, "Delete team",
        lambda: called.append(True)))

    assert status == "failed"
    assert called == []
    assert clean_db.rows("pending_changes") == []


def test_queue_sensitive_replies_sent_to_the_owner(clean_db):
    ctx = make_ctx()  # administrator, but not owner: queued
    status = run(approvals.queue_sensitive(
        ctx, "delete_team", {"team_id": 7}, "Delete team", None))

    assert status == "queued"
    assert approvals.QUEUED_REPLY in ctx.texts
    assert len(clean_db.rows("pending_changes")) == 1


def test_queue_sensitive_owner_applies_directly_and_does_not_queue(clean_db):
    ctx = make_ctx()
    ctx.guild.owner = ctx.author
    called = []

    status = run(approvals.queue_sensitive(
        ctx, "delete_team", {"team_id": 7}, "Delete team",
        lambda: called.append(True)))

    assert status == "applied"
    assert called == [True]
    assert clean_db.rows("pending_changes") == []
    assert approvals.QUEUED_REPLY not in ctx.texts


def test_queue_sensitive_failure_reply(clean_db):
    ctx = make_ctx()
    status = run(approvals.queue_sensitive(
        ctx, "delete_team", {}, "Delete team", None))
    assert status == "failed"
    assert approvals.FAILED_REPLY in ctx.texts


# ----------------------------------------------------------- validation


@pytest.mark.parametrize("kind,payload", [
    ("delete_team", {}),
    ("delete_team", {"team_id": "not-a-number"}),
    ("roster_wipe", {"team_id": 1, "mode": "explode"}),
    ("roster_wipe", {"team_id": 1, "mode": "rename"}),
    ("remove_staff", {}),
    ("alias_bulk", {"action": "remove", "aliases": []}),
    ("alias_bulk", {"action": "rename",
                    "aliases": [{"discord_id": "1", "alias_name": "a"},
                                {"discord_id": "2", "alias_name": "b"}],
                    "new_name": "c"}),
    ("reset_war_attacks", {"channel_id": 10, "alias": ""}),
    ("change_plan", {"action": "change"}),
    ("change_plan", {"action": "change", "premium_status": "gold"}),
    ("change_plan", {"action": "change", "premium_ends_at": "not-a-date"}),
    ("change_channels", {}),
    ("change_channels", {"team_id": 1}),
    ("team_mass", {"team_id": 1}),
    ("team_mass", {"team_id": 1, "add": ["x"]}),
])
def test_validation_refuses_bad_payloads(kind, payload):
    assert approvals.validate_payload(kind, payload)


@pytest.mark.parametrize("kind,payload", [
    ("delete_team", {"team_id": 1}),
    ("roster_wipe", {"team_id": 1, "mode": "wipe"}),
    ("roster_wipe", {"team_id": 1, "mode": "rename", "new_name": "New"}),
    ("remove_staff", {"discord_id": "123456"}),
    ("alias_bulk", {"action": "remove",
                    "aliases": [{"discord_id": "1", "alias_name": "sam"}]}),
    ("reset_war_attacks",
     {"channel_id": 10, "alias": "sam", "discord_id": "1"}),
    ("change_plan", {"action": "cancel"}),
    ("change_plan", {"action": "change", "premium_status": "premium",
                     "premium_ends_at": "2099-01-01T00:00:00+00:00"}),
    ("change_channels", {"maze_channel_id": "123"}),
    ("change_channels", {"team_id": 1, "war_channel_id": None}),
    ("team_mass", {"team_id": 1, "add": ["1"], "remove": []}),
])
def test_validation_accepts_good_payloads(kind, payload):
    assert approvals.validate_payload(kind, payload) is None


# ------------------------------------------------- decision state machine


def test_owner_can_accept_and_a_second_decision_is_rejected(clean_db):
    _seed_change(clean_db, id=1)
    guild = _guild()
    owner = guild.owner

    result = run(approvals.decide_change(1, owner, "accept", guild=guild))
    assert result["ok"] is True
    row = clean_db.one("pending_changes", id=1)
    assert row["status"] == "approved"
    assert row["decided_by"] == owner.id
    assert row["decided_at"]

    again = run(approvals.decide_change(1, owner, "reject", guild=guild))
    assert again["ok"] is False
    assert again["status"] == "already"
    row = clean_db.one("pending_changes", id=1)
    assert row["status"] == "approved"  # the double decision changed nothing


def test_creator_can_decide_and_a_non_owner_is_denied(clean_db, monkeypatch):
    monkeypatch.setenv("CREATOR_DISCORD_IDS", "999")
    _seed_change(clean_db, id=1)
    _seed_change(clean_db, id=2)
    guild = _guild()
    creator = _member(999, guild=guild)

    result = run(approvals.decide_change(1, creator, "reject", guild=guild))
    assert result["ok"] is True
    assert clean_db.one("pending_changes", id=1)["status"] == "rejected"

    denied = run(approvals.decide_change(
        2, _member(501, administrator=True, guild=guild), "accept", guild=guild))
    assert denied["ok"] is False
    assert denied["status"] == "denied"
    assert clean_db.one("pending_changes", id=2)["status"] == "pending"


def test_missing_request_is_reported(clean_db):
    result = run(approvals.decide_change(
        999, _guild().owner, "accept", guild=_guild()))
    assert result["ok"] is False
    assert result["status"] == "missing"


def test_request_expires_after_48_hours(clean_db):
    now = _now()
    _seed_change(clean_db, id=1, created_at=(now - timedelta(hours=49)).isoformat())
    _seed_change(clean_db, id=2, created_at=(now - timedelta(hours=47)).isoformat())
    guild = _guild()
    owner = guild.owner

    expired = run(approvals.decide_change(1, owner, "accept", guild=guild, now=now))
    assert expired["ok"] is False
    assert expired["status"] == "expired"
    row = clean_db.one("pending_changes", id=1)
    assert row["status"] == "expired"
    assert row["error"] == "Expired"
    assert row["decided_at"]

    still_ok = run(approvals.decide_change(2, owner, "accept", guild=guild, now=now))
    assert still_ok["ok"] is True


def test_expire_pending_sweeps_only_the_old_rows(clean_db):
    now = _now()
    _seed_change(clean_db, id=1, created_at=(now - timedelta(hours=49)).isoformat())
    _seed_change(clean_db, id=2, created_at=(now - timedelta(hours=47)).isoformat())

    expired = approvals.expire_pending(now)

    assert expired == [1]
    assert clean_db.one("pending_changes", id=1)["status"] == "expired"
    assert clean_db.one("pending_changes", id=2)["status"] == "pending"


# ------------------------------------------------------------ apply loop


def test_apply_loop_applies_approved_rows_and_records_applied_at(clean_db):
    clean_db.seed("teams", {"id": 7, "guild_id": GUILD, "name": "Alpha"})
    clean_db.seed("team_players", {"team_id": 7, "discord_id": 1})
    _seed_change(clean_db, id=1, status="approved", notified_at=_now().isoformat())
    bot = FakeBot()
    bot.guilds.append(_guild())

    result = run(approvals.apply_once(bot))

    assert result == {"applied": 1, "failed": 0}
    row = clean_db.one("pending_changes", id=1)
    assert row["applied_at"]
    assert row["error"] is None
    assert clean_db.rows("teams") == []
    assert clean_db.rows("team_players") == []

    assert run(approvals.apply_once(bot)) == {"applied": 0, "failed": 0}


def test_apply_failure_sets_failed_and_error(clean_db):
    _seed_change(clean_db, id=1, status="approved",
                 payload={"team_id": 999}, notified_at=_now().isoformat())
    bot = FakeBot()
    bot.guilds.append(_guild())

    result = run(approvals.apply_once(bot))

    assert result == {"applied": 0, "failed": 1}
    row = clean_db.one("pending_changes", id=1)
    assert row["status"] == "failed"
    assert row["error"]
    assert row["applied_at"] is None


def test_rejected_rows_are_never_applied(clean_db):
    clean_db.seed("teams", {"id": 7, "guild_id": GUILD, "name": "Alpha"})
    _seed_change(clean_db, id=1, status="rejected")
    bot = FakeBot()
    bot.guilds.append(_guild())

    assert run(approvals.apply_once(bot)) == {"applied": 0, "failed": 0}
    assert len(clean_db.rows("teams")) == 1


def test_apply_skips_servers_the_bot_is_not_in(clean_db):
    clean_db.seed("teams", {"id": 7, "guild_id": GUILD, "name": "Alpha"})
    _seed_change(clean_db, id=1, status="approved", notified_at=_now().isoformat())
    bot = FakeBot()  # no guilds

    assert run(approvals.apply_once(bot)) == {"applied": 0, "failed": 0}
    row = clean_db.one("pending_changes", id=1)
    assert row["status"] == "approved"
    assert row["applied_at"] is None
    assert len(clean_db.rows("teams")) == 1


# --------------------------------------------------------- owner DM dispatch


def test_dispatch_dms_the_owner_once_and_marks_notified(clean_db):
    _seed_change(clean_db, id=1)
    guild = _guild()
    owner = guild.owner
    guild.members.append(owner)
    bot = FakeBot()
    bot.guilds.append(guild)

    result = run(approvals.dispatch_once(bot))

    assert result["notified"] == 1
    assert len(owner.dms) == 1
    _content, embed = owner.dms[0]
    assert embed is not None
    assert "Approval needed" in embed.title
    assert clean_db.one("pending_changes", id=1)["notified_at"]

    # Already notified: no second DM.
    assert run(approvals.dispatch_once(bot))["notified"] == 0
    assert len(owner.dms) == 1


def test_dispatch_leaves_notified_null_when_the_dm_fails(clean_db):
    class ClosedDMs(FakeMember):
        async def send(self, *args, **kwargs):
            raise RuntimeError("DMs closed")

    _seed_change(clean_db, id=1, guild_id=200)
    guild = FakeGuild(200)
    guild.owner = ClosedDMs(88, "Owner", guild=guild)
    guild.members.append(guild.owner)
    bot = FakeBot()
    bot.guilds.append(guild)

    assert run(approvals.dispatch_once(bot))["notified"] == 0
    assert clean_db.one("pending_changes", id=1)["notified_at"] is None


def test_dispatch_never_dms_for_a_guild_the_bot_left(clean_db):
    _seed_change(clean_db, id=1, guild_id=300)
    bot = FakeBot()

    assert run(approvals.dispatch_once(bot))["notified"] == 0
    assert clean_db.one("pending_changes", id=1)["notified_at"] is None


def test_register_persistent_views_for_notified_rows_only(clean_db):
    _seed_change(clean_db, id=1, notified_at=_now().isoformat())
    _seed_change(clean_db, id=2)
    bot = FakeBot()
    bot.guilds.append(_guild())

    registered = run(approvals.register_persistent_views(bot))

    assert registered == 1
    assert len(bot.views) == 1
    custom_ids = {item.custom_id for item in bot.views[0].children}
    assert custom_ids == {"approval:accept:1", "approval:reject:1"}


def test_button_decision_edits_the_dm_and_double_click_is_rejected(clean_db):
    _seed_change(clean_db, id=1, notified_at=_now().isoformat())
    guild = _guild()
    owner = guild.owner
    interaction = FakeInteraction(user=owner, guild=guild)

    result = run(approvals.handle_decision(interaction, 1, "accept"))

    assert result["ok"] is True
    assert clean_db.one("pending_changes", id=1)["status"] == "approved"
    assert interaction.response.messages
    assert "Approved" in interaction.response.messages[-1][1].title

    second = FakeInteraction(user=owner, guild=guild)
    again = run(approvals.handle_decision(second, 1, "reject"))
    assert again["ok"] is False
    assert any("already decided" in text for text in second.texts)
    assert clean_db.one("pending_changes", id=1)["status"] == "approved"


def test_button_decision_denies_a_non_owner(clean_db):
    _seed_change(clean_db, id=1, notified_at=_now().isoformat())
    guild = _guild()
    interaction = FakeInteraction(user=_member(501, guild=guild,
                                               administrator=True), guild=guild)

    result = run(approvals.handle_decision(interaction, 1, "accept"))

    assert result["ok"] is False
    assert result["status"] == "denied"
    assert any("server owner" in text for text in interaction.texts)
    assert clean_db.one("pending_changes", id=1)["status"] == "pending"


# -------------------------------------------------------- command wiring


def test_alias_prune_queues_for_staff_instead_of_deleting(clean_db):
    clean_db.seed("users", {"discord_id": 1})
    clean_db.seed("aliases", {"guild_id": GUILD, "discord_id": 1,
                              "alias_name": "tester"})
    clean_db.seed("users", {"discord_id": 200})
    clean_db.seed("aliases", {"guild_id": GUILD, "discord_id": 200,
                              "alias_name": "gone"})
    ctx = make_ctx()  # Discord admin, not the server owner

    run(call(Admin.alias_group, admin_cog(), ctx, "prune"))

    # Nothing was deleted: the owner has to accept first.
    assert {row["alias_name"] for row in clean_db.rows("aliases")} == {
        "tester", "gone"}
    assert approvals.QUEUED_REPLY in ctx.texts
    row = clean_db.rows("pending_changes")[0]
    assert row["kind"] == "alias_bulk"
    assert row["actor_discord_id"] == ctx.author.id
    assert row["payload"] == {"action": "remove",
                              "aliases": [{"discord_id": "200",
                                           "alias_name": "gone"}]}


def test_alias_prune_by_the_owner_still_deletes_directly(clean_db):
    clean_db.seed("users", {"discord_id": 1})
    clean_db.seed("aliases", {"guild_id": GUILD, "discord_id": 1,
                              "alias_name": "tester"})
    clean_db.seed("users", {"discord_id": 200})
    clean_db.seed("aliases", {"guild_id": GUILD, "discord_id": 200,
                              "alias_name": "gone"})
    ctx = make_ctx()
    ctx.guild.owner = ctx.author

    run(call(Admin.alias_group, admin_cog(), ctx, "prune"))

    assert [row["alias_name"] for row in clean_db.rows("aliases")] == ["tester"]
    assert clean_db.rows("pending_changes") == []
    assert any("Removed 1 alias" in text for text in ctx.texts)


# ------------------------------------------------------------- appliers


def test_delete_team_without_team_id_never_deletes(clean_db):
    clean_db.seed("teams", {"id": 7, "guild_id": GUILD, "name": "Alpha"})
    change = {"guild_id": GUILD, "kind": "delete_team", "payload": {}}

    with pytest.raises(approvals.ApprovalError):
        approvals.apply_approved(change, GUILD)

    assert len(clean_db.rows("teams")) == 1


def test_delete_team_applier_removes_roster_and_team(clean_db):
    clean_db.seed("teams", {"id": 7, "guild_id": GUILD, "name": "Alpha"})
    clean_db.seed("team_players", {"team_id": 7, "discord_id": 1})
    clean_db.seed("team_captains", {"team_id": 7, "discord_id": 1})

    approvals.apply_approved(
        {"guild_id": GUILD, "kind": "delete_team", "payload": {"team_id": 7}},
        GUILD)

    assert clean_db.rows("teams") == []
    assert clean_db.rows("team_players") == []
    assert clean_db.rows("team_captains") == []


def test_roster_wipe_applier_clears_players_but_keeps_captains(clean_db):
    clean_db.seed("teams", {"id": 7, "guild_id": GUILD, "name": "Alpha"})
    clean_db.seed("team_players", {"team_id": 7, "discord_id": 1})
    clean_db.seed("team_players", {"team_id": 7, "discord_id": 2})
    clean_db.seed("team_captains", {"team_id": 7, "discord_id": 1})

    approvals.apply_approved(
        {"guild_id": GUILD, "kind": "roster_wipe",
         "payload": {"team_id": 7, "mode": "wipe"}}, GUILD)

    assert clean_db.rows("team_players") == []
    assert len(clean_db.rows("team_captains")) == 1


def test_roster_rename_applier_renames_the_team(clean_db):
    clean_db.seed("teams", {"id": 7, "guild_id": GUILD, "name": "Alpha"})

    approvals.apply_approved(
        {"guild_id": GUILD, "kind": "roster_wipe",
         "payload": {"team_id": 7, "mode": "rename", "new_name": "Beta"}}, GUILD)

    assert clean_db.one("teams", id=7)["name"] == "Beta"


def test_remove_staff_applier_deletes_the_appointment(clean_db):
    clean_db.seed("guild_staff", {"guild_id": GUILD, "discord_id": 601,
                                  "tier": "staff", "features": ["war"]})
    database.get_guild_staff_rows(GUILD)
    assert database.get_guild_staff_ids(GUILD) == {601}

    approvals.apply_approved(
        {"guild_id": GUILD, "kind": "remove_staff",
         "payload": {"discord_id": "601"}}, GUILD)

    assert clean_db.rows("guild_staff") == []
    assert database.get_guild_staff_ids(GUILD) == set()


def test_alias_bulk_remove_applier_deletes_rows_and_war_entries(clean_db):
    clean_db.seed("users", {"discord_id": 200})
    clean_db.seed("aliases", {"guild_id": GUILD, "discord_id": 200,
                              "alias_name": "gone"})
    clean_db.seed("users", {"discord_id": 1})
    clean_db.seed("aliases", {"guild_id": GUILD, "discord_id": 1,
                              "alias_name": "here"})
    clean_db.seed("wars", {"guild_id": GUILD, "channel_id": 10,
                           "is_active": True,
                           "missing_list": [{"name": "gone", "id": 200},
                                            {"name": "here", "id": 1}],
                           "absent_list": [{"name": "gone", "id": 200}]})

    approvals.apply_approved(
        {"guild_id": GUILD, "kind": "alias_bulk",
         "payload": {"action": "remove",
                     "aliases": [{"discord_id": "200", "alias_name": "gone"}]}},
        GUILD)

    assert [row["alias_name"] for row in clean_db.rows("aliases")] == ["here"]
    war = clean_db.one("wars", channel_id=10)
    assert [entry["name"] for entry in war["missing_list"]] == ["here"]
    assert war["absent_list"] == []


def test_alias_bulk_rename_applier_renames_one_alias(clean_db):
    clean_db.seed("users", {"discord_id": 200})
    clean_db.seed("aliases", {"guild_id": GUILD, "discord_id": 200,
                              "alias_name": "old"})

    approvals.apply_approved(
        {"guild_id": GUILD, "kind": "alias_bulk",
         "payload": {"action": "rename",
                     "aliases": [{"discord_id": "200", "alias_name": "old"}],
                     "new_name": "new"}}, GUILD)

    assert clean_db.one("aliases", guild_id=GUILD)["alias_name"] == "new"


def test_reset_war_attacks_applier_clears_counts_and_logs_negative_rows(clean_db):
    clean_db.seed("users", {"discord_id": 1})
    clean_db.seed("aliases", {"guild_id": GUILD, "discord_id": 1,
                              "alias_name": "sam"})
    clean_db.seed("wars", {
        "guild_id": GUILD, "channel_id": 10, "is_active": True,
        "war_start": "2026-12-05T00:00:00+00:00",
        "attack_counts": {"sam": 4, "other": 2},
        "missing_list": [], "missing_excluded": [{"name": "sam", "id": 1}],
        "absent_list": [],
    })

    approvals.apply_approved(
        {"guild_id": GUILD, "kind": "reset_war_attacks",
         "payload": {"channel_id": "10", "alias": "sam", "discord_id": "1"}},
        GUILD)

    war = clean_db.one("wars", channel_id=10)
    assert war["attack_counts"] == {"other": 2}
    assert war["missing_excluded"] == []
    assert [entry["name"] for entry in war["missing_list"]] == ["sam"]
    logs = clean_db.rows("war_logs")
    assert len(logs) == 1
    assert logs[0]["attacks"] == -4
    assert logs[0]["source"] == "staff"


def test_reset_war_attacks_needs_an_active_war(clean_db):
    with pytest.raises(approvals.ApprovalError):
        approvals.apply_approved(
            {"guild_id": GUILD, "kind": "reset_war_attacks",
             "payload": {"channel_id": "10", "alias": "sam", "discord_id": "1"}},
            GUILD)
    assert clean_db.rows("war_logs") == []


def test_change_plan_cancel_and_change(clean_db):
    approvals.apply_approved(
        {"guild_id": GUILD, "kind": "change_plan",
         "payload": {"action": "cancel"}}, GUILD)
    guild = clean_db.one("guilds", guild_id=GUILD)
    assert guild["premium_status"] == "expired"
    assert guild["plan"] is None

    approvals.apply_approved(
        {"guild_id": GUILD, "kind": "change_plan",
         "payload": {"action": "change", "premium_status": "premium",
                     "plan": "elite", "max_teams": 5}}, GUILD)
    guild = clean_db.one("guilds", guild_id=GUILD)
    assert guild["premium_status"] == "premium"
    assert guild["plan"] == "elite"
    assert guild["max_teams"] == 5


def test_change_channels_applier_updates_guild_and_team(clean_db):
    approvals.apply_approved(
        {"guild_id": GUILD, "kind": "change_channels",
         "payload": {"maze_channel_id": "123",
                     "absence_channel_id": "456"}}, GUILD)
    guild = clean_db.one("guilds", guild_id=GUILD)
    assert guild["maze_channel_id"] == 123
    assert guild["absence_channel_id"] == 456

    clean_db.seed("teams", {"id": 7, "guild_id": GUILD, "name": "Alpha",
                            "war_channel_id": 10})
    approvals.apply_approved(
        {"guild_id": GUILD, "kind": "change_channels",
         "payload": {"team_id": 7, "name": "Beta", "war_channel_id": "11",
                     "team_role_id": "555"}}, GUILD)
    team = clean_db.one("teams", id=7)
    assert team["name"] == "Beta"
    assert team["war_channel_id"] == 11
    assert team["team_role_id"] == 555


def test_team_mass_applier_adds_and_removes_players(clean_db):
    clean_db.seed("teams", {"id": 7, "guild_id": GUILD, "name": "Alpha"})
    clean_db.seed("users", {"discord_id": 1})
    clean_db.seed("team_players", {"team_id": 7, "discord_id": 1})

    approvals.apply_approved(
        {"guild_id": GUILD, "kind": "team_mass",
         "payload": {"team_id": 7, "add": ["2"], "remove": ["1"]}}, GUILD)

    roster = {row["discord_id"] for row in clean_db.rows("team_players")}
    assert roster == {2}

# ------------------------------------------------------- failure handling


class _BrokenClient:
    def table(self, *args, **kwargs):
        raise RuntimeError("database down")


def test_queue_change_returns_none_when_the_database_fails(clean_db, monkeypatch):
    monkeypatch.setattr(database, "supabase", _BrokenClient())

    assert approvals.queue_change(
        GUILD, 555, "delete_team", {"team_id": 7}, "Delete team") is None
    status = run(approvals.maybe_queue(
        _member(601), "delete_team", {"team_id": 7}, "Delete team", None))
    assert status == "failed"


def test_bypass_failure_is_reported_not_raised(clean_db):
    guild = _guild()
    owner = guild.owner

    def boom():
        raise RuntimeError("applier exploded")

    status = run(approvals.maybe_queue(
        owner, "delete_team", {"team_id": 7}, "Delete team", boom))

    assert status == "failed"
    assert clean_db.rows("pending_changes") == []
