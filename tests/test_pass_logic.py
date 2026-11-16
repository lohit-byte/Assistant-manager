import sys
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "bot"))

from pass_logic import active_holder_ids, pass_active  # noqa: E402

NOW = datetime(2030, 1, 1, tzinfo=timezone.utc)


class PassLogicTests(unittest.TestCase):
    def test_active_window(self):
        p = {
            "kind": "player_monthly",
            "status": "active",
            "starts_at": (NOW - timedelta(days=1)).isoformat(),
            "expires_at": (NOW + timedelta(days=1)).isoformat(),
        }
        self.assertTrue(pass_active([p], NOW))
        self.assertTrue(pass_active([{**p, "kind": "player_yearly"}], NOW))
        self.assertFalse(pass_active([{**p, "status": "revoked"}], NOW))
        self.assertFalse(
            pass_active([{**p, "expires_at": (NOW - timedelta(seconds=1)).isoformat()}], NOW)
        )
        self.assertFalse(pass_active([], NOW))

    def test_one_pass_covers_everything(self):
        p = {
            "kind": "player_yearly",
            "status": "active",
            "starts_at": NOW.isoformat(),
            "expires_at": None,
        }
        self.assertTrue(pass_active([p], NOW))
        self.assertFalse(pass_active([{**p, "kind": "something_else"}], NOW))


class HolderTests(unittest.TestCase):
    """The set of Discord ids the DM loops may deliver to."""

    def _pass(self, discord_id=7, **overrides):
        row = {
            "discord_id": discord_id,
            "kind": "player_monthly",
            "status": "active",
            "source": "manual",
            "starts_at": (NOW - timedelta(days=1)).isoformat(),
            "expires_at": (NOW + timedelta(days=1)).isoformat(),
        }
        row.update(overrides)
        return row

    def test_trial_rows_are_entitled_exactly_like_paid_passes(self):
        trial = self._pass(external_ref="trial:7")
        self.assertEqual(active_holder_ids([trial], NOW), {7})
        self.assertEqual(
            active_holder_ids([trial, self._pass(discord_id=8, kind="player_yearly")], NOW),
            {7, 8},
        )

    def test_expired_trial_and_revoked_pass_are_not_holders(self):
        rows = [
            self._pass(external_ref="trial:7"),
            self._pass(discord_id=8, expires_at=(NOW - timedelta(seconds=1)).isoformat()),
            self._pass(discord_id=9, status="revoked"),
            self._pass(discord_id=10, kind="something_else"),
        ]
        self.assertEqual(active_holder_ids(rows, NOW), {7})

    def test_string_ids_are_normalised_and_malformed_rows_skipped(self):
        rows = [
            self._pass(discord_id="123456789012345678"),
            {"discord_id": None, "kind": "player_monthly", "status": "active"},
            {"discord_id": 12, "kind": "player_monthly", "status": "active",
             "starts_at": "not-a-date", "expires_at": None},
        ]
        self.assertEqual(active_holder_ids(rows, NOW), {123456789012345678})

    def test_a_newer_pass_keeps_the_holder_entitled(self):
        rows = [
            self._pass(discord_id=7, expires_at=(NOW - timedelta(days=1)).isoformat()),
            self._pass(discord_id=7, starts_at=NOW.isoformat(), expires_at=None),
        ]
        self.assertEqual(active_holder_ids(rows, NOW), {7})
        self.assertEqual(active_holder_ids([], NOW), set())


if __name__ == "__main__":
    unittest.main()
