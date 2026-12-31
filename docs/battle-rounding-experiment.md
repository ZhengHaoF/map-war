# Battle rounding experiment: 1k (current) vs 0.1k (candidate)

**Question.** Current battle attrition rounds every loss to whole k (`Math.max(1, Math.round(x))` in
`computeBaseBattle`, `apps/web/src/utils/battleFormula.ts`). Small garrisons therefore melt at a
forced ≥1k/round regardless of the underlying rate, and the fort curve's effect can vanish entirely
under the rounding quantum. A candidate already exists in spirit: famine ticks use
`FAMINE_MIN_TROOP_LOSS_K = 0.1` (`apps/web/src/data/gameConfig.ts`) precisely so integer rounding
cannot make small forces immune — here we test the mirror-image fix, `0.1k` rounding
(`Math.max(0.1, Math.round(x * 10) / 10)`), **before** touching any combat balance formula.

**Reproduce.** `node scripts/report-battle-rounding.mjs` (pure ESM, zero deps, ~720 simulations,
prints Tables A–D below verbatim). No `src/` file was modified for this experiment.

## Method and mirror fidelity

- Constants copied from `gameConfig.ts` BATTLE section (`baseRate 0.08`, `moraleRef 70`,
  factor floor/ceil `0.7/1.6`, `moraleDamagePer10pct 3`, `fortMaxFactor 2.0`,
  terrain `mountain 1.5 / plain 1.0`, `ratioClamp [0.5, 3.0]`, collapse `threshold 20 / baseRate 0.4`)
  plus `FORT_CURVE_SEED = 20`. The script self-checks against the vectors pinned in
  `battleFormula.spec.ts` (1000v1000 defender loss at fort 0/20/40/100 = 80/67/50/40) and exits
  non-zero on drift.
- Loop mirrors `useGameScheduler.ts` settlement order: base losses → morale deltas (clamped
  `[0,100]`) → `checkMoraleCollapse({ battleId, turns: round })` (defender checked first; `turns`
  is incremented on the attack event before the check, `stores/game.ts`) → zero-troops.
  Applied loss = `min(currentTroops, max(minAttrition, baseLoss))` with min-attrition tied to the
  mode (1k → `BATTLE_MIN_ATTRITION_PER_ROUND = 1`; 0.1k → 0.1) — see implementation note below.
  No AI flavor shocks, no reinforcements, `distanceFactor = 1.0`; initial morale atk 70 / def 55;
  max 30 rounds; end = collapse, zero troops, or capped-unresolved.
- Grid: defender {1, 4, 5, 10, 20, 40}k × attacker {5, 10, 15, 30, 60}k × terrain {PLAIN, MOUNTAIN}
  × fort {20, 60} × battleId {battle_1, battle_2, battle_9} × mode {1k, 0.1k} = 120 cells × 3 ids
  × 2 modes = 720 runs. **Caveat:** round-1 losses are exact (battleId only seeds collapse rolls),
  but rounds-to-end medians over n=3 ids are seed-sensitive — treat small Δ cells as noise until
  re-run with ≥30 ids (recommended next step).

## Headline numbers

| Metric | 1k (current) | 0.1k (candidate) |
|---|---:|---:|
| Round-1 defender-loss error vs unrounded rate (mean / max, 120 cells) | **117.0% / 539.7%** | **6.5% / 27.9%** |
| Cells where fort 20 vs 60 shows **zero** round-1 defender-loss difference | **50/60 (83.3%)** | **10/60 (16.7%)** |
| Cells where fort 20 vs 60 shows **zero** median rounds-to-end difference | 50/60 | 19/60 |
| Cells atk=30k **no faster** than atk=10k (median rounds equal) | 12/24 | 12/24 |
| Mean Δrounds (atk30 − atk10; negative = 30k faster) | **+1.21 (30k slower!)** | **−2.54** |
| Cells with different end-reason set between modes | — | 26/120 (12 flip winner def→atk) |
| Median rounds-to-end change (0.1k − 1k, mean over cells) | — | **+4.31 rounds** (93 longer / 21 equal / 6 shorter) |
| Unresolved at 30-round cap (cells with ≥1 capped run) | 0/120 | 0/120 |

## Findings

### 1. 1k rounding is not a mild approximation — it dominates small-force combat

Round-1 losses differ between modes in **120/120 cells**. Against the unrounded rates, 1k defender
loss errs by 117% on average (max +540%: def 1k vs atk 5k PLAIN fort 60, raw 0.156k forced to 1k);
0.1k errs by 6.5% on average (max +28%, same cell 0.156→0.2). Concrete cells (Table A):

- def 1k / atk 5k / PLAIN / fort 20: 1k losses atk 1 / def 1 — **the 1k garrison dies in round 1 in
  all 20 def-1k cells**; 0.1k: atk 0.4 / def 0.2, garrison zeroes in round 7 (fort 20) / 9 (fort 60).
- def 5k / atk 10k / PLAIN / fort 20: 1k 1 / 1 vs 0.1k 0.8 / 0.8 (raw ≈0.8) — close; distortion
  concentrates where raw loss < ~1.5k, i.e. exactly the small-garrison regime.
- def 40k / atk 60k / PLAIN / fort 20: 1k 5 / 5 vs 0.1k 4.8 / 4.6 — modes nearly agree at scale;
  the 6 cells where 0.1k battles end *shorter* (Δ −1…−2) are all def 20–40k vs atk 30–60k, where
  1k happens to round several losses *down* (e.g. raw 2.3k→2k).

### 2. Where fort 20 vs 60 starts separating

Fort enters only the defender loss rate (`fortF`: 1.20 at fort 20 → 1.7657 at fort 60 under the
sqrt curve). Round-1 defender-loss separation by defender size (zero-difference cells of 10 per size):

| def (k) | 1k zero-diff | 0.1k zero-diff |
|---:|---:|---:|
| 1 | 10 | 10 |
| 4 | 10 | 0 |
| 5 | 10 | 0 |
| 10 | 10 | 0 |
| 20 | 8 | 0 |
| 40 | 2 | 0 |

- **Under 1k**, fort 20→60 is invisible in round-1 defender loss below 20k defenders. It first
  separates at def 20k (only vs atk 60k: 5→3) and broadly at def 40k (2→1 vs atk 5/10/15k, 5→3 vs
  atk 60k; still masked vs atk 30k, 2→2). In rounds-to-end it separates slightly earlier
  (def 10k/20k vs atk 30/60k, e.g. PLAIN def 20k atk 30k: 8→13 rounds) — but 50/60 cells still tie.
- **Under 0.1k**, every def ≥4k cell separates in round-1 loss (e.g. def 5k atk 15k PLAIN:
  1.2→0.8). The sole exception is def 1k (0.2→0.2 in all 10 cells): ratio clamps at 3.0 for every
  attacker ≥5k, and raw losses 0.230 (fort 20) vs 0.156 (fort 60) both quantize to 0.2k — yet
  rounds still separate 7→9 as sub-round-1 paths diverge. Median-rounds ties drop to 19/60; the
  remaining ties are mostly attacker-collapse-timed endings, which fort cannot influence
  (attacker loss rate has no fort term — see §4).

### 3. Rounds-to-end: 0.1k systematically lengthens fights and rescues small garrisons

Median rounds differ in 99/120 cells; mean Δ = **+4.31 rounds** (93 longer, 21 equal, 6 shorter —
the large-force cells in §1). No cell hits the 30-round cap in either mode, so longer fights still
terminate via collapse/zero. Tiny garrisons go from instant to multi-round fights: def 4–5k median
4 rounds under 1k in nearly every cell → median 5–18 rounds under 0.1k (range to 19), with fort 60
stretching several cells to a median of 18. **Winner flips in 12/120 cells** (1k: defender collapse
in ≥1 id; 0.1k: attacker collapse in all 3 ids): PLAIN (def5/atk5/f60, def10/atk10/f60,
def20/atk15/f20+f60) and MOUNTAIN (def4/atk5 both forts, def5/atk5 both forts, def10/atk10 both
forts, def10/atk15/f60, def20/atk30/f60). Three of these 12 are mixed under 1k (some ids already
attacker-collapse): PLAIN def20/atk15 both forts and MOUNTAIN def20/atk30/f60. Another 14 cells change only the
attacker's loss mode (zero→collapse), winner unchanged. Direction is one-sided: faithful rates
favor the defender versus the 1k floor, because the floor inflates sub-1k defender losses far more
(relative to force size) than attacker losses on the ≥5k grid.

### 4. Attacker speed (atk 10k vs 30k): 1k can make the bigger attacker *slower*

Equal-median-rounds cells: 12/24 under **both** modes — but the composition differs completely.
Under 1k, atk30 is faster in only 5 cells, **slower in 7** (mean Δ +1.21; worst def 40k PLAIN
+9: 9→18 rounds), equal in 12. Under 0.1k, atk30 is faster in 12, slower in **0** (mean Δ −2.54;
best def 10k PLAIN fort 60: 18→7). Median Δ is 0 in both modes (n=3 discreteness). The 1k
"slower" cells are quantization artifacts: e.g. def 40k/atk 10k/PLAIN/fort 20 collapses the
attacker at round 9 under 1k (trace: 1k/round on a shrinking 10→1k force inflates loss *rate*,
morale 70→12 by round 9) vs round 19 under 0.1k, while atk 30k lasts to round 18 in both modes.
Structural limits rounding cannot fix: (a) attacker round-1 loss is identical across fort and
defender size in all 120 cells (fort/defender never enter `atkLossRate`) — fort can drag a battle
out but never bleed the attacker directly; (b) the ratio clamp [0.5, 3.0] plateaus defender
attrition once atk ≥ 3×def (def 1k: every attacker; def 4k: atk ≥15k), so extra attackers buy no
round-1 defender damage there — speed differences come only from later-round dynamics.

## Options: 0.1k rounding vs defender-size term in attacker loss

| | A. 0.1k rounding (candidate) | B. Defender-size term in attacker loss |
|---|---|---|
| Fixes | Quantization distortion (117%→6.5% mean error); fort invisible below 20k; 1-round garrison melts; non-monotonic attacker speed | Fort/defender never costing the attacker — a *design* property of `atkLossRate`, untouched by rounding |
| Costs / risks | Global pacing shift (+4.3 median rounds, defenders stronger vs small attackers, 12 winner flips); fractional troops reach UI/tests; shock-cap rounding in `clampFlavor` stays integer | New formula surface to calibrate (double-counts ratio? interacts with clamp plateau and fort curve); does **not** fix quantization — def 1k still dies round 1 under the 1k floor |
| Blast radius | 1 rounding function **plus** the independent `max(BATTLE_MIN_ATTRITION_PER_ROUND, …)` floors in `useGameScheduler.ts` and `tacticalAssessment.ts` (3 sites) — changing the formula alone is silently overridden | `computeBaseBattle` + own experiment grid; larger balance-regression risk |
| Precedent | `FAMINE_MIN_TROOP_LOSS_K = 0.1` already ships fractional force pools; trend thresholds are ratio-based (fraction-safe) | None — would be a new balance lever |

## Recommendation (no blind balance edit)

1. **Adopt A (0.1k rounding) as a fidelity fix, sequenced before any B discussion** — the existing
   rates were authored as continuous quantities; 1k rounding + 1k floor is an artifact that makes
   fort 20→60 a no-op for defender ≤10k in round-1 loss (83.3% of grid cells) and reverses attacker
   speed in 7/24 cells. Implementation must lower the min-attrition floors at all 3 call sites
   (scheduler ×1 block, tacticalAssessment projection + compareBattle) to 0.1 — or derive them from
   a single rounding constant — and update the hard-pinned vectors in `battleFormula.spec.ts`
   (67/40/50/80 → 66.7/40.0/…); tests that derive expectations from `computeBaseBattle` follow
   automatically. Budget for the pacing shift in playtest (+4.3 median rounds; small-garrison
   fights become real fights) rather than re-tuning rates blind.
2. **Re-run this script with ≥30 battleIds** (parameterize `BATTLE_IDS`) before locking numbers —
   n=3 medians are seed-noisy (e.g. the def 20k/atk 30k PLAIN fort-60 1k Δ+4 cell).
3. **Treat B as a separate, later experiment** if design intent is "forts/large garrisons should
   directly bleed attackers." Rounding will not deliver that; B needs its own grid (suggest:
   `atkLossRate × (1 + α·fortF′)` or ratio-symmetric term) and winner-flip accounting like Table B.
4. Verify fractional-loss handling downstream before shipping A: `clampFlavor` shock caps
   (`Math.round(baseLoss × 0.5)`), battle-trend/event text formatting (1-decimal k), and any
   integer assumptions in army/AI prompts.

*No source files were changed by this experiment; run `node scripts/report-battle-rounding.mjs`
to regenerate the appendix exactly.*

## Appendix — full script output (verbatim)
# Battle rounding experiment: 1k (current) vs 0.1k (candidate)

Mirror checks passed: 1k reproduces battleFormula.spec.ts vectors (1000v1000 defLoss fort0/20/40/100 = 80/67/50/40).
Grid: defender {1, 4, 5, 10, 20, 40}k x attacker {5, 10, 15, 30, 60}k x terrain {PLAIN, MOUNTAIN} x fort {20, 60} x battleId {battle_1, battle_2, battle_9} x mode {1k, 0.1k} = 720 simulations (30 rounds max, atk morale 70 / def morale 55, distanceFactor 1.0, no AI flavor).
Note: round-1 base losses do not depend on battleId (the id only seeds collapse rolls), so the 3-id average equals the battle_1 exact value in Table A. Variation across ids appears only in rounds-to-end via collapse timing.

## Table A — Round-1 losses (k), exact battle_1 (= 3-id average)

| def | atk | terrain | fort | 1k atkLoss | 0.1k atkLoss | 1k defLoss | 0.1k defLoss |
|---:|---:|---|---:|---:|---:|---:|---:|
| 1 | 5 | PLAIN | 20 | 1 | 0.4 | 1 | 0.2 |
| 1 | 5 | PLAIN | 60 | 1 | 0.4 | 1 | 0.2 |
| 1 | 10 | PLAIN | 20 | 1 | 0.8 | 1 | 0.2 |
| 1 | 10 | PLAIN | 60 | 1 | 0.8 | 1 | 0.2 |
| 1 | 15 | PLAIN | 20 | 1 | 1.2 | 1 | 0.2 |
| 1 | 15 | PLAIN | 60 | 1 | 1.2 | 1 | 0.2 |
| 1 | 30 | PLAIN | 20 | 2 | 2.4 | 1 | 0.2 |
| 1 | 30 | PLAIN | 60 | 2 | 2.4 | 1 | 0.2 |
| 1 | 60 | PLAIN | 20 | 5 | 4.8 | 1 | 0.2 |
| 1 | 60 | PLAIN | 60 | 5 | 4.8 | 1 | 0.2 |
| 4 | 5 | PLAIN | 20 | 1 | 0.4 | 1 | 0.4 |
| 4 | 5 | PLAIN | 60 | 1 | 0.4 | 1 | 0.3 |
| 4 | 10 | PLAIN | 20 | 1 | 0.8 | 1 | 0.8 |
| 4 | 10 | PLAIN | 60 | 1 | 0.8 | 1 | 0.5 |
| 4 | 15 | PLAIN | 20 | 1 | 1.2 | 1 | 0.9 |
| 4 | 15 | PLAIN | 60 | 1 | 1.2 | 1 | 0.6 |
| 4 | 30 | PLAIN | 20 | 2 | 2.4 | 1 | 0.9 |
| 4 | 30 | PLAIN | 60 | 2 | 2.4 | 1 | 0.6 |
| 4 | 60 | PLAIN | 20 | 5 | 4.8 | 1 | 0.9 |
| 4 | 60 | PLAIN | 60 | 5 | 4.8 | 1 | 0.6 |
| 5 | 5 | PLAIN | 20 | 1 | 0.4 | 1 | 0.4 |
| 5 | 5 | PLAIN | 60 | 1 | 0.4 | 1 | 0.3 |
| 5 | 10 | PLAIN | 20 | 1 | 0.8 | 1 | 0.8 |
| 5 | 10 | PLAIN | 60 | 1 | 0.8 | 1 | 0.5 |
| 5 | 15 | PLAIN | 20 | 1 | 1.2 | 1 | 1.2 |
| 5 | 15 | PLAIN | 60 | 1 | 1.2 | 1 | 0.8 |
| 5 | 30 | PLAIN | 20 | 2 | 2.4 | 1 | 1.2 |
| 5 | 30 | PLAIN | 60 | 2 | 2.4 | 1 | 0.8 |
| 5 | 60 | PLAIN | 20 | 5 | 4.8 | 1 | 1.2 |
| 5 | 60 | PLAIN | 60 | 5 | 4.8 | 1 | 0.8 |
| 10 | 5 | PLAIN | 20 | 1 | 0.4 | 1 | 0.4 |
| 10 | 5 | PLAIN | 60 | 1 | 0.4 | 1 | 0.3 |
| 10 | 10 | PLAIN | 20 | 1 | 0.8 | 1 | 0.8 |
| 10 | 10 | PLAIN | 60 | 1 | 0.8 | 1 | 0.5 |
| 10 | 15 | PLAIN | 20 | 1 | 1.2 | 1 | 1.2 |
| 10 | 15 | PLAIN | 60 | 1 | 1.2 | 1 | 0.8 |
| 10 | 30 | PLAIN | 20 | 2 | 2.4 | 2 | 2.3 |
| 10 | 30 | PLAIN | 60 | 2 | 2.4 | 2 | 1.6 |
| 10 | 60 | PLAIN | 20 | 5 | 4.8 | 2 | 2.3 |
| 10 | 60 | PLAIN | 60 | 5 | 4.8 | 2 | 1.6 |
| 20 | 5 | PLAIN | 20 | 1 | 0.4 | 1 | 0.8 |
| 20 | 5 | PLAIN | 60 | 1 | 0.4 | 1 | 0.5 |
| 20 | 10 | PLAIN | 20 | 1 | 0.8 | 1 | 0.8 |
| 20 | 10 | PLAIN | 60 | 1 | 0.8 | 1 | 0.5 |
| 20 | 15 | PLAIN | 20 | 1 | 1.2 | 1 | 1.2 |
| 20 | 15 | PLAIN | 60 | 1 | 1.2 | 1 | 0.8 |
| 20 | 30 | PLAIN | 20 | 2 | 2.4 | 2 | 2.3 |
| 20 | 30 | PLAIN | 60 | 2 | 2.4 | 2 | 1.6 |
| 20 | 60 | PLAIN | 20 | 5 | 4.8 | 5 | 4.6 |
| 20 | 60 | PLAIN | 60 | 5 | 4.8 | 3 | 3.1 |
| 40 | 5 | PLAIN | 20 | 1 | 0.4 | 2 | 1.5 |
| 40 | 5 | PLAIN | 60 | 1 | 0.4 | 1 | 1.0 |
| 40 | 10 | PLAIN | 20 | 1 | 0.8 | 2 | 1.5 |
| 40 | 10 | PLAIN | 60 | 1 | 0.8 | 1 | 1.0 |
| 40 | 15 | PLAIN | 20 | 1 | 1.2 | 2 | 1.5 |
| 40 | 15 | PLAIN | 60 | 1 | 1.2 | 1 | 1.0 |
| 40 | 30 | PLAIN | 20 | 2 | 2.4 | 2 | 2.3 |
| 40 | 30 | PLAIN | 60 | 2 | 2.4 | 2 | 1.6 |
| 40 | 60 | PLAIN | 20 | 5 | 4.8 | 5 | 4.6 |
| 40 | 60 | PLAIN | 60 | 5 | 4.8 | 3 | 3.1 |
| 1 | 5 | MOUNTAIN | 20 | 1 | 0.6 | 1 | 0.2 |
| 1 | 5 | MOUNTAIN | 60 | 1 | 0.6 | 1 | 0.2 |
| 1 | 10 | MOUNTAIN | 20 | 1 | 1.2 | 1 | 0.2 |
| 1 | 10 | MOUNTAIN | 60 | 1 | 1.2 | 1 | 0.2 |
| 1 | 15 | MOUNTAIN | 20 | 2 | 1.8 | 1 | 0.2 |
| 1 | 15 | MOUNTAIN | 60 | 2 | 1.8 | 1 | 0.2 |
| 1 | 30 | MOUNTAIN | 20 | 4 | 3.6 | 1 | 0.2 |
| 1 | 30 | MOUNTAIN | 60 | 4 | 3.6 | 1 | 0.2 |
| 1 | 60 | MOUNTAIN | 20 | 7 | 7.2 | 1 | 0.2 |
| 1 | 60 | MOUNTAIN | 60 | 7 | 7.2 | 1 | 0.2 |
| 4 | 5 | MOUNTAIN | 20 | 1 | 0.6 | 1 | 0.4 |
| 4 | 5 | MOUNTAIN | 60 | 1 | 0.6 | 1 | 0.3 |
| 4 | 10 | MOUNTAIN | 20 | 1 | 1.2 | 1 | 0.8 |
| 4 | 10 | MOUNTAIN | 60 | 1 | 1.2 | 1 | 0.5 |
| 4 | 15 | MOUNTAIN | 20 | 2 | 1.8 | 1 | 0.9 |
| 4 | 15 | MOUNTAIN | 60 | 2 | 1.8 | 1 | 0.6 |
| 4 | 30 | MOUNTAIN | 20 | 4 | 3.6 | 1 | 0.9 |
| 4 | 30 | MOUNTAIN | 60 | 4 | 3.6 | 1 | 0.6 |
| 4 | 60 | MOUNTAIN | 20 | 7 | 7.2 | 1 | 0.9 |
| 4 | 60 | MOUNTAIN | 60 | 7 | 7.2 | 1 | 0.6 |
| 5 | 5 | MOUNTAIN | 20 | 1 | 0.6 | 1 | 0.4 |
| 5 | 5 | MOUNTAIN | 60 | 1 | 0.6 | 1 | 0.3 |
| 5 | 10 | MOUNTAIN | 20 | 1 | 1.2 | 1 | 0.8 |
| 5 | 10 | MOUNTAIN | 60 | 1 | 1.2 | 1 | 0.5 |
| 5 | 15 | MOUNTAIN | 20 | 2 | 1.8 | 1 | 1.2 |
| 5 | 15 | MOUNTAIN | 60 | 2 | 1.8 | 1 | 0.8 |
| 5 | 30 | MOUNTAIN | 20 | 4 | 3.6 | 1 | 1.2 |
| 5 | 30 | MOUNTAIN | 60 | 4 | 3.6 | 1 | 0.8 |
| 5 | 60 | MOUNTAIN | 20 | 7 | 7.2 | 1 | 1.2 |
| 5 | 60 | MOUNTAIN | 60 | 7 | 7.2 | 1 | 0.8 |
| 10 | 5 | MOUNTAIN | 20 | 1 | 0.6 | 1 | 0.4 |
| 10 | 5 | MOUNTAIN | 60 | 1 | 0.6 | 1 | 0.3 |
| 10 | 10 | MOUNTAIN | 20 | 1 | 1.2 | 1 | 0.8 |
| 10 | 10 | MOUNTAIN | 60 | 1 | 1.2 | 1 | 0.5 |
| 10 | 15 | MOUNTAIN | 20 | 2 | 1.8 | 1 | 1.2 |
| 10 | 15 | MOUNTAIN | 60 | 2 | 1.8 | 1 | 0.8 |
| 10 | 30 | MOUNTAIN | 20 | 4 | 3.6 | 2 | 2.3 |
| 10 | 30 | MOUNTAIN | 60 | 4 | 3.6 | 2 | 1.6 |
| 10 | 60 | MOUNTAIN | 20 | 7 | 7.2 | 2 | 2.3 |
| 10 | 60 | MOUNTAIN | 60 | 7 | 7.2 | 2 | 1.6 |
| 20 | 5 | MOUNTAIN | 20 | 1 | 0.6 | 1 | 0.8 |
| 20 | 5 | MOUNTAIN | 60 | 1 | 0.6 | 1 | 0.5 |
| 20 | 10 | MOUNTAIN | 20 | 1 | 1.2 | 1 | 0.8 |
| 20 | 10 | MOUNTAIN | 60 | 1 | 1.2 | 1 | 0.5 |
| 20 | 15 | MOUNTAIN | 20 | 2 | 1.8 | 1 | 1.2 |
| 20 | 15 | MOUNTAIN | 60 | 2 | 1.8 | 1 | 0.8 |
| 20 | 30 | MOUNTAIN | 20 | 4 | 3.6 | 2 | 2.3 |
| 20 | 30 | MOUNTAIN | 60 | 4 | 3.6 | 2 | 1.6 |
| 20 | 60 | MOUNTAIN | 20 | 7 | 7.2 | 5 | 4.6 |
| 20 | 60 | MOUNTAIN | 60 | 7 | 7.2 | 3 | 3.1 |
| 40 | 5 | MOUNTAIN | 20 | 1 | 0.6 | 2 | 1.5 |
| 40 | 5 | MOUNTAIN | 60 | 1 | 0.6 | 1 | 1.0 |
| 40 | 10 | MOUNTAIN | 20 | 1 | 1.2 | 2 | 1.5 |
| 40 | 10 | MOUNTAIN | 60 | 1 | 1.2 | 1 | 1.0 |
| 40 | 15 | MOUNTAIN | 20 | 2 | 1.8 | 2 | 1.5 |
| 40 | 15 | MOUNTAIN | 60 | 2 | 1.8 | 1 | 1.0 |
| 40 | 30 | MOUNTAIN | 20 | 4 | 3.6 | 2 | 2.3 |
| 40 | 30 | MOUNTAIN | 60 | 4 | 3.6 | 2 | 1.6 |
| 40 | 60 | MOUNTAIN | 20 | 7 | 7.2 | 5 | 4.6 |
| 40 | 60 | MOUNTAIN | 60 | 7 | 7.2 | 3 | 3.1 |

## Table B — Rounds to end: median [min..max] over 3 battleIds (30 = capped/unresolved)

| def | atk | terrain | fort | 1k median [range] | 0.1k median [range] | Δ median (0.1k−1k) | 1k end reasons | 0.1k end reasons |
|---:|---:|---|---:|---|---|---:|---|---|
| 1 | 5 | PLAIN | 20 | 1 [1..1] | 7 [7..7] | 6 | defender-zero×3 | defender-zero×3 |
| 1 | 5 | PLAIN | 60 | 1 [1..1] | 9 [9..9] | 8 | defender-zero×3 | defender-zero×3 |
| 1 | 10 | PLAIN | 20 | 1 [1..1] | 7 [7..7] | 6 | defender-zero×3 | defender-zero×3 |
| 1 | 10 | PLAIN | 60 | 1 [1..1] | 9 [9..9] | 8 | defender-zero×3 | defender-zero×3 |
| 1 | 15 | PLAIN | 20 | 1 [1..1] | 7 [7..7] | 6 | defender-zero×3 | defender-zero×3 |
| 1 | 15 | PLAIN | 60 | 1 [1..1] | 9 [9..9] | 8 | defender-zero×3 | defender-zero×3 |
| 1 | 30 | PLAIN | 20 | 1 [1..1] | 7 [7..7] | 6 | defender-zero×3 | defender-zero×3 |
| 1 | 30 | PLAIN | 60 | 1 [1..1] | 9 [9..9] | 8 | defender-zero×3 | defender-zero×3 |
| 1 | 60 | PLAIN | 20 | 1 [1..1] | 7 [7..7] | 6 | defender-zero×3 | defender-zero×3 |
| 1 | 60 | PLAIN | 60 | 1 [1..1] | 9 [9..9] | 8 | defender-zero×3 | defender-zero×3 |
| 4 | 5 | PLAIN | 20 | 4 [4..4] | 11 [10..11] | 7 | collapse-defender×3 | collapse-defender×3 |
| 4 | 5 | PLAIN | 60 | 4 [4..4] | 18 [17..19] | 14 | collapse-defender×3 | collapse-defender×1, collapse-attacker×2 |
| 4 | 10 | PLAIN | 20 | 4 [4..4] | 6 [5..6] | 2 | collapse-defender×3 | collapse-defender×3 |
| 4 | 10 | PLAIN | 60 | 4 [4..4] | 7 [7..8] | 3 | collapse-defender×3 | collapse-defender×3 |
| 4 | 15 | PLAIN | 20 | 4 [4..4] | 5 [5..6] | 1 | collapse-defender×3 | collapse-defender×3 |
| 4 | 15 | PLAIN | 60 | 4 [4..4] | 7 [7..8] | 3 | collapse-defender×3 | collapse-defender×3 |
| 4 | 30 | PLAIN | 20 | 4 [4..4] | 5 [5..6] | 1 | collapse-defender×3 | collapse-defender×3 |
| 4 | 30 | PLAIN | 60 | 4 [4..4] | 7 [7..8] | 3 | collapse-defender×3 | collapse-defender×3 |
| 4 | 60 | PLAIN | 20 | 4 [4..4] | 5 [5..6] | 1 | collapse-defender×3 | collapse-defender×3 |
| 4 | 60 | PLAIN | 60 | 4 [4..4] | 7 [7..8] | 3 | collapse-defender×3 | collapse-defender×3 |
| 5 | 5 | PLAIN | 20 | 4 [4..5] | 13 [13..13] | 9 | collapse-defender×3 | collapse-defender×3 |
| 5 | 5 | PLAIN | 60 | 4 [4..5] | 18 [17..19] | 14 | collapse-defender×3 | collapse-attacker×3 |
| 5 | 10 | PLAIN | 20 | 4 [4..5] | 6 [6..6] | 2 | collapse-defender×3 | collapse-defender×3 |
| 5 | 10 | PLAIN | 60 | 4 [4..5] | 10 [9..11] | 6 | collapse-defender×3 | collapse-defender×3 |
| 5 | 15 | PLAIN | 20 | 4 [4..5] | 6 [5..6] | 2 | collapse-defender×3 | collapse-defender×3 |
| 5 | 15 | PLAIN | 60 | 4 [4..5] | 7 [7..8] | 3 | collapse-defender×3 | collapse-defender×3 |
| 5 | 30 | PLAIN | 20 | 4 [4..5] | 6 [5..6] | 2 | collapse-defender×3 | collapse-defender×3 |
| 5 | 30 | PLAIN | 60 | 4 [4..5] | 7 [7..8] | 3 | collapse-defender×3 | collapse-defender×3 |
| 5 | 60 | PLAIN | 20 | 4 [4..5] | 6 [5..6] | 2 | collapse-defender×3 | collapse-defender×3 |
| 5 | 60 | PLAIN | 60 | 4 [4..5] | 7 [7..8] | 3 | collapse-defender×3 | collapse-defender×3 |
| 10 | 5 | PLAIN | 20 | 5 [5..5] | 18 [17..19] | 13 | collapse-attacker×2, attacker-zero×1 | collapse-attacker×3 |
| 10 | 5 | PLAIN | 60 | 5 [5..5] | 18 [17..19] | 13 | collapse-attacker×2, attacker-zero×1 | collapse-attacker×3 |
| 10 | 10 | PLAIN | 20 | 8 [8..9] | 15 [15..17] | 7 | collapse-defender×3 | collapse-defender×3 |
| 10 | 10 | PLAIN | 60 | 8 [8..9] | 18 [17..19] | 10 | collapse-defender×3 | collapse-attacker×3 |
| 10 | 15 | PLAIN | 20 | 8 [8..9] | 9 [8..10] | 1 | collapse-defender×3 | collapse-defender×3 |
| 10 | 15 | PLAIN | 60 | 8 [8..9] | 14 [14..17] | 6 | collapse-defender×3 | collapse-defender×3 |
| 10 | 30 | PLAIN | 20 | 5 [5..6] | 5 [5..6] | 0 | collapse-defender×3 | collapse-defender×3 |
| 10 | 30 | PLAIN | 60 | 7 [7..8] | 7 [7..8] | 0 | collapse-defender×3 | collapse-defender×3 |
| 10 | 60 | PLAIN | 20 | 5 [5..6] | 5 [5..6] | 0 | collapse-defender×3 | collapse-defender×3 |
| 10 | 60 | PLAIN | 60 | 7 [7..8] | 7 [7..8] | 0 | collapse-defender×3 | collapse-defender×3 |
| 20 | 5 | PLAIN | 20 | 5 [5..5] | 18 [17..19] | 13 | collapse-attacker×2, attacker-zero×1 | collapse-attacker×3 |
| 20 | 5 | PLAIN | 60 | 5 [5..5] | 18 [17..19] | 13 | collapse-attacker×2, attacker-zero×1 | collapse-attacker×3 |
| 20 | 10 | PLAIN | 20 | 9 [9..10] | 18 [17..19] | 9 | collapse-attacker×3 | collapse-attacker×3 |
| 20 | 10 | PLAIN | 60 | 9 [9..10] | 18 [17..19] | 9 | collapse-attacker×3 | collapse-attacker×3 |
| 20 | 15 | PLAIN | 20 | 14 [13..14] | 18 [17..19] | 4 | collapse-defender×2, collapse-attacker×1 | collapse-attacker×3 |
| 20 | 15 | PLAIN | 60 | 14 [13..14] | 18 [17..19] | 4 | collapse-defender×2, collapse-attacker×1 | collapse-attacker×3 |
| 20 | 30 | PLAIN | 20 | 8 [8..9] | 10 [9..10] | 2 | collapse-defender×3 | collapse-defender×3 |
| 20 | 30 | PLAIN | 60 | 13 [13..13] | 13 [13..13] | 0 | collapse-defender×3 | collapse-defender×3 |
| 20 | 60 | PLAIN | 20 | 5 [5..6] | 5 [5..6] | 0 | collapse-defender×3 | collapse-defender×3 |
| 20 | 60 | PLAIN | 60 | 7 [7..8] | 7 [7..8] | 0 | collapse-defender×3 | collapse-defender×3 |
| 40 | 5 | PLAIN | 20 | 5 [5..5] | 18 [17..19] | 13 | collapse-attacker×2, attacker-zero×1 | collapse-attacker×3 |
| 40 | 5 | PLAIN | 60 | 5 [5..5] | 18 [17..19] | 13 | collapse-attacker×2, attacker-zero×1 | collapse-attacker×3 |
| 40 | 10 | PLAIN | 20 | 9 [9..10] | 18 [17..19] | 9 | collapse-attacker×3 | collapse-attacker×3 |
| 40 | 10 | PLAIN | 60 | 9 [9..10] | 18 [17..19] | 9 | collapse-attacker×3 | collapse-attacker×3 |
| 40 | 15 | PLAIN | 20 | 14 [13..14] | 18 [17..19] | 4 | collapse-attacker×3 | collapse-attacker×3 |
| 40 | 15 | PLAIN | 60 | 14 [13..14] | 18 [17..19] | 4 | collapse-attacker×3 | collapse-attacker×3 |
| 40 | 30 | PLAIN | 20 | 18 [17..19] | 18 [17..19] | 0 | collapse-attacker×3 | collapse-attacker×3 |
| 40 | 30 | PLAIN | 60 | 18 [17..19] | 18 [17..19] | 0 | collapse-attacker×3 | collapse-attacker×3 |
| 40 | 60 | PLAIN | 20 | 10 [9..10] | 10 [9..10] | 0 | collapse-defender×3 | collapse-defender×3 |
| 40 | 60 | PLAIN | 60 | 15 [15..17] | 13 [13..13] | -2 | collapse-defender×3 | collapse-defender×3 |
| 1 | 5 | MOUNTAIN | 20 | 1 [1..1] | 7 [7..7] | 6 | defender-zero×3 | defender-zero×3 |
| 1 | 5 | MOUNTAIN | 60 | 1 [1..1] | 9 [9..9] | 8 | defender-zero×3 | defender-zero×3 |
| 1 | 10 | MOUNTAIN | 20 | 1 [1..1] | 7 [7..7] | 6 | defender-zero×3 | defender-zero×3 |
| 1 | 10 | MOUNTAIN | 60 | 1 [1..1] | 9 [9..9] | 8 | defender-zero×3 | defender-zero×3 |
| 1 | 15 | MOUNTAIN | 20 | 1 [1..1] | 7 [7..7] | 6 | defender-zero×3 | defender-zero×3 |
| 1 | 15 | MOUNTAIN | 60 | 1 [1..1] | 9 [9..9] | 8 | defender-zero×3 | defender-zero×3 |
| 1 | 30 | MOUNTAIN | 20 | 1 [1..1] | 7 [7..7] | 6 | defender-zero×3 | defender-zero×3 |
| 1 | 30 | MOUNTAIN | 60 | 1 [1..1] | 9 [9..9] | 8 | defender-zero×3 | defender-zero×3 |
| 1 | 60 | MOUNTAIN | 20 | 1 [1..1] | 7 [7..7] | 6 | defender-zero×3 | defender-zero×3 |
| 1 | 60 | MOUNTAIN | 60 | 1 [1..1] | 9 [9..9] | 8 | defender-zero×3 | defender-zero×3 |
| 4 | 5 | MOUNTAIN | 20 | 4 [4..4] | 12 [12..14] | 8 | collapse-defender×3 | collapse-attacker×3 |
| 4 | 5 | MOUNTAIN | 60 | 4 [4..4] | 12 [12..14] | 8 | collapse-defender×3 | collapse-attacker×3 |
| 4 | 10 | MOUNTAIN | 20 | 4 [4..4] | 6 [5..6] | 2 | collapse-defender×3 | collapse-defender×3 |
| 4 | 10 | MOUNTAIN | 60 | 4 [4..4] | 10 [9..10] | 6 | collapse-defender×3 | collapse-defender×3 |
| 4 | 15 | MOUNTAIN | 20 | 4 [4..4] | 5 [5..6] | 1 | collapse-defender×3 | collapse-defender×3 |
| 4 | 15 | MOUNTAIN | 60 | 4 [4..4] | 7 [7..8] | 3 | collapse-defender×3 | collapse-defender×3 |
| 4 | 30 | MOUNTAIN | 20 | 4 [4..4] | 5 [5..6] | 1 | collapse-defender×3 | collapse-defender×3 |
| 4 | 30 | MOUNTAIN | 60 | 4 [4..4] | 7 [7..8] | 3 | collapse-defender×3 | collapse-defender×3 |
| 4 | 60 | MOUNTAIN | 20 | 4 [4..4] | 5 [5..6] | 1 | collapse-defender×3 | collapse-defender×3 |
| 4 | 60 | MOUNTAIN | 60 | 4 [4..4] | 7 [7..8] | 3 | collapse-defender×3 | collapse-defender×3 |
| 5 | 5 | MOUNTAIN | 20 | 4 [4..5] | 12 [12..14] | 8 | collapse-defender×3 | collapse-attacker×3 |
| 5 | 5 | MOUNTAIN | 60 | 4 [4..5] | 12 [12..14] | 8 | collapse-defender×3 | collapse-attacker×3 |
| 5 | 10 | MOUNTAIN | 20 | 4 [4..5] | 6 [6..7] | 2 | collapse-defender×3 | collapse-defender×3 |
| 5 | 10 | MOUNTAIN | 60 | 4 [4..5] | 12 [12..13] | 8 | collapse-defender×3 | collapse-defender×1, collapse-attacker×2 |
| 5 | 15 | MOUNTAIN | 20 | 4 [4..5] | 6 [5..6] | 2 | collapse-defender×3 | collapse-defender×3 |
| 5 | 15 | MOUNTAIN | 60 | 4 [4..5] | 7 [7..8] | 3 | collapse-defender×3 | collapse-defender×3 |
| 5 | 30 | MOUNTAIN | 20 | 4 [4..5] | 6 [5..6] | 2 | collapse-defender×3 | collapse-defender×3 |
| 5 | 30 | MOUNTAIN | 60 | 4 [4..5] | 7 [7..8] | 3 | collapse-defender×3 | collapse-defender×3 |
| 5 | 60 | MOUNTAIN | 20 | 4 [4..5] | 6 [5..6] | 2 | collapse-defender×3 | collapse-defender×3 |
| 5 | 60 | MOUNTAIN | 60 | 4 [4..5] | 7 [7..8] | 3 | collapse-defender×3 | collapse-defender×3 |
| 10 | 5 | MOUNTAIN | 20 | 5 [5..5] | 12 [12..14] | 7 | collapse-attacker×2, attacker-zero×1 | collapse-attacker×3 |
| 10 | 5 | MOUNTAIN | 60 | 5 [5..5] | 12 [12..14] | 7 | collapse-attacker×2, attacker-zero×1 | collapse-attacker×3 |
| 10 | 10 | MOUNTAIN | 20 | 8 [8..9] | 12 [12..14] | 4 | collapse-defender×3 | collapse-attacker×3 |
| 10 | 10 | MOUNTAIN | 60 | 8 [8..9] | 12 [12..14] | 4 | collapse-defender×3 | collapse-attacker×3 |
| 10 | 15 | MOUNTAIN | 20 | 8 [8..9] | 11 [10..11] | 3 | collapse-defender×3 | collapse-defender×3 |
| 10 | 15 | MOUNTAIN | 60 | 8 [8..9] | 12 [12..14] | 4 | collapse-defender×3 | collapse-attacker×3 |
| 10 | 30 | MOUNTAIN | 20 | 5 [5..6] | 5 [5..6] | 0 | collapse-defender×3 | collapse-defender×3 |
| 10 | 30 | MOUNTAIN | 60 | 7 [7..8] | 7 [7..8] | 0 | collapse-defender×3 | collapse-defender×3 |
| 10 | 60 | MOUNTAIN | 20 | 5 [5..6] | 5 [5..6] | 0 | collapse-defender×3 | collapse-defender×3 |
| 10 | 60 | MOUNTAIN | 60 | 7 [7..8] | 7 [7..8] | 0 | collapse-defender×3 | collapse-defender×3 |
| 20 | 5 | MOUNTAIN | 20 | 5 [5..5] | 12 [12..14] | 7 | collapse-attacker×2, attacker-zero×1 | collapse-attacker×3 |
| 20 | 5 | MOUNTAIN | 60 | 5 [5..5] | 12 [12..14] | 7 | collapse-attacker×2, attacker-zero×1 | collapse-attacker×3 |
| 20 | 10 | MOUNTAIN | 20 | 9 [9..10] | 12 [12..14] | 3 | collapse-attacker×3 | collapse-attacker×3 |
| 20 | 10 | MOUNTAIN | 60 | 9 [9..10] | 12 [12..14] | 3 | collapse-attacker×3 | collapse-attacker×3 |
| 20 | 15 | MOUNTAIN | 20 | 12 [11..12] | 12 [12..14] | 0 | collapse-attacker×3 | collapse-attacker×3 |
| 20 | 15 | MOUNTAIN | 60 | 12 [11..12] | 12 [12..14] | 0 | collapse-attacker×3 | collapse-attacker×3 |
| 20 | 30 | MOUNTAIN | 20 | 11 [11..12] | 10 [9..11] | -1 | collapse-defender×3 | collapse-defender×3 |
| 20 | 30 | MOUNTAIN | 60 | 13 [12..13] | 12 [12..14] | -1 | collapse-defender×2, collapse-attacker×1 | collapse-attacker×3 |
| 20 | 60 | MOUNTAIN | 20 | 5 [5..6] | 5 [5..6] | 0 | collapse-defender×3 | collapse-defender×3 |
| 20 | 60 | MOUNTAIN | 60 | 7 [7..8] | 7 [7..8] | 0 | collapse-defender×3 | collapse-defender×3 |
| 40 | 5 | MOUNTAIN | 20 | 5 [5..5] | 12 [12..14] | 7 | collapse-attacker×2, attacker-zero×1 | collapse-attacker×3 |
| 40 | 5 | MOUNTAIN | 60 | 5 [5..5] | 12 [12..14] | 7 | collapse-attacker×2, attacker-zero×1 | collapse-attacker×3 |
| 40 | 10 | MOUNTAIN | 20 | 9 [9..10] | 12 [12..14] | 3 | collapse-attacker×3 | collapse-attacker×3 |
| 40 | 10 | MOUNTAIN | 60 | 9 [9..10] | 12 [12..14] | 3 | collapse-attacker×3 | collapse-attacker×3 |
| 40 | 15 | MOUNTAIN | 20 | 12 [11..12] | 12 [12..14] | 0 | collapse-attacker×3 | collapse-attacker×3 |
| 40 | 15 | MOUNTAIN | 60 | 12 [11..12] | 12 [12..14] | 0 | collapse-attacker×3 | collapse-attacker×3 |
| 40 | 30 | MOUNTAIN | 20 | 14 [12..15] | 12 [12..14] | -2 | collapse-attacker×3 | collapse-attacker×3 |
| 40 | 30 | MOUNTAIN | 60 | 14 [12..15] | 12 [12..14] | -2 | collapse-attacker×3 | collapse-attacker×3 |
| 40 | 60 | MOUNTAIN | 20 | 11 [10..11] | 10 [9..11] | -1 | collapse-defender×3 | collapse-defender×3 |
| 40 | 60 | MOUNTAIN | 60 | 12 [12..14] | 12 [12..14] | 0 | collapse-attacker×3 | collapse-attacker×3 |

## Table C — Fort separation: fort=20 vs fort=60 (zero-difference cells)

| def | atk | terrain | 1k defLoss f20→f60 | 0.1k defLoss f20→f60 | 1k rounds f20→f60 (median) | 0.1k rounds f20→f60 (median) |
|---:|---:|---|---|---|---|---|
| 1 | 5 | PLAIN | 1→1 | 0.2→0.2 | 1→1 | 7→9 |
| 1 | 10 | PLAIN | 1→1 | 0.2→0.2 | 1→1 | 7→9 |
| 1 | 15 | PLAIN | 1→1 | 0.2→0.2 | 1→1 | 7→9 |
| 1 | 30 | PLAIN | 1→1 | 0.2→0.2 | 1→1 | 7→9 |
| 1 | 60 | PLAIN | 1→1 | 0.2→0.2 | 1→1 | 7→9 |
| 4 | 5 | PLAIN | 1→1 | 0.4→0.3 | 4→4 | 11→18 |
| 4 | 10 | PLAIN | 1→1 | 0.8→0.5 | 4→4 | 6→7 |
| 4 | 15 | PLAIN | 1→1 | 0.9→0.6 | 4→4 | 5→7 |
| 4 | 30 | PLAIN | 1→1 | 0.9→0.6 | 4→4 | 5→7 |
| 4 | 60 | PLAIN | 1→1 | 0.9→0.6 | 4→4 | 5→7 |
| 5 | 5 | PLAIN | 1→1 | 0.4→0.3 | 4→4 | 13→18 |
| 5 | 10 | PLAIN | 1→1 | 0.8→0.5 | 4→4 | 6→10 |
| 5 | 15 | PLAIN | 1→1 | 1.2→0.8 | 4→4 | 6→7 |
| 5 | 30 | PLAIN | 1→1 | 1.2→0.8 | 4→4 | 6→7 |
| 5 | 60 | PLAIN | 1→1 | 1.2→0.8 | 4→4 | 6→7 |
| 10 | 5 | PLAIN | 1→1 | 0.4→0.3 | 5→5 | 18→18 |
| 10 | 10 | PLAIN | 1→1 | 0.8→0.5 | 8→8 | 15→18 |
| 10 | 15 | PLAIN | 1→1 | 1.2→0.8 | 8→8 | 9→14 |
| 10 | 30 | PLAIN | 2→2 | 2.3→1.6 | 5→7 | 5→7 |
| 10 | 60 | PLAIN | 2→2 | 2.3→1.6 | 5→7 | 5→7 |
| 20 | 5 | PLAIN | 1→1 | 0.8→0.5 | 5→5 | 18→18 |
| 20 | 10 | PLAIN | 1→1 | 0.8→0.5 | 9→9 | 18→18 |
| 20 | 15 | PLAIN | 1→1 | 1.2→0.8 | 14→14 | 18→18 |
| 20 | 30 | PLAIN | 2→2 | 2.3→1.6 | 8→13 | 10→13 |
| 20 | 60 | PLAIN | 5→3 | 4.6→3.1 | 5→7 | 5→7 |
| 40 | 5 | PLAIN | 2→1 | 1.5→1.0 | 5→5 | 18→18 |
| 40 | 10 | PLAIN | 2→1 | 1.5→1.0 | 9→9 | 18→18 |
| 40 | 15 | PLAIN | 2→1 | 1.5→1.0 | 14→14 | 18→18 |
| 40 | 30 | PLAIN | 2→2 | 2.3→1.6 | 18→18 | 18→18 |
| 40 | 60 | PLAIN | 5→3 | 4.6→3.1 | 10→15 | 10→13 |
| 1 | 5 | MOUNTAIN | 1→1 | 0.2→0.2 | 1→1 | 7→9 |
| 1 | 10 | MOUNTAIN | 1→1 | 0.2→0.2 | 1→1 | 7→9 |
| 1 | 15 | MOUNTAIN | 1→1 | 0.2→0.2 | 1→1 | 7→9 |
| 1 | 30 | MOUNTAIN | 1→1 | 0.2→0.2 | 1→1 | 7→9 |
| 1 | 60 | MOUNTAIN | 1→1 | 0.2→0.2 | 1→1 | 7→9 |
| 4 | 5 | MOUNTAIN | 1→1 | 0.4→0.3 | 4→4 | 12→12 |
| 4 | 10 | MOUNTAIN | 1→1 | 0.8→0.5 | 4→4 | 6→10 |
| 4 | 15 | MOUNTAIN | 1→1 | 0.9→0.6 | 4→4 | 5→7 |
| 4 | 30 | MOUNTAIN | 1→1 | 0.9→0.6 | 4→4 | 5→7 |
| 4 | 60 | MOUNTAIN | 1→1 | 0.9→0.6 | 4→4 | 5→7 |
| 5 | 5 | MOUNTAIN | 1→1 | 0.4→0.3 | 4→4 | 12→12 |
| 5 | 10 | MOUNTAIN | 1→1 | 0.8→0.5 | 4→4 | 6→12 |
| 5 | 15 | MOUNTAIN | 1→1 | 1.2→0.8 | 4→4 | 6→7 |
| 5 | 30 | MOUNTAIN | 1→1 | 1.2→0.8 | 4→4 | 6→7 |
| 5 | 60 | MOUNTAIN | 1→1 | 1.2→0.8 | 4→4 | 6→7 |
| 10 | 5 | MOUNTAIN | 1→1 | 0.4→0.3 | 5→5 | 12→12 |
| 10 | 10 | MOUNTAIN | 1→1 | 0.8→0.5 | 8→8 | 12→12 |
| 10 | 15 | MOUNTAIN | 1→1 | 1.2→0.8 | 8→8 | 11→12 |
| 10 | 30 | MOUNTAIN | 2→2 | 2.3→1.6 | 5→7 | 5→7 |
| 10 | 60 | MOUNTAIN | 2→2 | 2.3→1.6 | 5→7 | 5→7 |
| 20 | 5 | MOUNTAIN | 1→1 | 0.8→0.5 | 5→5 | 12→12 |
| 20 | 10 | MOUNTAIN | 1→1 | 0.8→0.5 | 9→9 | 12→12 |
| 20 | 15 | MOUNTAIN | 1→1 | 1.2→0.8 | 12→12 | 12→12 |
| 20 | 30 | MOUNTAIN | 2→2 | 2.3→1.6 | 11→13 | 10→12 |
| 20 | 60 | MOUNTAIN | 5→3 | 4.6→3.1 | 5→7 | 5→7 |
| 40 | 5 | MOUNTAIN | 2→1 | 1.5→1.0 | 5→5 | 12→12 |
| 40 | 10 | MOUNTAIN | 2→1 | 1.5→1.0 | 9→9 | 12→12 |
| 40 | 15 | MOUNTAIN | 2→1 | 1.5→1.0 | 12→12 | 12→12 |
| 40 | 30 | MOUNTAIN | 2→2 | 2.3→1.6 | 14→14 | 12→12 |
| 40 | 60 | MOUNTAIN | 5→3 | 4.6→3.1 | 11→12 | 10→12 |

Fort zero-difference (defender round-1 loss identical at fort 20 vs 60): 1k = 50/60 cells (83.3%); 0.1k = 10/60 cells (16.7%).
Fort zero-difference (median rounds-to-end identical at fort 20 vs 60): 1k = 50/60 cells; 0.1k = 19/60 cells.

Per-defender-size fort zero-difference (round-1 defender loss, cells per defender = attackers × terrains = 10):

| def (k) | 1k zero-diff | 0.1k zero-diff | of |
|---:|---:|---:|---:|
| 1 | 10 | 10 | 10 |
| 4 | 10 | 0 | 10 |
| 5 | 10 | 0 | 10 |
| 10 | 10 | 0 | 10 |
| 20 | 8 | 0 | 10 |
| 40 | 2 | 0 | 10 |

## Table D — Attacker speed: atk=10k vs atk=30k (median rounds-to-end; Δ = rounds30 − rounds10, negative = 30k faster)

| def | terrain | fort | 1k Δrounds | 0.1k Δrounds | 1k rounds 10→30 | 0.1k rounds 10→30 |
|---:|---|---:|---:|---:|---|---|
| 1 | PLAIN | 20 | 0 | 0 | 1→1 | 7→7 |
| 1 | PLAIN | 60 | 0 | 0 | 1→1 | 9→9 |
| 4 | PLAIN | 20 | 0 | -1 | 4→4 | 6→5 |
| 4 | PLAIN | 60 | 0 | 0 | 4→4 | 7→7 |
| 5 | PLAIN | 20 | 0 | 0 | 4→4 | 6→6 |
| 5 | PLAIN | 60 | 0 | -3 | 4→4 | 10→7 |
| 10 | PLAIN | 20 | -3 | -10 | 8→5 | 15→5 |
| 10 | PLAIN | 60 | -1 | -11 | 8→7 | 18→7 |
| 20 | PLAIN | 20 | -1 | -8 | 9→8 | 18→10 |
| 20 | PLAIN | 60 | 4 | -5 | 9→13 | 18→13 |
| 40 | PLAIN | 20 | 9 | 0 | 9→18 | 18→18 |
| 40 | PLAIN | 60 | 9 | 0 | 9→18 | 18→18 |
| 1 | MOUNTAIN | 20 | 0 | 0 | 1→1 | 7→7 |
| 1 | MOUNTAIN | 60 | 0 | 0 | 1→1 | 9→9 |
| 4 | MOUNTAIN | 20 | 0 | -1 | 4→4 | 6→5 |
| 4 | MOUNTAIN | 60 | 0 | -3 | 4→4 | 10→7 |
| 5 | MOUNTAIN | 20 | 0 | 0 | 4→4 | 6→6 |
| 5 | MOUNTAIN | 60 | 0 | -5 | 4→4 | 12→7 |
| 10 | MOUNTAIN | 20 | -3 | -7 | 8→5 | 12→5 |
| 10 | MOUNTAIN | 60 | -1 | -5 | 8→7 | 12→7 |
| 20 | MOUNTAIN | 20 | 2 | -2 | 9→11 | 12→10 |
| 20 | MOUNTAIN | 60 | 4 | 0 | 9→13 | 12→12 |
| 40 | MOUNTAIN | 20 | 5 | 0 | 9→14 | 12→12 |
| 40 | MOUNTAIN | 60 | 5 | 0 | 9→14 | 12→12 |

Attacker-speed zero-difference (atk 30k no faster than atk 10k, median rounds equal): 1k = 12/24 cells; 0.1k = 12/24 cells.
Mean Δrounds (30k − 10k): 1k = 1.21; 0.1k = -2.54. Median Δrounds: 1k = 0; 0.1k = 0.

## Headline aggregates

- Cells (def×atk×terrain×fort = 120) where round-1 losses differ between modes: 120/120.
- Cells where median rounds-to-end differ between modes: 99/120.
- Cells with at least one unresolved (30-round capped) run: 1k = 0/120; 0.1k = 0/120.
