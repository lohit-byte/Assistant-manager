import sys
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "bot"))

from maze_logic import due_moments, moment_key, next_moments  # noqa: E402


class MazeLogicTests(unittest.TestCase):
    def test_due_and_grace(self):
        now = datetime(2030, 1, 1, tzinfo=timezone.utc)
        moments = [{"percent": "10%", "at": (now - timedelta(minutes=5)).isoformat()}]
        self.assertEqual(len(due_moments(moments, now, [])), 1)

        old = [{"percent": "10%", "at": (now - timedelta(minutes=90)).isoformat()}]
        self.assertEqual(due_moments(old, now, []), [])

    def test_dedupe_and_next(self):
        now = datetime(2030, 1, 1, tzinfo=timezone.utc)
        at = (now - timedelta(minutes=1)).isoformat()
        moments = [{"percent": "20%", "at": at}]
        key = moment_key(7, "20%", at)
        self.assertEqual(due_moments(moments, now, [key], event_id=7), [])

        future = [{"percent": "20%", "at": (now + timedelta(minutes=30)).isoformat()}]
        self.assertEqual(len(next_moments(future, now)), 1)


if __name__ == "__main__":
    unittest.main()
