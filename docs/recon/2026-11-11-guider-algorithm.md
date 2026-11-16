# Progressive Islands guider — mechanics & algorithm spec (War Dragons Perl → Monster Legends port)

Date: 2026-11-11
Author: guider-analyst (recon)
Status: **recon complete, no project code touched.** Inputs and the Perl optimiser were read top-to-bottom; the optimiser was executed on 6 shipped inputs (plus synthetic variants) to capture real output.
Scope: `ML_progressiveGuider.pl` (969 lines), `README.md`, `Progressive-Islands-Guide-Notes.txt`, `Inputs/*.txt`, and the Monster Legends wiki/Help Center for cross-checking.

Source material (read-only, outside the repo):
`/sdcard/Download/Progressive-Islands-Guider-readable/`

Citations below use `ML_progressiveGuider.pl:NN` for the Perl source, `README.md:NN` and `Progressive-Islands-Guide-Notes.txt:NN` for the docs, and `Inputs/<file>:NN` for example inputs.

---

## 0. TL;DR / verdict

- The Perl program is a **greedy marginal-benefit allocator**, not a DP or an exhaustive search. It builds, for every reward node, a **gem-cost-vs-time curve** (cost of the remaining items after `t` minutes of natural collection), then distributes a fixed **time budget** (event duration) across nodes one `login-increment` at a time, always giving the next increment to the node with the **largest gem saving** for that increment.
- Objective: **minimise total gems spent** subject to "total collection time ≤ event duration". It is *not* lexicographic, does not minimise time, and never trades time against gems (it always spends the whole budget).
- The mechanics model is: **ordered reward ladder**, each reward ("node") requires counts of 6 item types; each item type accumulates in a pool that refills on a fixed timer; the gem price to claim a reward early equals the sum of the uncollected items' prices × a **per-node discount %**, which the program *deduces* from the node's declared total cost.
- There is **no randomness** in the algorithm and no I/O other than reading the input and printing to stdout. Everything is small integer arithmetic (one `ceil` and a few float divisions that are always integral).
- Porting risk is **low**, with one big caveat: the Perl silently returns `0` for missing table/hash lookups. Bad cadences, missing discounts and out-of-range item counts produce **silently free nodes / free plans** rather than errors (demonstrated in §7.4). A Python port must add validation, and should compute the cost function analytically instead of materialising a sparse dictionary of times.
- Cross-check: Monster Legends' own "Progressive Island" uses **the same node/item/pool/gem-discount model** with near-identical numbers (gold pool 6 / 1h20m, feed 4 / 2h, breed 1 / 8h, hatch 1 / 8h, "claim earlier with gems, cheaper the more you collect"). The natural-completion formula in the Perl, `(num_items − start_of_node_collected) × drop_time`, **reproduces ML's published "tiempo de obtención" exactly** (Tartarus: (30−6)×1h20m = 32h = "1 día 8 horas"; Slayentaur: (27−9)×53m20s = 16h). ML's *numbers* differ from War Dragons' (different item price tables, different pool sizes between event eras), so they must be data-driven. See §8.

---

## 1. Mechanics model

### 1.1 What the input describes

A **Progressive Island** is a linear ladder of reward **nodes** (monsters / cell bundles / key bundles / boost scroll). To claim node *i* you must own the listed quantity of each of six event items; you can only claim nodes **in order**. You earn items by playing (collect gold, feed, breed, hatch, fight), and each item type accumulates up to a **pool cap** and then refills on a fixed timer. You may always **buy the missing items with gems immediately**; the gem price falls as you collect more, and is 0 when you have naturally collected everything the node needs.

The optimiser answers: *given how often I log in and how long the event lasts, on which nodes should I spend collection time, and when should I pay gems, so that reaching my target node costs the fewest gems?*

### 1.2 Node model (what one input row means)

A node is fully described by the 14 numbers in one input row (format in §3): six item counts, the node's gem total at zero items, six "price pattern" codes (one per item type), and a first-collection flag. The node has:
- a **natural completion time** `max_time_on_node` = time until the bottleneck item (assumed gold) is fully collected (§5.3);
- a **cost curve** `cost(t)` for `t` = minutes spent collecting on this node (or, equivalently, the gem price now given the items you'd have after `t` minutes);
- a **discount** `d` (percent) applied to the raw sum of uncollected item prices.

The event's gem saving from waiting on a node is `cost(t) − cost(t + increment)`. This is the quantity the greedy maximises.

### 1.3 The six item types and their drop timers

Item types, in input-row order: **gold, food, fight, breed, hatch, PvP** (`ML_progressiveGuider.pl:413-427`). Each has a hard-coded drop interval and a hard-coded number of items available at the start of a node ("time-zero collection"):

| type | drop timer | time-zero count | source |
|---|---|---|---|
| gold | 80 min | 6 | `:44`, `:54` |
| food | 120 min | 4 | `:45`, `:55` |
| food, "Diamond" relic only | 160 min | 4 | `:46`, `:676-680` |
| PvP | 96 min | 5 | `:47`, `:56` |
| fight | 120 min | 1 | `:48`, `:57` |
| breed | 480 min | 1 | `:49`, `:58` |
| hatch | 480 min | 1 | `:59` |

Notes:
- **"Diamond" is detected by substring on the *node name*** (`:676`): if the reward name contains `Diamond`, food drips every 160 min instead of 120. Names are read *after* the rows (`:508-521`) but before curves are built, so the flag is in effect when needed.
- **PvP is deliberately excluded from the drop-event timeline** (`nextDropPvPTime` is created at `:545` but commented out of the `min()` at `:553-558` and out of the decrement/refill at `:563`/`:570`). It *is* still counted in the cost function (`:684`). This is a documented limitation (`:19`, `Progressive-Islands-Guide-Notes.txt:158`): the PvP item counter is only sampled at times produced by the other five timers, so PvP items can be under-counted at an arbitrary `t`.
- Fight/breed/hatch/PvP contribute 0 collected items when the node needs 0 of them (`:682-689`) — this avoids `1 + t/T` > 0 for a zero requirement.
- Collected counts are **capped** at the node requirement (`:675`, `:681-689`), so items never exceed the node's need.

### 1.4 Gem cost and the per-node "discount"

For a node, the input declares (column 7) the gem total **before any items are collected**. The program does **not** trust an explicit discount; it **deduces** one:

```
raw_sum   = Σ (price-table[type][count] for all six item types)      # :437-442
discount  = largest p in 99..0 such that ceil(raw_sum * p/100) == node_total_cost   # :446-456
```

If no `p` matches, it prints `discount not found` and **leaves `discount_percent = 0`** (`:457-460` stores it at `:481`), which makes **every** cost for that node `0` (`:722`). This is the worst failure mode in the program (§7.4).

The cost at time `t` is then:

```
cost(t) = ceil( discount/100 * Σ (price_table[type][required − collected(t)] ) )     # :693-722
```

i.e. the *remaining* items are always priced as the **cheapest prefix** of that type's price table, and the per-node discount is a constant. (Verified numerically in §3.4.)

### 1.5 Time budget and login cadence

- Input line 1 gives **hours between logins** `H`. The search granularity is `M = 80` if `H == 1`, else `H*60` minutes (`:399-405`).
- The event duration is `days*1440 + hours*60` minutes, capped by the sum of all `max_time_on_node` up to the current target node (`:822-828`): `budget = min(event_minutes, Σ max_time_of_nodes_1..T)`.
- The greedy allocates `M`-minute slices; it can allocate at most `max_time_on_node` to a node (`:844`). The plan therefore always uses ≈ `floor(budget / M) * M` minutes, i.e. up to `M−1` minutes of the budget are lost to granularity.
- **The `min_hours_before_first_gem` input value is parsed but unused** (`:503` assigns it to `$force_initial_collect`; grep shows no other use; `README.md:71` confirms). The per-node 14th column (`first_collect`) is parsed (`:427`) and stored (`:480`) and **never read** — so the claim that you can resume part-way into an island is false for this Perl build.
- `H=1` is special: `M=80` because gold drips every 1h20m (`:16-18` in the header comment, `README.md:17`).

### 1.6 Boost scroll

If any node *name* contains the substring `scroll` (`:512-515`), the program treats that node as the **boost scroll reward**: collecting it activates a 24h collection-speed boost (`SCROLL_ACTIVE_TIME = 1440`, `:51`). The implementation is approximate and effectively broken in the shipped inputs (§5.8): the loop bound at `:839` is `max_total_time + $scrollTimeRemaining` where `$scrollTimeRemaining` is **mutated inside the loop body** (`:859`), so the budget can shrink instead of grow (observed: a 4h-cadence Vault variant lost 4h of budget and cost 27 more gems; an 8h Hookuai run was a no-op). "ignorescroll" also enables scroll logic (`:512` matches the substring; `:810` only suppresses the print block) — a bug.

### 1.7 What is *not* modelled

- No interaction between nodes (each node's cost depends only on its own items) — correct for a sequential ladder.
- No gem cost for buying items *before* you are on that node — the greedy can allocate time to any node `1..T` while "on" any earlier node, which is fine because time is wall-clock and nodes are claimed in order.
- No login-time realism beyond a uniform `M`-minute cadence; no missed collections, no partial logins.
- PvP drop scheduling (§1.3) and all scroll behaviour (§1.6) are approximate.

---

## 2. Input format (exact)

The parser is a sequence of regex reads; it is whitespace-fragile (`:413`, `:501`) and has **no validation**: a malformed row leaves the capture variables `undef`, which Perl treats as `0` (the script has `use strict` but **no `use warnings`**, `:39-41`).

### 2.1 File layout

```
line 1                : <hours between logins>                 # 1 → M=80, else M=H*60 (:399-405)
line 2                : <number of nodes N>
line 3 .. 2+N         : one 14-number row per node, node 1 .. N
line 3+N              : <min hours before first gem> <event days> <event hours>   (:500-505)
line 4+N .. 3+2N      : one reward NAME per node, node 1 .. N                      (:508-521)
```

Names: a leading `ignore` (matched with `/^ignore/` at `:810`) suppresses that node's own strategy block, but the node still appears as an `On <name>` line inside *later* targets' blocks (`:913-955` has no ignore filter; `ignore` is stripped from the printed name by `s/ignore//` at `:916`, anywhere in the string). A name containing `scroll` marks the boost-scroll reward; a name containing `Diamond` switches the food timer.

### 2.2 The 14-number node row, annotated

Example (`Inputs/progressiveInput.Wyrmlad.txt:3`):

```
29 16 3 0 4 0 242 1 1 3 34 34 1 0
```

| # | field | value here | meaning | code |
|---|---|---|---|---|
| 1 | `num_gold` | 29 | gold items needed | `:414`, cost table `:437` |
| 2 | `num_food` | 16 | food (feed) items needed | `:415`, `:438` |
| 3 | `num_fight` | 3 | fight/map-battle items needed | `:416`, `:440` |
| 4 | `num_breed` | 0 | breed items needed | `:417`, `:441` |
| 5 | `num_hatch` | 4 | hatch items needed | `:418`, `:442` |
| 6 | `num_PvP` | 0 | PvP items needed | `:419`, `:439` |
| 7 | `node_total_cost` | 242 | gem price of the node when **0** items are collected | `:420`, `:452` |
| 8 | `gold_type` | 1 | which gold price pattern to use | `:421`, `:437`, `:704` |
| 9 | `food_type` | 1 | food price pattern | `:422`, `:438`, `:705` |
| 10 | `fight_type` | 3 | fight price pattern | `:423`, `:440`, `:706` |
| 11 | `breed_type` | 34 | breed price pattern | `:424`, `:441`, `:708` |
| 12 | `hatch_type` | 34 | hatch price pattern | `:425`, `:442`, `:709` |
| 13 | `PvP_type` | 1 | stored but **ignored**: the code hardcodes `costPvP[1]` | `:426`, `:439`, `:707` |
| 14 | `first_collect` | 0 | 0 = first collection available, 1 = not; **never read** | `:427`, `:480` |

Then, for node 1 of Wyrmlad:

```
raw_sum = costGold[1][29] + costFood[1][16] + costPvP[1][0] + costFight[3][3]
        + costBreedHatch[34][0] + costBreedHatch[34][4]
        = 631 + 136 + 0 + 21 + 0 + 18 = 806
discount: largest p with ceil(806*p/100) == 242  →  p = 30   (ceil(241.8) = 242)
```

That reproduces the program's own first debug line exactly (§7.3), and §3.4 checks the resulting `cost(0) = 150` and `cost(120) = 134` against the real output. This is the strongest evidence that the model below is the actual algorithm.

### 2.3 Second example: a minimal one-node input

`Inputs/progressiveInput.Volthar-Mini.txt`:

```
1
1
34 19 3 5 5 0 841 31 3 10 43 43 1 0
4 0 24
Volthar
```

`H=1 → M=80`; budget = 0 days + 24 h = 1440 min, capped by `max_time_on_node = (34−6)*80 = 2240`, so budget = 1440. Raw sum 1051 → discount 80% → 841 (`ceil(840.8)`). Output: `On Volthar: use 76 gems at 1 days 0 hours 0 minutes` (§7.3).

---

## 3. Cost/drop constant tables

All tables are **cumulative totals**: `table[type][n]` is the total gem cost of the *cheapest `n`* items of that type; the per-item price is the difference. The README lists the **per-item** sequences (`README.md:16-66`) — they match the code's differences except for food type 12 (§3.5).

### 3.1 Hard-coded constants

| constant | value | code |
|---|---|---|
| `DISCOUNT_DIVISOR` | 100 | `:43` |
| `DROP_GOLD_TIME` | 80 min | `:44` |
| `DROP_FOOD_TIME` | 120 min | `:45` |
| `DROP_FOOD_TIME_DIAMOND` | 160 min | `:46` |
| `DROP_PVP_TIME` | 96 min | `:47` |
| `DROP_FIGHT_TIME` | 120 min | `:48` |
| `DROP_BREEDHATCH_TIME` | 480 min | `:49` |
| `COLLECTION_INCREMENT` | 480 min (declared, **unused**) | `:50` |
| `SCROLL_ACTIVE_TIME` | 1440 min | `:51` |
| `TIMEZERO_GOLD_COLLECT` | 6 | `:54` |
| `TIMEZERO_FOOD_COLLECT` | 4 | `:55` |
| `TIMEZERO_PVP_COLLECT` | 5 | `:56` |
| `TIMEZERO_FIGHT_COLLECT` | 1 | `:57` |
| `TIMEZERO_BREED_COLLECT` | 1 | `:58` |
| `TIMEZERO_HATCH_COLLECT` | 1 | `:59` |

### 3.2 Gold price tables (`:287-344`)

| type | generator | per-item price sequence |
|---|---|---|
| 1 | `cum[2i-1] += 3(i-1)+1; cum[2i] += 3(i-1)+2`, i=1..80 | 1,2,4,5,7,8,10,11,13,14,… |
| 2 | `cum[2i-1] += 3(i-1)+2; cum[2i] += 3(i-1)+3` | 2,3,5,6,8,9,11,12,14,15,… |
| 3 | `cum[2i-1] += 3(i-1)+3; cum[2i] += 3(i-1)+4` | 3,4,6,7,9,10,12,13,15,16,… |
| 5 | `cum[i] += 3(i-1)+5`, i=1..80 | 5,8,11,14,17,20,23,… |
| 11 | `cum[i] += i` | 1,2,3,4,5,6,… |
| 21 | `cum[i] += 2i` | 2,4,6,8,10,12,… |
| 31 | `cum[i] += i+2` | 3,4,5,6,7,8,… |

Max index: patterns 1/2/3 → 160; patterns 5/11/21/31 → 80.

### 3.3 Food price tables (`:207-269`)

| type | generator | per-item price sequence |
|---|---|---|
| 1 | `cum[i] += i`, i=1..49 | 1,2,3,4,5,6,… |
| 2 | `cum[i] += i+1` | 2,3,4,5,6,7,… |
| 3 | `cum[i] += i+2` | 3,4,5,6,7,8,… |
| 5 | `cum[i] += 5+3(i-1)` | 5,8,11,14,17,… |
| 11 | `cum[2i-1] += 3(i-1)+1; cum[2i] += 3(i-1)+2`, i=1..50 | 1,2,4,5,7,8,… |
| 12 | `for i=1,3,5,…49: cum[i] += i; cum[i+1] += i` | **code: 1,1,3,3,5,5,7,…** (README: 1,1,2,2,3,3,4,4,…) |
| 14 | `cum[i] += 3i-2` | 1,4,7,10,13,16,… |
| 21 | `cum[i] += 2i` | 2,4,6,8,10,… |

Max index: 49 for all except type 11 → 100.

### 3.4 Fight price tables (`:86-92`) — cumulative, not generated

```
costFight[3]  = [_, 3, 10, 21]        # per item 3,7,11
costFight[5]  = [_, 5, 16, 33]        # 5,11,17
costFight[8]  = [_, 3,  8, 15]        # 3,5,7
costFight[10] = [_,10, 30, 60]        # 10,20,30
costFight[12] = [_, 3,  7, 12]        # 3,4,5
costFight[13] = [_, 3, 12, 27]        # 3,9,15
```

Only indices 0..3 exist; a node needing >3 fight items reads `undef` → `0` (§7.4).

### 3.5 Breed / Hatch price tables (`:109-193`) — shared table for both

| type | generator | per-item |
|---|---|---|
| 3 | `cum[2i-1] += 3(i-1)+3; cum[2i] += 3(i-1)+4`, i=1..20 | 3,4,6,7,9,10,12,… |
| 4 | `cum[2i-1] += 3(i-1)+4; cum[2i] += 3(i-1)+5` | 4,5,7,8,10,11,13,… |
| 10 | `cum[1]=10; cum[i] = cum[i-1]*2 − cum[i-2] + 3`, i=2..49 | 10,13,16,19,22,… |
| 31 | `cum[i] = cum[i-1] + 2i + 1`, i=1..49 | 3,5,7,9,11,13,… |
| 32 | `cum[i] += 5(i-1)+3`, i=1..19 | 3,8,13,18,23,… |
| 33 | `cum[2i-1] += 5(i-1)+3; cum[2i] += 5(i-1)+5` | 3,5,8,10,13,15,… |
| 34 | `cum[i] += i+2`, i=1..49 | 3,4,5,6,7,8,… |
| 41 | `cum[2i-1] += 5(i-1)+4; cum[2i] += 5(i-1)+6` | 4,6,9,11,14,16,… |
| 42 | `cum[i] += 2(i-1)+4`, i=1..49 | 4,6,8,10,12,… |
| 43 | `cum[i] += 3(i-1)+4` | 4,7,10,13,16,… |
| 51 | `cum[i] += 2(i-1)+5` | 5,7,9,11,13,… |

Max index: 40 for 3/4/33/41; 49 for 10/31/34/42/43/51; 19 for 32.

Note the pattern-31 generator relies on `cum[0]` being `undef`: without `use warnings` Perl evaluates it as `0`, so `cum[1] = 3`. A Python port must initialise `cum[0] = 0` explicitly.

### 3.6 PvP price table (`:68-74`)

`costPvP[1][i] = i(i+1)/2` for i=1..49 (cumulative triangular: 1,3,6,10,15,21,…; per-item 1,2,3,4,5,…). Only one PvP type exists; column 13 is ignored (`:439`).

### 3.7 Numeric verification of the whole cost model

Using the §2.2 row (discount 30%, gold type 1, food type 1, fight type 3, hatch type 34, 0 breed/PvP):

| t (min) | items collected | remaining | raw | ×0.30 | ceil | real output |
|---|---|---|---|---|---|---|
| 0 | g6 f4 fgt1 h1 | g23 f12 fgt2 h3 | 397+78+10+12 = 497 | 149.1 | **150** | `cost: 150 gems` ✅ |
| 120 | g7 f5 fgt2 h1 | g22 f11 fgt1 h3 | 363+66+3+12 = 444 | 133.2 | **134** | `cost: 134 gems` ✅ |

(Matches `Node:  1, After  0h00m, cost: 150 gems - 6g/4f/1h` and `… After  2h00m, cost: 134 gems - 7g/5f/1h`.)

### 3.8 README ↔ code discrepancies

1. **Food type 12** is documented as `1,1,2,2,3,3,4,4,…` (`README.md:36`) but computed as `1,1,3,3,5,5,7,7,…` (`:248-255`). The code is authoritative for a faithful port; the table is stale (and unused by any shipped input — all shipped inputs use food type 1 or 14).
2. README (`README.md:3`) says the program writes `progressiveGuider.txt` + `log.txt`; the current build **only prints to stdout** (no write-mode `open` anywhere; grep of `open` yields only `:394`). `Progressive-Islands-Guide-Notes.txt:52-54` already flags this.
3. README (`README.md:71`) confirms `min_hours_before_first_gem` is unused; the per-node "can't collect first collection" flag is also unused (§2.2).
4. `README.md`/notes say only `H ∈ {1,4,8}` are tested (2 "should work"). Measured behaviour: `H ∈ {1,2,4,6,8}` works, `H ∈ {3,5,7}` produces **all-zero plans** (silent failure, §7.4).

---

## 4. Algorithm pseudocode (faithful)

```
MAIN
  input = parseInput(ARGV[0])                       # §4.1
  curves = buildCostCurves(each node)               # §4.2
  if any node name contains "scroll":
      calculateCostToGetScroll()                    # §4.6, prints 0/…/1440 lines
  findOptimal()                                     # §4.3-4.5
```

### 4.1 `parseInput` (`:391-524`)

```
read hours_between_logins H
M = 80 if H == 1 else H*60

for node in 1..N:
    (g, f, fight, breed, hatch, pvp, total,
     gtype, ftype, fighttype, breedtype, hatchtype, pvptype, firstcollect) = read 14 ints
    raw = priceGold[gtype][g] + priceFood[ftype][f]
        + pricePvP[1][pvp] + priceFight[fighttype][fight]
        + priceBreedHatch[breedtype][breed] + priceBreedHatch[hatchtype][hatch]
    discount = 0
    for p = 99 down to 0:
        if ceil(raw * p/100) == total: discount = p; break
    if not found: print "discount not found"        # discount stays 0 → node is FREE
    store node{counts, total, types, discount}

read min_hours_before_gems, event_days, event_hours      # first value unused
for node in 1..N: read node_name
    if name contains "scroll": scroll_exists = 1; scroll_node = node
```

### 4.2 `buildCostCurves` (`calculateSpeedUpCosts_new`, `:537-612`)

For each node independently:

```
max_time = (num_gold - 6) * 80                      # :488
if max_time < 0: max_time = 0
elif max_time % M: max_time = ceil(max_time / M) * M  # round UP to a login increment

next_gold = 80; next_food = 120; next_food_diamond = 160
next_fight = 120; next_breedhatch = 480              # PvP timer deliberately absent
t = 0
curve[node][0] = nodeCost(node, 0)
while t <= max_time:
    dt = min(next_gold, next_food, next_food_diamond, next_fight, next_breedhatch)
    next_* -= dt; if next_* <= 0: next_* += period_*
    t += dt
    curve[node][t] = nodeCost(node, t)
# print curve sorted by t, with expected items (§7.2)
```

Two structural facts to preserve or simplify consciously:
- **No entries are dropped** when the cost doesn't change (`next if $next_cost == $prev_cost` is commented out at `:577`).
- The `while t <= max_time` test runs **once more** after `t == max_time`, so every curve contains **exactly one event past** `max_time` (`:552`, `:574`). It is never read by the optimiser and only adds one printed line (e.g. Wyrmlad node 13 prints up to `64h00m` although its `max_time` is `62h40m`).

### 4.3 `nodeCost(node, t)` (`nodeCostAfterMinutes`, `:661-725`)

```
collected_gold  = min(num_gold,  6 + floor(t/80))
collected_food  = min(num_food,  4 + floor(t / (160 if "Diamond" in node_name else 120)))
collected_fight = num_fight ? min(num_fight, 1 + floor(t/120)) : 0
collected_pvp   = num_pvp   ? min(num_pvp,   5 + floor(t/96))  : 0
collected_breed = num_breed ? min(num_breed, 1 + floor(t/480)) : 0
collected_hatch = num_hatch ? min(num_hatch, 1 + floor(t/480)) : 0

remaining_*  = num_* - collected_*
raw = Σ priceTable[type][remaining]
return ceil(raw * discount / 100)
```

This is a **pure function of `t`** — no state. That is the single most important observation for the port: the sparse `curve` dictionary at `:579` is only ever read at `t = k*M` (`:848-849`, `:819`, `:739`), so a Python port can call `node_cost(node, t)` directly and delete the whole curve-building pass (§5.6).

### 4.4 `findOptimal` — target loop (`:807-968`)

```
for target T in 1..N:
    if node_name[T] starts with "ignore": continue
    print node_name[T]                                  # the "N Keys" header

    # state
    final_cost[i]  = nodeCost(i, 0)   for i in 1..T     # price if you gem immediately
    effective[i]   = 0                for i in 1..T     # time counted against max_time
    actual[i]      = 0                for i in 1..T     # time reported to the user
    budget = min(event_days*1440 + event_hours*60,
                 Σ max_time[i] for i in 1..T)           # :822-828

    scroll_remaining = 1440 if scroll_exists else 0
    for t = M; t <= budget + scroll_remaining; t += M:   # :839  (bound re-evaluated!)
        best = 0; best_diff = 0
        for i = T down to 1:                             # :842  descending
            if max_time[i] <= effective[i]: continue     # node fully collected
            elif t > budget and i <= scroll_node: continue
            else:
                diff = nodeCost(i, effective[i]) - nodeCost(i, effective[i] + M)
                if diff > best_diff:                     # strict >, ties keep higher i
                    best = i; best_diff = diff
        if best <= scroll_node: scroll_remaining -= M     # :858 (0 <= scroll_node is true!)
        if t <= budget:                                  # :866
            final_cost[best] -= best_diff
            actual[best] += M; effective[best] += M
        elif scroll_remaining > 0:                       # :872 same body
            final_cost[best] -= best_diff
            actual[best] += M; effective[best] += M
        if t == budget and scroll_exists: scroll_used = scroll_remaining   # :883-885

    if scroll_exists and scroll_used > 0:                 # :890-901 best-effort boost
        for i = scroll_node+1 .. T while scroll_used > 0:
            if scroll_used*2 >= actual[i]: actual[i] /= 2; scroll_used -= actual[i]
            else:                          actual[i] -= scroll_used; scroll_used = 0

    print per-node plan i = 1..T                          # §4.5
    print "Total gem cost: Σ final_cost[1..T]"
    print "Total time: Σ actual[1..T]"
```

**Objective and search order, stated plainly:** for a *fixed* target and a *fixed* time budget, greedily assign each `M`-minute slice to the node whose next slice yields the **largest absolute gem reduction**. It is a marginal-gain greedy, not a global optimum (marginal gains are not concave in general, so a different allocation could be cheaper). Ties are resolved in favour of the **highest node index** (loop runs `T`→`1` and only updates on strict `>`). The "no positive gain anywhere" case leaves `best = 0`: `final_cost[0]` and `actual[0]` are then touched (`:868-869`) — i.e. the slice is discarded, not allocated, and **not counted in the reported total time**. That is the root of the documented "program just stops improving" limitation (`:22-24`, `Progressive-Islands-Guide-Notes.txt:159-161`).

### 4.5 Output construction (`:903-965`)

```
total_minutes = 0; total_gems = 0
for i in 1..T:
    name = node_name[i] with every "ignore" removed, padded to 17 chars     # :916-917
    total_minutes += actual[i]
    d = floor(actual[i] / 1440); h = floor((actual[i] - d*1440)/60); m = remainder
    items = expected_items(i, actual[i])       # /80, /120, /480 + time-zero, capped
    print "On <name>: use <final_cost[i]> gems at <d> days <h> hours[ <m> minutes] - <items>"
    total_gems += final_cost[i]
print "Total gem cost: <total_gems> gems."
print "Total time: <D> days and <H> hours[ <M> minutes]"
```

`expected_items` in the summary blocks (`:933-945`) uses hard-coded `/80`, `/2` (i.e. `/120`), `/8` (i.e. `/480`) and **ignores the Diamond 160-minute food timer** — a display bug (`:940` vs `:677`). The same display helper for the cost-curve lines (`:588-600`) has the same mismatch. For `H == 1` only, residual minutes are added to the gold counter before dividing by 80 (`:588`, `:937`).

### 4.6 `calculateCostToGetScroll` (`:734-794`)

A separate, simpler greedy used **only to print** the `To get scroll with in <t> costs <gems>` lines (`:791`). It runs `t = 0, M, 2M, …, 1440`, allocating each slice to the node (among `1..scroll_node`) with the largest saving, starting from `nodeCost(i,0)` for every node in `1..scroll_node`. Its results are never used by `findOptimal` (the commented-out block at `:878` proves the wiring was abandoned). A port can drop it, or reproduce it only if the output format must match.

---

## 5. Complexity & portability verdict

### 5.1 Measured

Executed with `/usr/bin/perl` 5.40.1 (aarch64). All 14 shipped inputs run in **197-340 ms wall-clock including interpreter start-up**; the optimiser itself is a few ms.

| input | H (h) | nodes | event budget | reported total time | output lines |
|---|---|---|---|---|---|
| Vault | 4 | 9 | 1d23h → 2820 min | 1d20h (2640, granularity loss) | 268 |
| Wyrmlad | 1 | 13 | 3d16h → 5280 min | 3d16h | 755 |
| Illion | 2 | 13 | 3d22h → 5640 min | 3d22h | 805 |
| Hookuai | 8 | 16 | 3d16h → 5280 min | 3d16h | 969 |
| Volthar-Mini | 1 | 1 | 0d24h → 1440 min | 1d0h | 45 |
| Vault_x2 | 2 | 18 | 1d23h → 2820 min | 1d22h | 605 |

### 5.2 Asymptotics

- Cost-curve points per node ≈ `max_time × (1/80 + 1/120 + 1/160 + 1/480)` ≈ `0.0271 × max_time`; for a 60-gold node (`max_time` 4320 min) that is ≈ 117 points, so ≤ ~150 per node.
- Greedy: `O(budget/M)` slices per target × `O(T)` node scan × `O(N)` targets = `O(N² · budget/M)`. For 20 nodes, 4 days, `M=80`: 20 × 72 × 20 ≈ **29k diff evaluations**.
- Everything is trivial: Python will be well under 10 ms; the output string dominates. **No need for numpy, no caching, no async.**

### 5.3 Integer arithmetic

Yes, in essence. `ceil()` on `raw*p/100` and the `/2` scroll halving are the only floats; both are exactly representable at these magnitudes for practical inputs, but a port should use integer `ceil_div(a, 100) = (a + 99)//100` to be exact and to avoid Python `math.ceil` float edges. The reported plan times are always multiples of `M` except after scroll halving (which can produce fractional minutes; Perl truncates with `%d` at print time, `:947-951`).

### 5.4 Output can be reduced to JSON — recommended schema

Yes, completely. The whole report is derivable from pure functions, so the port should expose a dict and let Discord/dashboard render it:

```jsonc
{
  "config": { "hoursBetweenLogins": 1, "incrementMinutes": 80,
              "eventMinutes": 5280, "budgetMinutes": 5280,
              "scroll": false, "nodes": 13 },
  "nodes": [
    { "index": 1, "name": "20 cells", "ignored": false,
      "counts": {"gold":29,"food":16,"fight":3,"breed":0,"hatch":4,"pvp":0},
      "types":  {"gold":1,"food":1,"fight":3,"breed":34,"hatch":34,"pvp":1},
      "declaredTotal": 242, "rawSum": 806, "discountPercent": 30,
      "maxTimeMinutes": 1840,
      "costCurve": [ {"minutes":0,"gems":150,
                      "items":{"gold":6,"food":4,"fight":0,"breed":0,"hatch":1,"pvp":0}}, … ] },
    …
  ],
  "targets": [
    { "target": 13, "name": "250 cells(r5)",
      "plan": [ {"node":1,"name":"20 cells","gems":150,"minutes":0,"items":{…}}, … ],
      "totalGems": 5738, "totalMinutes": 5280 }
  ],
  "warnings": [ {"node":5,"kind":"discount_not_found"} ]
}
```

Discord embeds: one embed per target (≤ 25 fields, 1024 chars/field); a 13-node plan with 17-char names fits in one field per ~10 lines, or use a second "implied cumulative clock" column (`Σ minutes` before each node) because the printed `at X days Y hours` is **per node**, not cumulative (§7.2).

### 5.5 What a Python port **must keep** (faithful)

1. Discount deduction as a **search** over integer percentages (`ceil(raw*p/100) == declaredTotal`), choosing the largest `p`.
2. `max_time_on_node = (num_gold − 6) × 80`, clamped to ≥ 0, then rounded **up** to a multiple of `M` (`:488-496`).
3. Per-item cumulative price tables exactly as in §3 (as data, not code) — including the cumulative-index semantics.
4. The cost formula on **remaining** items with the node's constant discount (`:693-722`).
5. Greedy allocation: slices of `M`, node scan **descending**, strict `>` tie-break, budget = `min(event, Σ max_time[1..T])`, cap per node at `max_time`.
6. Report semantics: per-node time and per-node gems are **independent**; total time = sum of per-node times; total gems = sum.
7. Ignored nodes still appear inside later targets' plans (§2.1).

### 5.6 What the port **may simplify**

- **Delete the sparse curve dictionary.** `nodeCost` is pure; call it on demand. This also removes the cadence-fragility bug (§7.4) and the "one event past max_time" artefact.
- Drop the deprecated `calculateSpeedUpCosts` (`:614-651`), the scroll-cost function (`:734-794`) unless output parity is required, and `COLLECTION_INCREMENT` (unused).
- Replace name-substring semantics with explicit flags: `is_scroll`, `is_diamond`, `ignored`.
- Initialise `cum[0] = 0` for every table (Perl relies on `undef == 0`).
- Use integer `ceil_div`.

### 5.7 What the port **must add** (the Perl has none of this)

1. **Reject "discount not found"** — never silently make a node free. Try finer granularity (the TODO at `:444-445`) or surface the row as invalid.
2. **Validate cadence** `H ∈ {1,2,4,8}` (or compute analytically and allow any `M`).
3. Validate every table lookup is defined (item counts within table bounds, fight ≤ 3, pattern code exists).
4. Validate `num_* ≥ time-zero` where the model assumes so, and reject negative/zero `declaredTotal`.
5. Validate the 14-number row and the 3-number line parse (the Perl silently zeroes on a bad regex).
6. Surface the "no positive-gain slice" condition instead of dropping slices to node 0.

### 5.8 Perl quirks that must not be copied blindly

| quirk | where | effect / port note |
|---|---|---|
| All state in file-scoped `my` globals; subs mutate them | `:355-369` | Port must pass state explicitly or use a dataclass. |
| Sparse hash `%{$node_vs_time_cost_new[$node]}` keyed by minute; **missing key reads `undef` → 0** | `:579`, `:848-849` | Catastrophic silent behaviour for `H ∈ {3,5,7}` (see §7.4). Analytical cost removes it. |
| `for (…; $t <= $max_total_time + $scrollTimeRemaining; …)` — bound re-evaluated while body mutates `$scrollTimeRemaining` | `:839`, `:859` | Budget can shrink below `max_total_time`; scroll runs are not reproducible by inspection. Do not port 1:1; redesign scroll as (a) optional, (b) an explicit extra budget after the scroll node. |
| `ignorescroll` still sets `scroll_exists` | `:512` + `:810` | Scroll logic runs even though the node is hidden. |
| `$max_discount_node` can stay `0`; `final_cost[0]`/`actual[0]` are then written; `0 <= $scrollNode` is true when `$scrollNode` is undef | `:840-860`, `:868-869` | Drops time silently and corrupts scroll accounting; total time under-reports. |
| Loop overshoot past `max_time` | `:552-579` | Extra curve point; harmless to plans, extra printed line. |
| Float `/= 2` on minutes then `%d` print | `:894`, `:947` | Fractional minutes truncated in output; totals can differ by a minute. |
| `s/ignore//` strips **every** occurrence, and `ignore` is only special at the start of the name | `:916`, `:810` | Renaming/reward text containing "ignore" is mangled. |
| No `use warnings`; `undef` arithmetic silently 0 | `:39-41` | Root cause of most silent failures. |
| `printf "Node: %2d…"` / `%-17s` padding | `:602-609`, `:917` | Cosmetic parity only. |
| README food type 12 wrong | §3.8 | Trust the code, not the docs. |

### 5.9 Recommended test strategy for the port

The shipped inputs + captured Perl output are perfect golden files. Port faithfully, then diff a JSON projection of both (not the padded text) for all 14 inputs, for targets = all non-ignored nodes. Required cases: `H=1,2,4,8`; a scroll input (Hookuai); a Diamond node (Tayni_EQ node 7); a 1-node input (Volthar-Mini); the synthetic bad-discount row; and cadences 3/5/7 to prove the port **errors** instead of returning zeros.

---

## 6. Real sample output (quoted, with the command used)

### 6.1 Wyrmlad (H=1 → 80-minute granularity, 13 nodes, 3d16h event)

```
cd /sdcard/Download/Progressive-Islands-Guider-readable
perl ML_progressiveGuider.pl Inputs/progressiveInput.Wyrmlad.txt > /tmp/wyrmlad.txt
# exit 0; 755 lines; no stderr
```

Part 1 — the discount-deduction debug lines (one per node):

```
discount found, discount_percent: 30 / 100, sum_raw_cost = total = 806, total: 242
discount found, discount_percent: 28 / 100, sum_raw_cost = total = 1821, total: 510
discount found, discount_percent: 17 / 100, sum_raw_cost = total = 3502, total: 596
discount found, discount_percent: 35 / 100, sum_raw_cost = total = 1668, total: 584
discount found, discount_percent: 45 / 100, sum_raw_cost = total = 1312, total: 591
discount found, discount_percent: 40 / 100, sum_raw_cost = total = 1665, total: 666
discount found, discount_percent: 50 / 100, sum_raw_cost = total = 1519, total: 760
discount found, discount_percent: 40 / 100, sum_raw_cost = total = 2859, total: 1144
discount found, discount_percent: 38 / 100, sum_raw_cost = total = 2965, total: 1127
discount found, discount_percent: 40 / 100, sum_raw_cost = total = 2834, total: 1134
discount found, discount_percent: 35 / 100, sum_raw_cost = total = 3274, total: 1146
discount found, discount_percent: 45 / 100, sum_raw_cost = total = 2528, total: 1138
discount found, discount_percent: 35 / 100, sum_raw_cost = total = 3458, total: 1211
```

(The `sum_raw_cost = total` wording is misleading: it prints the pre-discount sum and then the declared total. Ports should label them `rawSum` / `declaredTotal`.)

Part 2 — cost-vs-time curves (`Node: N, After XhYYm, cost: G gems - <items collected>`). The times are the union of the five drop timers, not multiples of `M`:

```
Node:  1, After  0h00m, cost: 150 gems - 6g/4f/1h
Node:  1, After  1h20m, cost: 139 gems - 7g/4f/1h
Node:  1, After  2h00m, cost: 134 gems - 7g/5f/1h
Node:  1, After  2h40m, cost: 124 gems - 8g/5f/1h
Node:  1, After  4h00m, cost: 111 gems - 9g/6f/1h
…
Node:  1, After 30h40m, cost:   0 gems - 29g/16f/4h
Node:  1, After 32h00m, cost:   0 gems - 29g/16f/4h
```

`6g/4f/1h` = 6 gold / 4 food / 1 hatch; `b` (breed) appears only when non-zero (`:607`), `h` here is **hatch**. 717 of the 755 lines are these curves.

Part 3 — strategy blocks, one per non-ignored target node; the header is the node name (Wyrmlad's names are cell rewards):

```
60 cells
On 20 cells         : use 111 gems at 0 days 4 hours 0 minutes - 9g/6f/1h
On 30 cells         : use 97 gems at 1 days 0 hours 0 minutes - 24g/16f/4b
On 50 cells(r0)     : use 142 gems at 1 days 8 hours 0 minutes - 30g/20f/5h
On 60 cells         : use 67 gems at 1 days 4 hours 0 minutes - 27g/18f/4b
Total gem cost: 417 gems.
Total time: 3 days and 16 hours 0 minutes
```

Read as: **to reach node 4 ("60 cells")**, spend 4h collecting on node 1 then buy the rest for 111 gems, 24h on node 2 → 97 gems, 32h on node 3 → 142 gems, 28h on node 4 → 67 gems. `4h+24h+32h+28h = 88h = 3d16h`, and `111+97+142+67 = 417` — the printed totals are exactly the sums of the per-node lines.

The last block (target node 13):

```
250 cells(r5)
On 20 cells         : use 150 gems at 0 days 0 hours 0 minutes - 6g/4f/1h
On 30 cells         : use 371 gems at 0 days 0 hours 0 minutes - 6g/4f/1b
On 50 cells(r0)     : use 474 gems at 0 days 0 hours 0 minutes - 6g/4f/1h
On 60 cells         : use 418 gems at 0 days 0 hours 0 minutes - 6g/4f/1b
On 60 cells(r1)     : use 410 gems at 0 days 0 hours 0 minutes - 6g/4f/1h
On 75 cells         : use 485 gems at 0 days 0 hours 0 minutes - 6g/4f/1b/1h
On 75 cells(r2)     : use 292 gems at 0 days 12 hours 0 minutes - 15g/10f/2b/2h
On 130 cells        : use 422 gems at 0 days 20 hours 0 minutes - 21g/14f/3b/3h
On 160 cells(r3)    : use 510 gems at 0 days 12 hours 0 minutes - 15g/10f/2b/2h
On 180 cells        : use 498 gems at 0 days 12 hours 0 minutes - 15g/10f/2b/2h
On 190 cells(r4)    : use 644 gems at 0 days 8 hours 0 minutes - 12g/8f/2b/2h
On 230 cells        : use 475 gems at 0 days 12 hours 0 minutes - 15g/10f/2b/2h
On 250 cells(r5)    : use 589 gems at 0 days 12 hours 0 minutes - 15g/10f/2b/2h
Total gem cost: 5738 gems.
Total time: 3 days and 16 hours 0 minutes
```

Note the non-monotonic per-node times (12h, 20h, 12h, …) — they are **per-node collection times**, not a cumulative schedule; sum them to get the clock.

### 6.2 Vault (H=4 → 240-minute granularity, 9 nodes, "N Keys" names)

```
perl ML_progressiveGuider.pl Inputs/progressiveInput.Vault.txt > /tmp/g_Vault.txt
# exit 0; 268 lines
```

The `N Keys` blocks are simply the node names from the input:

```
3 Keys
On 1 Key            : use 15 gems at 0 days 4 hours - 9g/6f/1h
On 2 Keys           : use 44 gems at 0 days 8 hours - 12g/8f/2b
On 2 Keys           : use 42 gems at 0 days 16 hours - 18g/12f/3b
On 2 Keys           : use 20 gems at 0 days 0 hours - 6g/4f/1h
On 3 Keys           : use 47 gems at 0 days 4 hours - 9g/6f/1h
On 2 Keys           : use 58 gems at 0 days 0 hours - 6g/4f/1b/1h
On 3 Keys           : use 22 gems at 0 days 8 hours - 12g/8f/2b/2h
On 2 Keys           : use 39 gems at 0 days 0 hours - 6g/4f/1b/1h
On 3 Keys           : use 40 gems at 0 days 4 hours - 9g/6f/1b/1h
Total gem cost: 327 gems.
Total time: 1 days and 20 hours
```

`1d20h = 2640 min` although the event is `1d23h = 2820 min`: the greedy only ever allocates whole `M=240` slices starting at one slice (`:839`), so `floor(2820/240)*240 = 2640`.

### 6.3 Hookuai (H=8, 16 nodes, boost-scroll node present) — scroll lines

```
perl ML_progressiveGuider.pl Inputs/progressiveInput.Hookuai.txt > /tmp/hookuai.txt
# exit 0; 969 lines
```

```
To get scroll with in 0 costs 20
To get scroll with in 480 costs 37
To get scroll with in 960 costs 67
To get scroll with in 1440 costs 103
```

These four lines come from the abandoned `calculateCostToGetScroll` and are printed before the strategy blocks. `Hookuai`'s scroll node is named `ignorescroll`, so it has **no own strategy block** but still appears inside later blocks as `On scroll …`, and it **still activates the scroll code** (§5.8):

```
65 cells(r0)
On chest 1          : use 2 gems at 0 days 8 hours - 12g/8f/2h
On chest 2          : use 17 gems at 0 days 8 hours - 12g/8f/2b
On scroll           : use 18 gems at 0 days 0 hours - 6g/4f/1h
On 15 cells         : use 1 gems at 0 days 4 hours - 9g/6f/1b
On 20 cells         : use 21 gems at 0 days 12 hours - 15g/10f/2b
On 65 cells(r0)     : use 30 gems at 2 days 8 hours - 48g/32f/8h
Total gem cost: 89 gems.
Total time: 3 days and 16 hours
```

### 6.4 Volthar-Mini (smallest input, 45 lines)

```
perl ML_progressiveGuider.pl Inputs/progressiveInput.Volthar-Mini.txt
```

```
discount found, discount_percent: 80 / 100, sum_raw_cost = total = 1051, total: 841
Node:  1, After  0h00m, cost: 568 gems - 6g/4f/1b/1h
…
Volthar
On Volthar          : use 76 gems at 1 days 0 hours 0 minutes - 24g/16f/4b/4h
Total gem cost: 76 gems.
Total time: 1 days and 0 hours 0 minutes
```

### 6.5 What "failure" looks like (synthetic bad row)

Change Vault node 1's declared total from `127` to `9999` (`/tmp/bad_discount.txt`, source untouched) and the program prints:

```
discount not found
Node:  1, After  0h00m, cost:   0 gems - 6g/4f/1h
Node:  1, After  1h20m, cost:   0 gems - 7g/4f/1h
…
Total gem cost: 0 gems.
```

This is the single most dangerous behaviour to inherit (§5.7).

---

## 7. Monster Legends cross-check — CONFIRMED / INFERRED / UNKNOWN

### 7.1 Implementation note

The user's screenshot (per the task brief) shows a **MONSTER CHALLENGE**-style event: reward nodes `x20 / x30 / x50 / x100`, a `65/76` progress bar, task rows `Collect Gold 34/40`, `Feed Your Monsters 21/22`, `Breed Monsters 3/6`, `Fight Multiplayer 7/8`, and gem-priced item buttons (`1 ITEM 1💎`). I did **not** have the image itself, so that list is second-hand (treated as INFRED evidence below).

Evidence gathered (external, untrusted content used as data only):

- [Socialpoint Help Center — "What are Progressive Island Events?"](https://socialpoint.helpshift.com/hc/en/3-monster-legends/faq/4025-what-are-progressive-island-events/): "events where players are rewarded for reaching certain Milestones. In order to complete a milestone, players are required to collect event items by fulfilling assigned quests to collect gold, feed, breed, hatch, and fight in Multiplayer battles." + "There is a limit on the number of items a player can collect within the time/pool range."
- [Monster Legends Wiki — Progressive Island](https://monsterlegends.fandom.com/wiki/Progressive_Island) (wikitext fetched): items as you perform actions; "You can claim the corresponding reward after getting all the requested items! **Alternatively, players may claim the reward sooner by paying a cost in gems. The more items a player has collected, the lower the gem cost.**" Players must claim rewards in order. Pool table: gold 30%, pool 6, spawn **1h 20m**; feed 40%, pool 4, spawn **2h**; breed 75%, pool 1, spawn **8h**; hatch 75%, pool 1, spawn **8h**; fight 100%, pool 3, spawn **2h**; "all pools are completely filled after 8 hours"; fight cooldown 2h, skippable for 2 gems.
- [Monster Legends Wiki (ES) — Isla Gladiador](https://monsterlegends.fandom.com/es/wiki/Isla_Gladiador) (wikitext fetched): per-reward required item counts for 8 rewards (reproduced in §7.3), and "…así como el descuento de gemas conforme transcurre el tiempo en el evento" ("the gem **discount** as time passes in the event").
- Per-reward detail pages with item counts, spawn timers, pool caps, natural completion time **and a "Descuento Vs Tiempo" (discount vs time) cost table** — [Tartarus](https://monsterlegends.fandom.com/es/wiki/Isla_Gladiador/Tartarus), [Slayentaur](https://monsterlegends.fandom.com/es/wiki/Isla_Gladiador/Slayentaur).

### 7.2 The single decisive check

The Perl's natural-completion formula is `max_time = (num_gold − 6) × 80 min` (`:488`) for gold bottleneck. ML's published "tiempo de obtención" obeys the identical formula with ML's own numbers:

| ML reward | ML item row | ML "tiempo de obtención" | Perl formula applied to ML numbers |
|---|---|---|---|
| Tartarus | gold 30, spawn **1h20m**, accumulation **6** | **1 día 8 horas = 32h** | (30 − 6) × 80 min = 1920 min = **32h** ✅ |
| Slayentaur | gold 27, spawn **53m20s**, accumulation **9** | **16 horas** | (27 − 9) × 53⅓ min = 960 min = **16h** ✅ |

Both ML detail pages' cost tables reach **0 gems exactly at that time** — exactly the semantics of the Perl's `Node: N, After Th, cost: 0 gems` line. The model transfers; only the constants differ.

### 7.3 ML `Isla Gladiador` real node data (ready-made test fixtures for the port)

Columns are ML's own; mapping to the Perl's 14-number row is `gold→1, food(feed)→2, fight(map battle)→3, breed→4, hatch→5, PvP→6`:

| # | Reward | Gold | Feed | Fight (map) | Breed | Hatch | PvP |
|---|---|---|---|---|---|---|---|
| 1 | Slayentaur | 27 | 0 | 3 | 3 | 3 | 0 |
| 2 | Tartarus | 30 | 0 | 3 | 3 | 0 | 0 |
| 3 | Callisto | 28 | 16 | 3 | 3 | 0 | 0 |
| 4 | Pixelion | 33 | 18 | 0 | 0 | 4 | 6 |
| 5 | Cthulhu | 31 | 17 | 3 | 3 | 0 | 5 |
| 6 | Brontes | 45 | 25 | 0 | 5 | 5 | 8 |
| 7 | Mercurius | 73 | 40 | 3 | 8 | 0 | 12 |
| 8 | Atlas | 87 | 49 | 3 | 0 | 10 | 15 |

ML "Descuento Vs Tiempo" tables (these are ML analogues of the Perl's cost curves):

```
Slayentaur:  0h 82  2h 67  4h 53  6h 41  8h 22  10h 14  12h 8  14h 4  16h 0   gems
Tartarus:    0h 136 4h 106 8h 77  12h 55 16h 36 20h 22  1d 11  1d4h 4  1d8h 0  gems
```

Note `Tartarus` and `Slayentaur` need the **same total number of items (36)**, yet Tartarus costs 136 vs 82 — so ML's **per-type price tables differ materially** (gold is much more expensive per item than hatch/breed in ML). War Dragons' tables cannot be reused numerically. See §8 UNKNOWN.

### 7.4 The uncertainty table

| # | Question | Verdict | Evidence / reasoning |
|---|---|---|---|
| 1 | Does ML Progressive Island use per-reward **nodes claimed in order**? | **CONFIRMED** | Wiki: "Players must claim the rewards in order, progressively…"; Help Center milestones. Screenshot reward nodes match. |
| 2 | Does ML require **item counts per node** (gold/feed/breed/hatch/fight/PvP)? | **CONFIRMED** | Wiki pool table + ES Isla Gladiador reward table gives exact counts per reward (all six types, incl. PvP). |
| 3 | Do items accumulate in **pools with a refill timer**, and does the node have a natural completion time? | **CONFIRMED** | Wiki "Pool" section (gold 30%/6/1h20m; feed 40%/4/2h; breed 75%/1/8h; hatch 75%/1/8h; fight 100%/3/2h; "all pools filled after 8h"); per-reward "tiempo de obtención". |
| 4 | Is the natural-completion formula the Perl's `(num_gold − timezero) × drop_time`? | **CONFIRMED** | §7.2: Tartarus 32h, Slayentaur 16h both reproduce exactly from the published item counts + pool + spawn. |
| 5 | Does the gem claim price **fall as items are collected**, reaching 0 at natural completion? | **CONFIRMED** | Wiki: "The more items a player has collected, the lower the gem cost"; "Descuento Vs Tiempo" tables hit 0 at the natural completion time. |
| 6 | Is ML's gem price the same function as the Perl's `ceil(discount% × Σ remaining item prices)` with a **constant per-node discount**? | **UNKNOWN** | Structurally plausible and the "Descuento Vs Tiempo" tables are exactly what the Perl prints, but ML's discount may be **time-varying** (the wiki names it "discount vs time"), and the price tables are unknown. A single (price vector, constant discount) does not uniquely fit the published curves — the data is underdetermined without ML's "total cost before collecting" (the Perl's 7th number). |
| 7 | Are the **drop timers and time-zero counts** in the Perl valid for ML? | **PARTLY / UNKNOWN per era** | Current English wiki matches WD exactly for gold/feed/breed/hatch (6/1h20m, 4/2h, 1/8h, 1/8h) but **fight pool 3** (WD time-zero fight = 1) and **no PvP row**. The ES Tartarus page matches gold 6/1h20m but the ES Slayentaur page has gold **9 / 53m20s** — constants differ by event iteration. ML has **PvP items** (ES reward tables) but no published PvP pool. Must be data-driven per event. |
| 8 | Does ML have a **boost-scroll** reward (24h doubled collection)? | **UNKNOWN** | No mention in either ML source. Do not port scroll by default. |
| 9 | Does ML let you **buy 1 item for 1 gem** (the screenshot's `1 ITEM 1💎`)? | **INFRED** | Screenshot per brief; consistent with ML item prices being much cheaper than WD's (Slayentaur 36 items for 82 gems ≈ 2.3 gems/item at t=0). |
| 10 | Does ML have a **progress bar** (`65/76`) and reward tiers `x20/x30/x50/x100`? | **INFRED** | Screenshot per brief; ML milestones are per-reward counts, and the ladder order is confirmed. |
| 11 | Is the **event duration / login cadence** model the same (fixed event deadline)? | **INFERRED** | Help Center event with milestones; ML events have end dates. Exact per-island durations unknown. |
| 12 | Can the War Dragons **numeric constants** (price patterns, fight 1/2h vs 3/2h, PvP 5/96min) be reused for ML? | **NO — must not** | §7.3: ML price tables differ materially; pool values differ across ML event eras. Only the *algorithm* transfers. |

---

## 8. Open questions a human must answer before implementation

1. **Data source for the node rows.** Which of these does the user want: manual per-node entry in the dashboard, a curated per-island preset library (e.g. the Isla Gladiador table in §7.3), or **OCR from screenshots** of the reward/task rows (the bot already has OCR for race screenshots, so this is plausible)?
2. **Which ML numbers are authoritative?** We need, per island: the six item counts per reward, the per-type price tables (or the raw "total cost with 0 items" per reward), the pool caps/spawn timers for the ML event version in play, and the event duration. Are the wiki numbers acceptable, or must the user measure them in-game (screenshots of the reward button at several times would let us fit both prices and discount)?
3. **Is the discount fixed per reward or does it decay with event time?** One screenshot of a reward's gem price with **zero items collected** (the Perl's 7th number) plus one with items collected would settle this.
4. **Product shape.** Is this a read-only calculator the user drives (`!pi plan …`), a persistent event tracker (per-alliance start time, live progress, "what should I do now" reminders), or both? Progress tracking implies storing per-player item counts and start time in Supabase.
5. **Optimiser surface.** Does the user want only the "minimum gems" plan, or also the cheaper-account trade-off "spend 0 gems, collect everything" and "spend X gems to finish now"? The Perl always spends the whole time budget and ignores `min_hours_before_first_gem`; a product may want explicit time-vs-gems options.
6. **Cadence.** What login cadence should we assume — 1/2/4/8 h presets, or a real per-user schedule (e.g. "I'm online at 08:00 and 20:00")? The latter needs a redesigned allocator (the Perl's `M` model cannot express two logins per day).
7. **Scroll / PvP.** Does the current ML iteration have a boost-scroll reward or PvP items? If not, the port can drop both (recommended) and keep the model 6-type minus PvP.
8. **Target selection.** Do users target a specific reward (e.g. "the 5th monster / 250 cells") or all milestones? The Perl prints one block per non-ignored reward (N blocks) — that is a lot of Discord output.
9. **Where it lives.** New `bot/cogs/progressive_islands.py` + `shared/progressive/` pure module? (Read-only recon: I cannot confirm module placement rules; ask the architecture owner.)

---

## Appendix A — file:line index of every non-obvious claim

| Claim | Cite |
|---|---|
| Discount divisor 100; discount search 99→0 with `ceil(raw*p/100)==total` | `ML_progressiveGuider.pl:43`, `:446-456` |
| Discount-not-found leaves 0 → free node | `:457-481`, `:722` |
| Drop timers 80/120/160/96/120/480; scroll 1440 | `:44-51` |
| Time-zero counts 6/4/5/1/1/1 | `:54-59` |
| PvP excluded from drop timeline | `:545`, `:553-558`, `:563`, `:570` |
| Diamond food timer keyed on node name substring | `:676-680` |
| Fight/breed/hatch zero-count guard | `:682-689` |
| Gold price tables | `:287-344` |
| Food price tables (incl. type-12 mismatch) | `:207-269` |
| Breed/hatch tables (incl. 2nd-order recurrence for type 10) | `:109-193` |
| Fight tables | `:86-92` |
| PvP triangular table | `:68-74` |
| Input regexes and 14 columns | `:413-427`, `:501-505` |
| Cadence → minutes (`H=1 → 80`) | `:399-405` |
| `max_time_on_node` formula + rounding | `:488-496` |
| Curve build, event lattice, loop overshoot | `:537-580` |
| Sparse-map lookups in the greedy | `:579`, `:848-849` |
| `nodeCostAfterMinutes` formulas | `:661-725` |
| Cost = `ceil(raw × discount/100)` on remaining items | `:703-722` |
| Greedy allocation, descending scan, strict `>` | `:807-886` |
| Dynamic `scrollTimeRemaining` loop bound | `:839`, `:859` |
| Node-0 dropped slices + scroll corruption | `:840-860`, `:868-869` |
| Post-loop scroll halving | `:888-901` |
| Per-node print format, ignore strip, padding | `:913-957` |
| Printed item counts ignore Diamond timer | `:588-600`, `:933-945` |
| Totals | `:958-965` |
| Scroll-cost print-only function | `:734-794`, `:791` |
| `min_hours_before_first_gem` / `first_collect` unused | `:503`, `:427`, `:480`; `README.md:71` |
| `use strict` but no `use warnings` | `:39-41` |
| No write-mode opens (stdout only) | only `:394`; `Progressive-Islands-Guide-Notes.txt:52-54` |
| Known limitations (1h→1h20m, PvP, "stops improving", scroll) | `:15-29`, `:22-24`; notes `:153-165` |

## Appendix B — how to reproduce this recon

```bash
cd /sdcard/Download/Progressive-Islands-Guider-readable
perl ML_progressiveGuider.pl Inputs/progressiveInput.Wyrmlad.txt > /tmp/wyrmlad.txt
perl ML_progressiveGuider.pl Inputs/progressiveInput.Vault.txt   > /tmp/g_Vault.txt
perl ML_progressiveGuider.pl Inputs/progressiveInput.Hookuai.txt > /tmp/hookuai.txt
perl ML_progressiveGuider.pl Inputs/progressiveInput.Volthar-Mini.txt
# all shipped inputs, timings:
for f in Inputs/*.txt; do s=$(date +%s%N); perl ML_progressiveGuider.pl "$f" >/dev/null 2>&1; e=$(date +%s%N); echo "$(( (e-s)/1000000 ))ms $(basename $f)"; done
# cadence robustness (expect H=3/5/7 to produce all-zero plans):
for h in 1 2 3 4 5 6 7 8; do awk -v h=$h 'NR==1{print h; next}{print}' Inputs/progressiveInput.Vault.txt > /tmp/cad$h.txt; perl ML_progressiveGuider.pl /tmp/cad$h.txt | grep '^Total gem cost' | tr '\n' ' '; echo " <- H=$h"; done
```

No project files were modified; the only write is this document.
