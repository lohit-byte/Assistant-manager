# Progressive Islands — data capture protocol (next event run)

Purpose: collect everything the skip-schedule generator needs **before** we build and ship, so the bot never guesses. A wrong schedule means refunds against a product the buyer keeps for a month — correctness comes first.

Event rhythm (from the 11–12 Nov run): starts **Sunday ≈16:30 IST**, ends **Thursday ≈16:30 IST** (96 h). Reward ladder ≈15–20 nodes: cells at ranks R0–R5 interleaved with card packs, chests, avatars, Tales Keys, tokens.

## 1. The ladder (required — one capture per node)

For **every** reward node, one screenshot of the event screen showing:

| Field | Where | Why |
|---|---|---|
| Node label | highlighted reward card (`x20`, `x100 (R1)`, `Tales Key`, …) | names the node |
| Requirement counts | REWARD PROGRESS rows (`Collect Gold 0/52`, `Feed 0/28`, `Fight 0/3`, `Breed 0/6`, `Hatch 0/7`, `Fight Multiplayer 0/10`) | the node's item cost |
| Progress denominator | the bar above the rows (`0/100`) | integrity check: must equal the sum of the rows |
| Claim price | gem price under the highlighted reward | optional estimate; taken with 0 items collected |
| Event timer | top-left (`16h 58m`) | anchors the capture to event time |

Rules:
- Capture a node **as soon as it becomes current** (yellow card), before collecting anything, so the counts read `0/N` and the price is the zero-item price.
- If you gemmed past a node before capturing it, mark it missing — another player's screenshot can fill it (any player, same node).
- A cropped screenshot showing only the REWARD PROGRESS panel is fine; crop freely.
- Nodes 1–3 are the easiest to miss (claimed early). Grab them in the first hours, or ask a player who starts slow.

## 2. Drop-rate validation (required — three captures)

Our model assumes per-item drip rates (gold 1/80 min, pool 6; food 1/120, pool 4; fight 1/120; breed 1/480; hatch 1/480; PvP 1/96). Those come from old data and need one confirmation:

- Pick **one** node, do **not** collect anything, and screenshot the REWARD PROGRESS panel at three points: **0 h, ~2 h, ~4 h** after it becomes current.
- The counters and the claim price together give the actual drip rate and the price decay.

If the measured rates differ from the defaults, they go into the event config — no code change.

**Price decay is no longer an open question (verified 2026-11-25).** Six captures of the live
Equipment challenge — node 4 at 35/44 → 7 gems, 36/44 → 6, 37/44 → 6 and node 5 at 5/58 → 280,
6/58 → 278, 12/58 → 223 — reproduce exactly with the community guider's item cost tables
(`ML_progressiveGuider.pl`): gold 1, 2, 4, 5, 7, 8…, food/PvP triangular, fight 2r²+r,
breed/hatch triangular+2r, then `ceil(price × raw(remaining) / raw(counts))`. The captured
`price` is the zero-collected price, so the node's hidden discount falls out of it
(live ladder: 45 / 30 / 25 / 40 / 50 / 50 %). `dashboard/lib/island-plan.ts` implements this and
`tests/island-plan.test.ts` pins all six captures.

## 3. Variants (nice to have)

- One screenshot of the **Vault** and **Relics** events when they next run, showing the ladder head, to confirm the same structure.
- The official weekly calendar text/screenshot, for event windows by type.

## 4. Delivery

- Put everything in one folder on the phone, e.g. `/sdcard/Discord bot/progressive island/<event-name>/` (create one per event).
- Tell the agent the folder path — it reads the files directly, no adb or chat uploads needed.
- Alliance screenshots from Discord: download to the same folder; duplicates are fine, the capture is deduplicated by node label + counts.

## 5. What we do NOT need

- Gem spends, pack openings, or progress screenshots after a node is claimed (the requirement panel is only visible while the node is current).
- Perfect timing: the timer in each screenshot anchors it well enough.

## 6. Validation gate before the feature ships

Nothing user-facing goes live until all four pass:

1. **Ladder integrity** — for every node, `Σ counts == progress denominator`; every node 1..target present; unit test fails on any mismatch.
2. **Model sanity** — the natural-time model reproduces the archived guides' numbers exactly (25 gold → 25 h 20 m, 49 → 57 h 20 m, 54 → 64 h) and the measured drip rates from §2.
3. **Dry run** — generate a schedule for a captured event and compare its predicted step times against real play for at least one node (when does it naturally complete vs prediction).
4. **Pilot one event** — staff-only roles, pings compared against actual play by a handful of players, before announcing it to paying members.

Gem figures stay labelled as estimates; the in-game claim price is authoritative, and when a node's price was never captured the ping says "price in game" instead of a number.
