"""Offline tests for the DM Player Pass entitlement helpers (no network)."""

import asyncio
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path

import pytest
from discord.ext import commands

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "bot"))

import entitlement  # noqa: E402
from fakes import FakeCtx, FakeMember  # noqa: E402

NOW = datetime(2030, 1, 1, tzinfo=timezone.utc)


def _iso(value):
    return value.astimezone(timezone.utc).isoformat()


def _pass(discord_id=42, **overrides):
    row = {
        "id": 1,
        "discord_id": discord_id,
        "kind": "player_monthly",
        "status": "active",
        "source": "manual",
        "external_ref": None,
        "starts_at": _iso(NOW - timedelta(days=2)),
        "expires_at": _iso(NOW + timedelta(days=5)),
    }
    row.update(overrides)
    return row


# --------------------------------------------------------------- state machine


def test_no_pass_rows_is_unlinked():
    state = entitlement.player_state(42, NOW, fetch=lambda _id: [])
    assert state["state"] == entitlement.UNLINKED
    assert state["days_left"] is None


def test_paid_pass_is_active():
    state = entitlement.player_state(42, NOW, fetch=lambda _id: [_pass()])
    assert state["state"] == entitlement.ACTIVE
    assert state["is_trial"] is False
    assert state["kind"] == "player_monthly"
    assert state["days_left"] == 5


def test_trial_row_is_entitled_and_flagged():
    state = entitlement.player_state(
        42, NOW, fetch=lambda _id: [_pass(external_ref="trial:42")]
    )
    assert state["state"] == entitlement.ACTIVE
    assert state["is_trial"] is True


def test_trial_that_ran_out_is_ended():
    state = entitlement.player_state(
        42,
        NOW,
        fetch=lambda _id: [
            _pass(external_ref="trial:42", expires_at=_iso(NOW - timedelta(minutes=1)))
        ],
    )
    assert state["state"] == entitlement.ENDED
    assert state["days_left"] == 0


def test_revoked_pass_is_ended():
    state = entitlement.player_state(42, NOW, fetch=lambda _id: [_pass(status="revoked")])
    assert state["state"] == entitlement.ENDED


def test_future_pass_is_not_active_yet():
    state = entitlement.player_state(
        42,
        NOW,
        fetch=lambda _id: [_pass(starts_at=_iso(NOW + timedelta(days=1)))],
    )
    assert state["state"] == entitlement.ENDED


def test_lookup_failure_is_unknown_not_ended():
    def boom(_id):
        raise RuntimeError("supabase down")

    state = entitlement.player_state(42, NOW, fetch=boom)
    assert state["state"] == entitlement.UNKNOWN


def test_any_active_row_wins_when_history_exists():
    rows = [
        _pass(id=1, external_ref="trial:42", expires_at=_iso(NOW - timedelta(days=1))),
        _pass(id=2, kind="player_yearly", starts_at=_iso(NOW)),
    ]
    state = entitlement.player_state(42, NOW, fetch=lambda _id: rows)
    assert state["state"] == entitlement.ACTIVE
    assert state["kind"] == "player_yearly"
    assert state["is_trial"] is False


def test_trial_detection_needs_both_source_and_ref():
    assert entitlement.is_trial_row({"source": "paddle", "external_ref": "trial:42"}) is False
    assert entitlement.is_trial_row({"source": "manual", "external_ref": "receipt-1"}) is False
    assert entitlement.is_trial_row({"source": "manual", "external_ref": "trial:42"}) is True


# ---------------------------------------------------------------------- copy


def test_links_use_the_configured_dashboard(monkeypatch):
    monkeypatch.setenv("DASHBOARD_URL", "https://dashboard.test/")
    assert entitlement.dashboard_base() == "https://dashboard.test"
    assert entitlement.player_url() == "https://dashboard.test/player"
    assert entitlement.player_url("islands") == "https://dashboard.test/islands"


def test_link_falls_back_to_the_public_site(monkeypatch):
    monkeypatch.delenv("DASHBOARD_URL", raising=False)
    assert entitlement.dashboard_base() == "https://drlohithealth.com"
    assert entitlement.player_url() == "https://drlohithealth.com/player"


def test_messages_name_the_right_step(monkeypatch):
    monkeypatch.setenv("DASHBOARD_URL", "https://dashboard.test")
    assert "14-day free trial" in entitlement.link_message()
    assert "trial has ended" in entitlement.subscribe_message()
    assert "dashboard.test/player" in entitlement.link_message()


def test_active_line_reads_as_a_pass(monkeypatch):
    monkeypatch.setenv("DASHBOARD_URL", "https://dashboard.test")
    trial = entitlement.player_state(42, NOW, fetch=lambda _id: [_pass(external_ref="trial:42")])
    assert "trial" in entitlement.active_line(trial)
    assert "5 days left" in entitlement.active_line(trial)
    assert "No active Player Pass" in entitlement.active_line({"state": entitlement.ENDED})


# ----------------------------------------------------------------- decorator


def test_predicate_allows_every_guild_command():
    ctx = FakeCtx()
    assert asyncio.run(entitlement.player_pass_predicate(ctx)) is True
    assert ctx.texts == []


def test_predicate_blocks_an_unlinked_dm_with_the_link(monkeypatch):
    monkeypatch.setenv("DASHBOARD_URL", "https://dashboard.test")
    ctx = FakeCtx(dm=True, author=FakeMember(77, "New Player"))
    with pytest.raises(commands.CheckFailure):
        asyncio.run(entitlement.player_pass_predicate(ctx))
    assert "dashboard.test/player" in ctx.texts[0]
    assert "free trial" in ctx.texts[0]


def test_predicate_blocks_an_ended_dm_with_the_subscribe_copy(monkeypatch, clean_db):
    monkeypatch.setenv("DASHBOARD_URL", "https://dashboard.test")
    clean_db.seed(
        "player_passes",
        _pass(
            discord_id=77,
            external_ref="trial:77",
            expires_at=_iso(datetime.now(timezone.utc) - timedelta(hours=2)),
        ),
    )
    ctx = FakeCtx(dm=True, author=FakeMember(77, "Trial Player"))
    with pytest.raises(commands.CheckFailure):
        asyncio.run(entitlement.player_pass_predicate(ctx))
    assert "trial has ended" in ctx.texts[0]
    assert "dashboard.test/player" in ctx.texts[0]


def test_predicate_allows_an_active_dm(clean_db):
    real_now = datetime.now(timezone.utc)
    clean_db.seed(
        "player_passes",
        _pass(
            discord_id=77,
            starts_at=_iso(real_now - timedelta(days=1)),
            expires_at=_iso(real_now + timedelta(days=6)),
        ),
    )
    ctx = FakeCtx(dm=True, author=FakeMember(77, "Paying Player"))
    assert asyncio.run(entitlement.player_pass_predicate(ctx)) is True
    assert ctx.texts == []


def test_predicate_fails_closed_when_the_lookup_breaks(monkeypatch, clean_db):
    monkeypatch.setenv("DASHBOARD_URL", "https://dashboard.test")
    monkeypatch.setattr(entitlement, "_fetch_rows", lambda _id: (_ for _ in ()).throw(RuntimeError("down")))
    ctx = FakeCtx(dm=True, author=FakeMember(77, "Player"))
    with pytest.raises(commands.CheckFailure):
        asyncio.run(entitlement.player_pass_predicate(ctx))
    assert "try again" in ctx.texts[0]
