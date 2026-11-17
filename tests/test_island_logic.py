import asyncio
import sys
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "bot"))
sys.path.insert(0, str(Path(__file__).resolve().parent))

from cogs.player_alerts import PlayerAlerts  # noqa: E402
from fakes import FakeBot, FakeMember  # noqa: E402
from island_logic import due_steps, next_pings, ping_key  # noqa: E402


class IslandLogicTests(unittest.TestCase):
    def test_cushion_due_and_grace(self):
        start = datetime(2030, 1, 1, tzinfo=timezone.utc)
        steps = [{"seq": 1, "kind": "skip", "node_label": "x50", "at_minutes": 60, "gems": 500}]
        self.assertEqual(due_steps(steps, start, 3, start + timedelta(minutes=62), []), steps)
        self.assertEqual(due_steps(steps, start, 3, start + timedelta(minutes=61), []), [])
        self.assertEqual(due_steps(steps, start, 3, start + timedelta(minutes=200), []), [])

    def test_revision_dedupe(self):
        start = datetime(2030, 1, 1, tzinfo=timezone.utc)
        steps = [{"seq": 1, "kind": "collect", "node_label": "x20", "at_minutes": 80, "gems": 0}]
        sent = [ping_key(3, 1)]
        self.assertEqual(due_steps(steps, start, 3, start + timedelta(minutes=82), sent), [])
        self.assertEqual(due_steps(steps, start, 4, start + timedelta(minutes=82), sent), steps)

    def test_next_pings_are_future_and_limited(self):
        start = datetime(2030, 1, 1, tzinfo=timezone.utc)
        steps = [
            {"seq": i, "kind": "skip", "node_label": f"n{i}", "at_minutes": i * 60, "gems": None}
            for i in range(1, 6)
        ]
        nxt = next_pings(steps, start, start + timedelta(minutes=130), 3)
        self.assertEqual([step["seq"] for step, _ in nxt], [3, 4, 5])
