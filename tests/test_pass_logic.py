import sys
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "bot"))

from pass_logic import pass_active  # noqa: E402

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


if __name__ == "__main__":
    unittest.main()
