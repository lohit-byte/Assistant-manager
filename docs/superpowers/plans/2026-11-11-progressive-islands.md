# Progressive Islands Implementation Plan (v6: skip-schedule pings)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ship Progressive Islands as the MLG-style subscription feature: staff capture a ladder and generate named skip schedules (target × buffer × timezone shift), each bound to a Discord role; the bot pings that role at every skip time **+2 minutes** so members never have to hold a guide in their head.

**Architecture:** Two pure Python modules — `bot/island_ladder.py` (ladder parsing/validation + per-node natural-time model) and `bot/island_schedule.py` (greedy collected-set selection + timeline generation) — feed a new cog (`bot/cogs/island.py`) that stores `progressive_events` and `progressive_schedules` in Supabase and runs the same 300 s scheduler lifecycle as Maze, with deterministic step times. No Perl, no external bot, no per-player state: subscribers are the role's members.

**Tech Stack:** Python 3 / `discord.py` 2.6 / Supabase (`asyncio.to_thread`), Next.js 14 client components + Tailwind, pytest (offline), `tsc` + `node scripts/check-*.cjs`.

**Spec:** `docs/superpowers/specs/2026-11-11-progressive-islands-design.md` (read it with this plan). Timing-model evidence: `docs/recon/2026-11-11-guider-algorithm.md`.

## Global Constraints

- Branch `feature/progressive-islands` from `deploy-on-main` in worktree `/root/work/am-main`. Never commit to `deploy-on-main`.
- `python3 -m pytest tests -q` must pass fully offline (205 tests at the start).
- Dashboard gates: `cd dashboard && ./node_modules/.bin/tsc --noEmit`, `node scripts/check-rating.cjs`, `node scripts/check-setup.cjs`.
- Names: command `!island` (aliases `pi`, `progressive`); route `/island`; help topic `island`; tables `progressive_*`.
- Item order/types: `gold`, `food`, `fight`, `breed`, `hatch`, `pvp`.
- Default drop model (per item: pool, minutes): gold 6/80, food 4/120, fight 1/120, breed 1/480, hatch 1/480, pvp 5/96. Overridable per event; never hardcoded in the generator (pass it in).
- `node_natural_minutes = max((count − pool) × interval)` over the node's required types.
- Ping time = `event_start + at_minutes + 2 minutes` (the collection cushion is applied at ping time only).
- Bot default `AllowedMentions` denies roles/everyone (`bot/main.py:32`): the role ping must pass `AllowedMentions(roles=True)` explicitly, and degrade to a plain send when the role is missing.
- Non-command paths (timers) re-check `check_premium_status` (`bot/main.py:101-136` covers commands only).
- New cog → also touch `bot/cogs/help.py` (topic list, overview field, `build_topic`, unknown-topic hint) and the bypass tuple at `bot/main.py:113`.
- Migrations: fresh-install block + idempotent block in `shared/schema.sql` + dated `shared/migrations/` file; every statement re-runnable; RLS `authenticated USING (true)`.
- Persistent/created Discord objects: no `discord.ui.View` needed in v1; if one is added it must be lazily built and registered in `cog_load` (`bot/cogs/war.py:265-291`).
- Every Supabase call through `asyncio.to_thread`, `.execute` passed uncalled; writes reply `❌ Database error: {e}`.
- Discord limits: embed field ≤ 1024 chars, ≤ 25 fields, help page ≤ 6000.

## Review Focus

Five failure modes most likely to hit a real alliance; each is pinned by a test in the task named.

1. **A mistyped requirement row** (e.g. `Σ counts ≠ progress_total`) producing a schedule with impossible timings — must be rejected at capture, naming the node. → Task 2/3.
2. **A target that cannot fit the remaining window** — schedule generation must refuse with the shortfall, not emit a timeline that ends after the event. → Task 4.
3. **Role deleted, or bot not allowed to mention it** — the ping still goes out without the mention, once, and the loop never raises. → Task 6.
4. **Restart / regenerate with pings still queued** — no duplicate ping for the same schedule step, no phantom ping from a superseded schedule revision. → Task 6.
5. **Trial expires mid-event** — pings stay silent while `!island help` still works. → Task 5 (help bypass) and Task 6 (premium re-check).

---

## Task 0: Capture and validate the live data (human, blocking — **nothing ships before this**)

Not code, and **deliberately first**: a wrong schedule costs a refund against a product the buyer still keeps for a month. The full procedure is in `docs/recon/2026-11-12-island-data-capture-protocol.md`; it needs one event run.

- [ ] **Ladder**: one screenshot per reward node as it becomes current (reward label, the six REWARD PROGRESS counts, the progress denominator, the zero-item claim price, event timer). Nodes 1–3 and 11+ are the gaps from the 12 Nov run; alliance screenshots can fill them.
- [ ] **Drop-rate check**: one node, uncollected, captured at 0 h / ~2 h / ~4 h — confirms the per-item drip rates and the price decay.
- [ ] **Variants**: ladder head for Vault and Relics when they next run; the weekly calendar for windows by type.
- [ ] **Enter the capture** into `tests/fixtures/island_ladder/<event>.json` and confirm every node passes `Σ counts == progress denominator`.

Then run the **validation gate** from the protocol before any user-facing release: ladder integrity → model sanity against archived numbers → dry run of one generated schedule against real play → one staff-only pilot event.

Implementation of Tasks 2–9 may be written and unit-tested while data is being gathered, but **must not be exposed to paying members** until the gate passes. A schedule that cannot be generated from captured data is never shown; the bot says what is missing instead of guessing.

---

## Task 1: Branch and docs

**Files:** none created beyond the docs already on disk.

- [ ] **Step 1: Create the branch and commit the docs**

```bash
cd /root/work/am-main && git checkout -b feature/progressive-islands
git add docs/recon docs/superpowers/specs/2026-11-11-progressive-islands-design.md docs/superpowers/plans/2026-11-11-progressive-islands.md
git commit -m "docs: progressive islands design v6 (skip-schedule pings) and plan"
```

- [ ] **Step 2: Confirm the green baseline**

Run: `python3 -m pytest tests -q`
Expected: PASS (205).

---

## Task 2: Ladder model, validation and natural-time maths

**Files:**
- Create: `bot/island_ladder.py`
- Create: `tests/fixtures/island_ladder/live-cells.json` (the captured rows so far)
- Test: `tests/test_island_ladder.py`

**Interfaces:**
- Produces (used by Tasks 3–6):
  - `ITEMS: tuple[str, ...]` = `("gold","food","fight","breed","hatch","pvp")`
  - `DEFAULT_DROP: dict[str, tuple[int, int]]` — item → `(pool, minutes_per_item)`
  - `LadderNode(index: int, label: str, cells: int, counts: dict[str,int], progress_total: int | None, price: int | None, ignored: bool)`
  - `Ladder(kind: str, duration_hours: int, nodes: tuple[LadderNode, ...], drop: dict[str, tuple[int,int]])`
  - `parse_ladder(payload: dict) -> tuple[Ladder | None, list[str]]` — `(ladder, errors)`; errors are human-readable, no exceptions
  - `item_total(node: LadderNode) -> int`
  - `natural_minutes(node: LadderNode, drop: dict[str, tuple[int,int]]) -> int`

- [ ] **Step 1: Create the fixture**

`tests/fixtures/island_ladder/live-cells.json` — the nodes captured from the live event; each with `label`, `cells`, `progress_total`, `counts`. Include at least:

```jsonc
{"event_kind": "cells", "duration_hours": 96,
 "nodes": [
   {"label": "x50",  "cells": 50,  "progress_total": 100, "price": null,
    "counts": {"gold": 52, "food": 28, "fight": 3, "hatch": 7, "pvp": 10}},
   {"label": "x100", "cells": 100, "progress_total": 69, "price": 452,
    "counts": {"gold": 37, "food": 20, "breed": 5, "pvp": 7}},
   {"label": "x100", "cells": 100, "progress_total": 55, "price": 394,
    "counts": {"gold": 30, "food": 17, "fight": 3, "hatch": 5}}
 ]}
```

- [ ] **Step 2: Write the failing tests**

```python
import json, pathlib
from island_ladder import parse_ladder, natural_minutes, item_total, DEFAULT_DROP, LadderNode

FIX = pathlib.Path(__file__).parent / "fixtures" / "island_ladder" / "live-cells.json"

def test_live_capture_parses_and_sums_match_progress_bar():
    ladder, errors = parse_ladder(json.loads(FIX.read_text()))
    assert errors == []
    assert [n.index for n in ladder.nodes] == [1, 2, 3]
    assert item_total(ladder.nodes[0]) == 100          # bar said 9/100
    assert item_total(ladder.nodes[1]) == 69           # 0/69
    assert item_total(ladder.nodes[2]) == 55           # 0/55

def test_gold_bottleneck_matches_archived_guide_numbers():
    # archived guides: 25 gold => 25h20m, 49 gold => 57h20m, 54 gold => 64h
    def node(gold):
        return LadderNode(index=1, label="n", cells=0, counts={"gold": gold},
                          progress_total=None, price=None, ignored=False)
    assert natural_minutes(node(25), DEFAULT_DROP) == 1520
    assert natural_minutes(node(49), DEFAULT_DROP) == 3440
    assert natural_minutes(node(54), DEFAULT_DROP) == 3840

def test_counts_within_pool_have_zero_natural_time():
    ...  # 3 gold (pool 6) -> 0

def test_progress_total_mismatch_is_an_error():
    payload = json.loads(FIX.read_text())
    payload["nodes"][1]["progress_total"] = 70
    ladder, errors = parse_ladder(payload)
    assert ladder is None
    assert any("x100" in e or "node 2" in e.lower() for e in errors)

def test_unknown_item_and_negative_counts_are_errors():
    ...

def test_drop_override_is_honoured():
    payload = json.loads(FIX.read_text())
    payload["drop"] = {**{"gold": [6, 40]}}
    ladder, errors = parse_ladder(payload)
    assert errors == [] and ladder.drop["gold"] == (6, 40)
```

- [ ] **Step 3: Run to verify it fails**

Run: `python3 -m pytest tests/test_island_ladder.py -q`
Expected: FAIL — `ModuleNotFoundError: No module named 'island_ladder'`.

- [ ] **Step 4: Implement `bot/island_ladder.py`**

- `parse_ladder`: validate shape (dict, `nodes` list non-empty), each node's `label` non-empty, `counts` keys in `ITEMS` with ints ≥ 0, `cells` int ≥ 0, `progress_total` optional — when present require `Σ counts == progress_total` and report both numbers on mismatch; `price` optional int ≥ 0; unknown top-level `drop` keys are an error. Returns `(None, errors)` when any error exists (never a partially built ladder).
- `natural_minutes`: `max(0, count − pool) × interval` over required types, take the max; missing/zero counts contribute nothing; an empty requirement set → 0.
- `DEFAULT_DROP` as in Global Constraints; `parse_ladder` shallow-merges a payload `drop` over it, coercing lists to tuples.

- [ ] **Step 5: Run to verify it passes**

Run: `python3 -m pytest tests/test_island_ladder.py -q`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add bot/island_ladder.py tests/test_island_ladder.py tests/fixtures/island_ladder
git commit -m "feat(island): ladder validation and natural-time model"
```

---

## Task 3: Schedule generation

**Files:**
- Create: `bot/island_schedule.py`
- Test: `tests/test_island_schedule.py`

**Interfaces:**
- Consumes: `Ladder`, `LadderNode`, `natural_minutes`, `item_total`.
- Produces (used by Tasks 5–6):
  - `ScheduleError(message: str, code: str)` — codes: `target_out_of_range`, `buffer_too_large`, `empty_ladder`
  - `Step(seq: int, kind: str, node_label: str, at_minutes: int, gems: int | None)` — `kind ∈ {"collect","skip"}`
  - `Schedule(name: str, target_index: int, buffer_hours: int, shift_minutes: int, steps: tuple[Step, ...], total_skip_gems: int | None)`
  - `generate_schedule(ladder, target_index, window_minutes, *, buffer_hours: int = 0, shift_minutes: int = 0, name: str = "") -> Schedule`
  - `step_ping_minutes(step: Step) -> int` → `at_minutes + 2` (the collection cushion)

- [ ] **Step 1: Write the failing tests**

```python
import pytest
from island_ladder import parse_ladder, DEFAULT_DROP, LadderNode, Ladder
from island_schedule import generate_schedule, ScheduleError, step_ping_minutes

def ladder(*gold):
    nodes = tuple(LadderNode(index=i+1, label=f"n{i+1}", cells=10, counts={"gold": g},
                             progress_total=None, price=None, ignored=False)
                  for i, g in enumerate(gold))
    return Ladder(kind="cells", duration_hours=96, nodes=nodes, drop=DEFAULT_DROP)

def test_small_ladder_fits_without_skips():
    # 7 gold -> (7-6)*80 = 80 min each; three nodes = 240 min in a 96h window
    sched = generate_schedule(ladder(7, 7, 7), 3, 96*60, buffer_hours=7)
    assert [s.kind for s in sched.steps] == ["collect", "collect", "collect"]
    assert [s.at_minutes for s in sched.steps] == [80, 160, 240]
    assert sched.total_skip_gems == 0

def test_heavy_ladder_skips_the_expensive_hours():
    # 54 gold -> 3840 min per node; three nodes = 11520 min > 96h-7h window
    sched = generate_schedule(ladder(54, 54, 54), 3, 96*60, buffer_hours=7)
    assert len(sched.steps) == 3
    assert sum(1 for s in sched.steps if s.kind == "skip") >= 1
    assert sched.steps[-1].at_minutes <= 96*60 - 7*60

def test_steps_are_ordered_and_cover_every_node():
    sched = generate_schedule(ladder(10, 30, 54, 54), 4, 96*60, buffer_hours=7)
    assert [s.seq for s in sched.steps] == [1, 2, 3, 4]
    ats = [s.at_minutes for s in sched.steps]
    assert ats == sorted(ats)

def test_target_out_of_range_and_buffer_too_large_raise():
    with pytest.raises(ScheduleError) as e1:
        generate_schedule(ladder(10), 2, 96*60)
    assert e1.value.code == "target_out_of_range"
    with pytest.raises(ScheduleError) as e2:
        generate_schedule(ladder(10), 1, 60, buffer_hours=7)
    assert e2.value.code == "buffer_too_large"

def test_gem_estimates_appear_only_when_prices_exist():
    ...  # nodes with price=600 -> step.gems == 600 on the skip step; price=None -> None

def test_shift_moves_every_step_and_stays_in_window():
    base = generate_schedule(ladder(10, 30), 2, 96*60)
    shifted = generate_schedule(ladder(10, 30), 2, 96*60, shift_minutes=120)
    assert [s.at_minutes for s in shifted.steps] == [a + 120 for a in (s.at_minutes for s in base.steps)]
    assert shifted.steps[-1].at_minutes <= 96*60

def test_ping_minutes_include_the_two_minute_cushion():
    sched = generate_schedule(ladder(7), 1, 96*60)
    assert step_ping_minutes(sched.steps[0]) == 82
```

- [ ] **Step 2: Run to verify it fails**

Run: `python3 -m pytest tests/test_island_schedule.py -q`
Expected: FAIL — `ModuleNotFoundError: No module named 'island_schedule'`.

- [ ] **Step 3: Implement `bot/island_schedule.py`**

Rules (from the spec's schedule generation section):
1. Validate `1 ≤ target_index ≤ len(nodes)`; `available = window_minutes − buffer_hours*60` must be > 0 and ≥ the minimum feasible timeline; otherwise raise `ScheduleError`.
2. Collected set: start empty; candidates = nodes `1..target` with `natural_minutes > 0`; greedily add in descending order of `item_total / natural_minutes` (items saved per minute; tie-break lower `index`) while `Σ natural ≤ available`.
3. `leftover = available − Σ natural(collected)`, split evenly across skipped nodes (`leftover // skipped`), capped at each node's `natural_minutes`.
4. Timeline: `at = 0`; for each node in order: `at += (natural if collected else share)`; emit step `collect` (gems 0) or `skip` (gems = `node.price`, else `None`). Skip steps with `gems is None` still count.
5. `shift_minutes`: add to every `at`, then clamp so the last `at ≤ window_minutes`; if the shift cannot fit, clamp to the largest allowed shift.
6. `total_skip_gems` = sum of known prices on skip steps if **all** skip steps have a price, else `None`.
7. `Step.seq` is 1-based and contiguous.

- [ ] **Step 4: Run to verify it passes**

Run: `python3 -m pytest tests/test_island_schedule.py -q`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add bot/island_schedule.py tests/test_island_schedule.py
git commit -m "feat(island): skip-schedule generation from captured requirements"
```

---

## Task 4: Schema, migration and test-fake registration

**Files:**
- Modify: `shared/schema.sql` (fresh-install + idempotent migration sections)
- Create: `shared/migrations/2026-11-11-progressive-islands.sql`
- Modify: `tests/fakes.py`
- Test: none (read-checklist verification; DB is not exercised offline)

**Interfaces:**
- Produces tables used by Tasks 5–8: `progressive_events`, `progressive_schedules` (columns exactly as spec's data model).

- [ ] **Step 1: Add the fresh-install block**

After `player_ping_settings` (`shared/schema.sql:147`), numbered `-- 11.`: both tables with `guild_id … REFERENCES guilds(guild_id) ON DELETE CASCADE`, `TIMESTAMP WITH TIME ZONE`, `JSONB` for `ladder`, `drop_config`, `steps`, `sent_pings`, `UNIQUE (event_id, name)` on schedules.

- [ ] **Step 2: Add the idempotent migration block**

Append to the "MIGRATIONS for existing databases" section with its own banner: `CREATE TABLE IF NOT EXISTS` for both; `ADD COLUMN IF NOT EXISTS` for every late column (`drop_config`, `announce_started`, `announce_ended`, `role_id`, `shift_minutes`, `total_skip_gems`, `sent_pings`, `revision`); `CREATE INDEX IF NOT EXISTS progressive_schedules_event_idx ON progressive_schedules (event_id)`; for both tables `ENABLE ROW LEVEL SECURITY`, `DROP POLICY IF EXISTS …`, `CREATE POLICY … FOR ALL TO authenticated USING (true) WITH CHECK (true)`.

- [ ] **Step 3: Create the dated migration file**

`shared/migrations/2026-11-11-progressive-islands.sql` — same DDL, dated header in the style of `shared/migrations/2026-11-11-guild-roles-and-channels.sql:1-11`, "safe to run repeatedly".

- [ ] **Step 4: Register the tables in the fake DB**

`tests/fakes.py`: add `"progressive_events"` and `"progressive_schedules"` to `FakeDB.TABLES` (`:35-39`); add `progressive_events.guild_id → guilds` and `progressive_schedules.guild_id → guilds` to `_check_fk` (`:130-147`).

- [ ] **Step 5: Verify by reading and run the suite**

Checklist: both tables appear in both halves; every late column has `ADD COLUMN IF NOT EXISTS`; RLS enabled on both; `DROP POLICY IF EXISTS` before each `CREATE POLICY`; the migration half is independently runnable.

Run: `python3 -m pytest tests -q` — expected PASS.

- [ ] **Step 6: Commit**

```bash
git add shared/schema.sql shared/migrations/2026-11-11-progressive-islands.sql tests/fakes.py
git commit -m "feat(db): progressive events and skip schedules"
```

---

## Task 5: Bot cog — commands, help and premium wiring

**Files:**
- Create: `bot/cogs/island.py`
- Modify: `bot/cogs/help.py` (topic list `:9`, overview field, `build_topic` branch, unknown-topic hint `:176`)
- Modify: `bot/main.py:113` (help-bypass tuple → `("war", "race", "maze", "island")`)
- Test: `tests/test_progressive.py`

**Interfaces:**
- Consumes: `island_ladder.parse_ladder`, `island_ladder.natural_minutes`, `island_schedule.generate_schedule`, `database.supabase`, `database.is_staff_member`, `database.check_premium_status`.
- Produces: `class ProgressiveIslands(commands.Cog)` in `cogs.island` + `async def setup(bot)`; helpers `_get_event(guild_id)`, `_get_schedule(guild_id, name)`, `_save_schedule(...)`, `_render_timeline(schedule, event)`, `_parse_window(duration, time_input, now)`, `_slug(text)`.

- [ ] **Step 1: Write the failing command tests**

```python
def test_schedules_without_event_says_none():
    ctx = FakeCtx(guild_id=1)
    run(call(ProgressiveIslands.island, cog, ctx, "schedules"))
    assert "no progressive island" in ctx.sent[-1].lower()

def test_start_requires_staff_and_creates_the_event():
    ctx = FakeCtx(author_is_staff=False)
    run(call(ProgressiveIslands.island, cog, ctx, "start", "cells", "3d16h"))
    assert "admin or staff" in ctx.sent[-1].lower()
    ctx = FakeCtx(author_is_staff=True)
    run(call(ProgressiveIslands.island, cog, ctx, "start", "cells", "3d16h"))
    row = DB.tables["progressive_events"][0]
    assert row["event_kind"] == "cells" and row["event_end"] is not None

def test_schedule_add_generates_steps_and_refuses_bad_target():
    seed_event(); seed_ladder(...)                      # writes the event ladder JSONB
    ctx = FakeCtx(author_is_staff=True)
    run(call(ProgressiveIslands.island, cog, ctx, "schedule", "add", "300-7hr", "8", "7"))
    row = DB.tables["progressive_schedules"][0]
    assert row["target_index"] == 8 and row["buffer_hours"] == 7
    assert len(row["steps"]) == 8
    run(call(ProgressiveIslands.island, cog, ctx, "schedule", "add", "bad", "99", "0"))
    assert "target" in ctx.sent[-1].lower()

def test_schedule_role_binds_a_discord_role():
    ...  # FakeCtx with role_mentions -> row.role_id set; missing mention -> usage reply

def test_preview_paginates_within_embed_limits():
    ...  # 20-step schedule -> <= 25 fields, each value <= 1024

def test_island_help_is_reachable_on_an_expired_trial():
    ...  # main.premium_gate allows "!island help" (bypass tuple)

def test_stop_requires_staff_and_deletes_schedules():
    ...
```

- [ ] **Step 2: Run to verify it fails**

Run: `python3 -m pytest tests/test_progressive.py -q`
Expected: FAIL — `ModuleNotFoundError: cogs.island`.

- [ ] **Step 3: Implement the command dispatch**

- `@commands.command(name="island", aliases=["pi", "progressive"])`, `@commands.guild_only()`, `async def island(self, ctx, action=None, arg1=None, *, arg2=None)` dispatching on `action.lower()`.
- Public: `help`, `schedules`, `status`. Staff (`await is_staff_member(ctx.author)`): `start`, `ladder`, `schedule`, `ping`, `stop`.
- `start <kind> <end>`: duration per kind (`REWARD_KINDS = {"cells": 96, "vault": 48, "relics": 72}`; unknown kind → usage), parse `3d16h`/`DD-MM`, store event row, announce, `restore_schedules()`.
- `ladder`: reply with where to enter it (dashboard) + a status line of how many nodes are captured.
- `schedule add <name> <target> <buffer_hours> [shift_minutes]`: load ladder from the event row; `parse_ladder`; on errors reply the first 3; `generate_schedule` with `window_minutes` from the row; on `ScheduleError` reply the human message (`target_out_of_range` → "the ladder only has N nodes"; `buffer_too_large` → show remaining window); upsert on `(event_id, name)` with `revision + 1`; reply the timeline summary.
- `schedule role <name> @role`: require `ctx.message.role_mentions`; store `role_id`; reply.
- `schedule list|delete <name>`: name list with target/buffer/role/steps count; delete cascades.
- `schedule preview <name>`: paginate steps into ≤ 8 per field, localised with `<t:…:R>`.
- `ping <name>`: fire the next pending step immediately (staff test path), same renderer as the scheduler.
- `stop`: delete event (schedules cascade), `_cancel(guild_id)`.

- [ ] **Step 4: Wire help and the premium allowlist**

`bot/cogs/help.py`: add `island` to the topic list, an overview field, a `build_topic` branch (player vs staff), the unknown-topic hint. `bot/main.py:113`: add `"island"` to the tuple.

- [ ] **Step 5: Run to verify it passes**

Run: `python3 -m pytest tests/test_progressive.py -q` then `python3 -m pytest tests -q`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add bot/cogs/island.py bot/cogs/help.py bot/main.py tests/test_progressive.py
git commit -m "feat(bot): !island event, ladder and schedule commands"
```

---

## Task 6: Scheduler — role pings at step times +2 min, dedupe, announcements

**Files:**
- Modify: `bot/cogs/island.py` (scheduler block)
- Test: `tests/test_progressive.py` (append)

**Interfaces:**
- Produces: `ProgressiveIslands.cog_load()`, `cog_unload()`, `_sync_loop()`, `restore_schedules()`, `schedule_pings(guild_id, event, schedule)`, `fire_step(...)`, `_ping_key(schedule_id, seq)`, `_mention_or_plain(channel, role_id)`.

- [ ] **Step 1: Write the failing scheduler tests**

```python
def test_restore_creates_one_timer_per_future_step():
    seed_event(start="2099-01-01T00:00:00+00:00", end="2099-01-05T00:00:00+00:00")
    seed_schedule(steps=[{"seq": 1, "kind": "skip", "node_label": "x100", "at_minutes": 60, "gems": 400}])
    run(cog.restore_schedules())
    assert len(cog.timers[1]) == 1
    for t in cog.timers[1]: t.cancel()

def test_ping_time_includes_the_two_minute_cushion():
    ...  # compute the scheduled delay for at_minutes=60; expected event_start+62min

def test_missing_role_degrades_to_plain_ping():
    seed_schedule(role_id=999)          # role not in the fake guild
    run(cog.fire_step(...))
    assert ctx.channel_messages[-1]      # sent, without a mention, no exception

def test_duplicate_step_is_not_pinged_twice():
    ...  # sent_pings already contains _ping_key(id, seq) -> nothing sent

def test_regenerated_schedule_drops_old_timers():
    ...  # revision bump -> signature change -> old tasks cancelled, new ones created

def test_expired_guild_gets_no_ping():
    ...  # premium expired -> no send; premium_gate still allows !island help

def test_end_announcement_fires_once():
    ...  # now >= event_end and announce_ended False -> one message; second call none
```

- [ ] **Step 2: Run to verify it fails**

Run: `python3 -m pytest tests/test_progressive.py -q`
Expected: FAIL — `AttributeError: ... restore_schedules`.

- [ ] **Step 3: Implement the scheduler**

- `cog_load`: `self._sync_task = asyncio.create_task(self._sync_loop())`; `cog_unload` cancels.
- `_sync_loop`: `await self.bot.wait_until_ready()`; every 300 s `restore_schedules()` inside `try/except asyncio.CancelledError: raise` + `except Exception: print(...)`.
- `restore_schedules`: select events and their schedules; per guild build a signature over `(event_start, event_end, channel_id, [(schedule.id, schedule.revision)])`; unchanged → keep timers; changed → `_cancel(guild_id)` and `schedule_pings(...)`; cancel guilds whose event vanished.
- `schedule_pings`: for each schedule step with `event_start + at_minutes + 2 min > now`, `asyncio.create_task(fire_step(...))`; fire immediately when the ping time is within the last 5 minutes (Maze parity: `-300 < delay <= 0`).
- `fire_step`: re-read event + schedule; bail on missing row, changed revision, `announce_started` false, premium failure, or `_ping_key` already in `sent_pings`; send the embed with the role mention when the role exists and `mention_everyone`/`roles` permission allows (`AllowedMentions(roles=True)`), else plain; append the key to `sent_pings[-50:]` only after delivery.
- Announcements: start (from `start`), end (when `now >= event_end` and `announce_ended` false) — exactly once each.
- Embed copy: `⏱ **Skip step 7/12 — 300 cells**`, description with node label, expected gems (`~N` when known, else "price shown in game"), `<t:…:R>` ping time; footer with buffer variant.

- [ ] **Step 4: Run to verify it passes**

Run: `python3 -m pytest tests -q`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add bot/cogs/island.py tests/test_progressive.py
git commit -m "feat(bot): role-pinged skip schedules with dedupe and announcements"
```

---

## Task 7: Dashboard types and data helpers

**Files:**
- Modify: `dashboard/lib/types.ts`, `dashboard/lib/data.ts`
- Verify: `tsc --noEmit`

**Interfaces:**
- Produces (used by Task 8): `ProgressiveEventRow`, `ProgressiveScheduleRow`, `ProgressiveLadder`, `ProgressiveLadderNode`, `ProgressiveStep`, `ProgressiveEventPatch`; `getProgressiveEvent`, `saveProgressiveEvent`, `deleteProgressiveEvent`, `listProgressiveSchedules`, `deleteProgressiveSchedule`.

- [ ] **Step 1: Add the types** mirroring Task 4's columns (`Id` for Discord ids, `steps: ProgressiveStep[]`, `ladder: ProgressiveLadder`).
- [ ] **Step 2: Add the helpers** following `dashboard/lib/data.ts:152-203` (`maybeSingle`, `throwIfError`, `upsert(..., { onConflict: 'guild_id' })`).
- [ ] **Step 3: Verify** — `cd dashboard && ./node_modules/.bin/tsc --noEmit` → exit 0.
- [ ] **Step 4: Commit** — `git add dashboard/lib && git commit -m "feat(dashboard): progressive islands types and data helpers"`.

---

## Task 8: Dashboard page — ladder intake, schedules, subscribers

**Files:**
- Create: `dashboard/app/dashboard/[guildId]/island/page.tsx`
- Modify: `dashboard/components/guild-shell.tsx` (`NAV_GROUPS` Events group after Maze `:92`)
- Verify: `tsc`, optional `next build`

- [ ] **Step 1: Build the page** (`'use client'`, `useGuild()`, refetch after writes, toasts, `disabled={readOnly || !isStaff}` on controls).

Cards:
1. **Event** — kind, start/end (`toDateTimeLocal`/`fromDateTimeLocal`), announcement channel display, save/delete, end-early.
2. **Ladder** — a row editor (label, cells, six count inputs, price, progress total) with live validation (`Σ counts === progress_total`), a paste-import box (`label, cells, gold, food, fight, breed, hatch, pvp, progress_total, price` per line), computed natural-time column per node, and Save. This is the critical screen.
3. **Schedules** — one card per schedule: name, target, buffer, role name (`<@&id>`), steps count, estimated gems, timeline preview (offset → local time via `formatDateTime`), delete. "How to add" hint: `!island schedule add <name> <target> <buffer>` then `!island schedule role <name> @role`.
4. **Subscribers** — for each scheduled role, its member count from the guild role list; note that players opt in by picking the role.

- [ ] **Step 2: Register the nav entry** — `{ name: 'Islands', segment: '/island', icon: Layers, hint: '…' }` in `NAV_GROUPS` (not the dead `NAV_ITEMS`).
- [ ] **Step 3: Verify** — `tsc --noEmit`, `check-rating.cjs`, `check-setup.cjs`; `next build` if fonts/network available.
- [ ] **Step 4: Commit.**

---

## Task 9: README, deploy notes and full verification

**Files:** `README.md`

- [ ] **Step 1: Document** the feature (what staff/players do), the migration step, and the per-event workflow (`start` → capture ladder in dashboard → `schedule add` → bind role → announce).
- [ ] **Step 2: Full gate**

```bash
cd /root/work/am-main && python3 -m pytest tests -q
cd dashboard && ./node_modules/.bin/tsc --noEmit
cd dashboard && node scripts/check-rating.cjs && node scripts/check-setup.cjs
```

Expected: pytest PASS; tsc exit 0; both checks `passed`.

- [ ] **Step 3: Fresh-eyes diff review** — `git diff deploy-on-main...HEAD --stat`; confirm the contracts line up: ladder JSON ↔ `progressive_events.ladder` ↔ dashboard types; `Step` shape ↔ `progressive_schedules.steps` ↔ timeline preview; ping minutes ↔ scheduler tests.
- [ ] **Step 4: Refresh the graph** — `cd /root/work/am-main && graphify update .`
- [ ] **Step 5: Commit.**

---

## Execution notes

- **Hold:** implementation does not start until the owner says so after the next event's capture; the data gate in Task 0 and its validation protocol are mandatory before anything is exposed to paying members.
- Tasks 2 → 3 are strictly sequential (generator needs the model). Task 4 is independent. Task 5 needs 2 + 3 + 4. Task 6 needs 5. Tasks 7–8 need only 4 and can run in parallel with 5–6. Task 9 last.
- Gem estimates appear only for nodes whose price was captured; otherwise pings quote the live in-game price. This keeps the bot honest about what it knows.
- If the capture reveals that a default drip rate is wrong, change the event's `drop_config` — no code change, and the model-sanity tests pin the behaviour.
