#!/usr/bin/env node
/**
 * Offline experiment: current integer `1k` battle attrition rounding vs candidate `0.1k` rounding.
 *
 * Mirrors, verbatim, the deterministic core of:
 *   - apps/web/src/utils/battleFormula.ts  (computeBaseBattle + checkMoraleCollapse)
 *   - apps/web/src/data/gameConfig.ts      (BATTLE section + FORT_CURVE_SEED + FAMINE_MIN_TROOP_LOSS_K)
 *   - apps/web/src/composables/useGameScheduler.ts (per-round order: base losses -> morale -> collapse -> zero-troops)
 *
 * The ONLY difference between the two modes is the loss rounding quantum inside computeBaseBattle:
 *   mode '1k'   (current):  Math.max(1,   Math.round(x))
 *   mode '0.1k' (candidate): Math.max(0.1, Math.round(x * 10) / 10)   // floor matches FAMINE_MIN_TROOP_LOSS_K = 0.1
 *
 * Loop semantics (no AI flavor shocks, no reinforcements, distanceFactor = 1.0):
 *   rounds 1..30; each round: base = computeBaseBattle(...);
 *   appliedLoss = min(currentTroops, max(minAttrition, baseLoss)) with minAttrition = 1 (1k) / 0.1 (0.1k);
 *   troops -= appliedLoss (floored at 0); morale += moraleDelta clamped to [0, 100];
 *   then checkMoraleCollapse({ battleId, turns: round, ... })  -- turns is incremented on the attack
 *   event before the collapse check in the real scheduler (stores/game.ts `bi.turns++`).
 *   End conditions, in scheduler order: collapse (defender checked first inside the helper),
 *   else defender zero, else attacker zero; otherwise the battle is unresolved at the 30-round cap.
 *
 * Pure ESM, zero dependencies. Run: node scripts/report-battle-rounding.mjs
 */

// ─── Constants mirrored from apps/web/src/data/gameConfig.ts (BATTLE + anchors) ───

const FORT_CURVE_SEED = 20
const FAMINE_MIN_TROOP_LOSS_K = 0.1
const BATTLE_MIN_ATTRITION_PER_ROUND = 1
const MORALE_MIN = 0
const MORALE_MAX = 100

const BATTLE = {
  baseRate: 0.08,
  moraleRef: 70,
  moraleFactorFloor: 0.7,
  moraleFactorCeil: 1.6,
  moraleDamagePer10pct: 3,
  fortMaxFactor: 2.0,
  terrainFactor: { mountain: 1.5, hill: 1.2, forest: 1.3, plain: 1.0 },
  ratioClamp: [0.5, 3.0],
  collapse: { enabled: true, threshold: 20, baseRate: 0.4 },
}

// ─── Mirror of battleFormula.ts ───

function moraleFactor(morale) {
  const r = BATTLE
  const raw = 1 + (r.moraleRef - morale) / 100
  return Math.min(r.moraleFactorCeil, Math.max(r.moraleFactorFloor, raw))
}

function moraleDeltaFromLoss(lossRate) {
  const steps = (Math.max(0, lossRate) * 100) / 10
  return -Math.round(steps * BATTLE.moraleDamagePer10pct)
}

/** The single experiment variable: loss rounding quantum. */
function roundLoss(x, mode) {
  return mode === '1k'
    ? Math.max(1, Math.round(x))
    : Math.max(FAMINE_MIN_TROOP_LOSS_K, Math.round(x * 10) / 10)
}

function computeBaseBattle(input, mode) {
  const r = BATTLE
  const df = input.distanceFactor ?? 1.0
  const effectiveAtk = input.atkForce * df
  const ratio = Math.min(
    r.ratioClamp[1],
    Math.max(r.ratioClamp[0], effectiveAtk / Math.max(input.defTroops, 1)),
  )
  const rawF =
    input.fort <= FORT_CURVE_SEED
      ? input.fort / 100
      : FORT_CURVE_SEED / 100 +
        (1 - FORT_CURVE_SEED / 100) * Math.sqrt((input.fort - FORT_CURVE_SEED) / (100 - FORT_CURVE_SEED))
  const fortF = 1 + rawF * (r.fortMaxFactor - 1)
  const terrainF = r.terrainFactor[(input.terrain ?? 'plain').toLowerCase()] ?? 1.0

  const atkLossRate = r.baseRate * terrainF * moraleFactor(input.atkMorale)
  const defLossRate = (r.baseRate * ratio) / fortF * moraleFactor(input.defMorale)

  const attackerLoss = roundLoss(input.atkForce * atkLossRate, mode)
  const defenderLoss = roundLoss(input.defTroops * defLossRate, mode)

  return {
    attackerLoss,
    defenderLoss,
    atkMoraleDelta: moraleDeltaFromLoss(attackerLoss / Math.max(input.atkForce, 1)),
    defMoraleDelta: moraleDeltaFromLoss(defenderLoss / Math.max(input.defTroops, 1)),
  }
}

function seededChance(seed) {
  let h = 2166136261
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return ((h >>> 0) % 1000) / 1000
}

function collapseRate(morale) {
  const c = BATTLE.collapse
  if (morale > c.threshold) return 0
  const t = 1 - morale / c.threshold
  return Math.min(1, c.baseRate + t * (1 - c.baseRate))
}

function checkMoraleCollapse({ battleId, turns, atkMorale, defMorale }) {
  const c = BATTLE.collapse
  if (!c.enabled) return null
  for (const [side, morale, salt] of [
    ['defender', defMorale, 'def'],
    ['attacker', atkMorale, 'atk'],
  ]) {
    const rate = collapseRate(morale)
    if (rate > 0 && seededChance(`${battleId}|${turns}|${salt}`) < rate) return side
  }
  return null
}

// ─── Experiment setup ───

const DEFENDERS = [1, 4, 5, 10, 20, 40]
const ATTACKERS = [5, 10, 15, 30, 60]
const TERRAINS = ['PLAIN', 'MOUNTAIN']
const FORTS = [20, 60]
const BATTLE_IDS = ['battle_1', 'battle_2', 'battle_9']
const MODES = ['1k', '0.1k']
const ATK_MORALE_0 = 70
const DEF_MORALE_0 = 55
const MAX_ROUNDS = 30

const clampMorale = (m) => Math.max(MORALE_MIN, Math.min(MORALE_MAX, m))
/** Kill binary FP noise: candidate losses/troops live on the 0.1k grid by construction. */
const snap01 = (v) => Math.round(v * 10) / 10

function simulateBattle({ battleId, def, atk, terrain, fort, mode }) {
  const minAttrition = mode === '1k' ? BATTLE_MIN_ATTRITION_PER_ROUND : FAMINE_MIN_TROOP_LOSS_K
  let atkForce = atk
  let defTroops = def
  let atkMorale = ATK_MORALE_0
  let defMorale = DEF_MORALE_0
  let firstRound = null
  let endReason = 'unresolved-30'
  let roundsToEnd = MAX_ROUNDS

  for (let round = 1; round <= MAX_ROUNDS; round++) {
    const base = computeBaseBattle(
      { atkForce, defTroops, atkMorale, defMorale, fort, terrain, distanceFactor: 1.0 },
      mode,
    )
    if (round === 1) {
      firstRound = {
        attackerLoss: base.attackerLoss,
        defenderLoss: base.defenderLoss,
        atkMoraleDelta: base.atkMoraleDelta,
        defMoraleDelta: base.defMoraleDelta,
      }
    }
    const atkLoss = Math.min(atkForce, Math.max(minAttrition, base.attackerLoss))
    const defLoss = Math.min(defTroops, Math.max(minAttrition, base.defenderLoss))
    atkForce = Math.max(0, mode === '0.1k' ? snap01(atkForce - atkLoss) : atkForce - atkLoss)
    defTroops = Math.max(0, mode === '0.1k' ? snap01(defTroops - defLoss) : defTroops - defLoss)
    atkMorale = clampMorale(atkMorale + base.atkMoraleDelta)
    defMorale = clampMorale(defMorale + base.defMoraleDelta)

    const collapse = checkMoraleCollapse({ battleId, turns: round, atkMorale, defMorale })
    if (collapse === 'defender') {
      endReason = 'collapse-defender'
      roundsToEnd = round
      break
    }
    if (collapse === 'attacker') {
      endReason = 'collapse-attacker'
      roundsToEnd = round
      break
    }
    if (defTroops <= 0) {
      endReason = 'defender-zero'
      roundsToEnd = round
      break
    }
    if (atkForce <= 0) {
      endReason = 'attacker-zero'
      roundsToEnd = round
      break
    }
  }

  return { firstRound, roundsToEnd, endReason, finalAtkForce: atkForce, finalDefTroops: defTroops, atkMorale, defMorale }
}

// ─── Sanity: mirror must reproduce the known vectors pinned in battleFormula.spec.ts ───

function assertEq(label, actual, expected) {
  if (actual !== expected) {
    console.error(`MIRROR CHECK FAILED: ${label}: got ${actual}, expected ${expected}`)
    process.exit(1)
  }
}
{
  const at = (fort, mode = '1k') =>
    computeBaseBattle({ atkForce: 1000, defTroops: 1000, atkMorale: 70, defMorale: 70, fort }, mode).defenderLoss
  assertEq('1k fort=0 defLoss (1000v1000)', at(0), 80)
  assertEq('1k fort=20 defLoss (1000v1000)', at(20), 67)
  assertEq('1k fort=40 defLoss (1000v1000)', at(40), 50)
  assertEq('1k fort=100 defLoss (1000v1000)', at(100), 40)
  assertEq('0.1k fort=20 defLoss (1000v1000)', at(20, '0.1k'), 66.7)
  assertEq('0.1k fort=100 defLoss (1000v1000)', at(100, '0.1k'), 40)
}

// ─── Run the grid ───

// results: key = `${mode}|${def}|${atk}|${terrain}|${fort}` -> array over BATTLE_IDS
const results = new Map()
for (const mode of MODES)
  for (const def of DEFENDERS)
    for (const atk of ATTACKERS)
      for (const terrain of TERRAINS)
        for (const fort of FORTS) {
          const runs = BATTLE_IDS.map((battleId) =>
            simulateBattle({ battleId, def, atk, terrain, fort, mode }),
          )
          results.set(`${mode}|${def}|${atk}|${terrain}|${fort}`, { mode, def, atk, terrain, fort, runs })
        }

const get = (mode, def, atk, terrain, fort) => results.get(`${mode}|${def}|${atk}|${terrain}|${fort}`)
const median = (xs) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]
const fmtK = (v, mode) => (mode === '1k' ? String(Math.round(v)) : v.toFixed(1))
const avg = (xs) => xs.reduce((s, x) => s + x, 0) / xs.length

function summarizeRuns(cell) {
  const rounds = cell.runs.map((r) => r.roundsToEnd)
  const reasons = {}
  for (const r of cell.runs) reasons[r.endReason] = (reasons[r.endReason] ?? 0) + 1
  return {
    medianRounds: median(rounds),
    minRounds: Math.min(...rounds),
    maxRounds: Math.max(...rounds),
    reasons,
    firstAtkLoss: cell.runs[0].firstRound.attackerLoss,
    firstDefLoss: cell.runs[0].firstRound.defenderLoss,
    avgFirstAtkLoss: avg(cell.runs.map((r) => r.firstRound.attackerLoss)),
    avgFirstDefLoss: avg(cell.runs.map((r) => r.firstRound.defenderLoss)),
  }
}

// ─── Report ───

const out = []
const line = (s = '') => out.push(s)

line('# Battle rounding experiment: 1k (current) vs 0.1k (candidate)')
line()
line('Mirror checks passed: 1k reproduces battleFormula.spec.ts vectors (1000v1000 defLoss fort0/20/40/100 = 80/67/50/40).')
line(`Grid: defender {${DEFENDERS.join(', ')}}k x attacker {${ATTACKERS.join(', ')}}k x terrain {${TERRAINS.join(', ')}} x fort {${FORTS.join(', ')}} x battleId {${BATTLE_IDS.join(', ')}} x mode {${MODES.join(', ')}} = ${results.size * BATTLE_IDS.length} simulations (30 rounds max, atk morale ${ATK_MORALE_0} / def morale ${DEF_MORALE_0}, distanceFactor 1.0, no AI flavor).`)
line('Note: round-1 base losses do not depend on battleId (the id only seeds collapse rolls), so the 3-id average equals the battle_1 exact value in Table A. Variation across ids appears only in rounds-to-end via collapse timing.')
line()

// Table A: single-round losses
line('## Table A — Round-1 losses (k), exact battle_1 (= 3-id average)')
line()
line('| def | atk | terrain | fort | 1k atkLoss | 0.1k atkLoss | 1k defLoss | 0.1k defLoss |')
line('|---:|---:|---|---:|---:|---:|---:|---:|')
for (const terrain of TERRAINS)
  for (const def of DEFENDERS)
    for (const atk of ATTACKERS)
      for (const fort of FORTS) {
        const c1 = summarizeRuns(get('1k', def, atk, terrain, fort))
        const c01 = summarizeRuns(get('0.1k', def, atk, terrain, fort))
        line(`| ${def} | ${atk} | ${terrain} | ${fort} | ${fmtK(c1.firstAtkLoss, '1k')} | ${fmtK(c01.firstAtkLoss, '0.1k')} | ${fmtK(c1.firstDefLoss, '1k')} | ${fmtK(c01.firstDefLoss, '0.1k')} |`)
      }
line()

// Table B: rounds to end
line('## Table B — Rounds to end: median [min..max] over 3 battleIds (30 = capped/unresolved)')
line()
line('| def | atk | terrain | fort | 1k median [range] | 0.1k median [range] | Δ median (0.1k−1k) | 1k end reasons | 0.1k end reasons |')
line('|---:|---:|---|---:|---|---|---:|---|---|')
for (const terrain of TERRAINS)
  for (const def of DEFENDERS)
    for (const atk of ATTACKERS)
      for (const fort of FORTS) {
        const c1 = summarizeRuns(get('1k', def, atk, terrain, fort))
        const c01 = summarizeRuns(get('0.1k', def, atk, terrain, fort))
        const fmtReasons = (r) =>
          Object.entries(r).map(([k, v]) => `${k}×${v}`).join(', ')
        line(`| ${def} | ${atk} | ${terrain} | ${fort} | ${c1.medianRounds} [${c1.minRounds}..${c1.maxRounds}] | ${c01.medianRounds} [${c01.minRounds}..${c01.maxRounds}] | ${c01.medianRounds - c1.medianRounds} | ${fmtReasons(c1.reasons)} | ${fmtReasons(c01.reasons)} |`)
      }
line()

// Table C: fort 20 vs 60 separation
line('## Table C — Fort separation: fort=20 vs fort=60 (zero-difference cells)')
line()
line('| def | atk | terrain | 1k defLoss f20→f60 | 0.1k defLoss f20→f60 | 1k rounds f20→f60 (median) | 0.1k rounds f20→f60 (median) |')
line('|---:|---:|---|---|---|---|---|')
let fortZeroLoss1k = 0
let fortZeroLoss01k = 0
let fortZeroRounds1k = 0
let fortZeroRounds01k = 0
const fortZeroLossByDef = new Map(DEFENDERS.map((d) => [d, { m1: 0, m01: 0, total: 0 }]))
for (const terrain of TERRAINS)
  for (const def of DEFENDERS)
    for (const atk of ATTACKERS) {
      const l1_20 = summarizeRuns(get('1k', def, atk, terrain, 20)).firstDefLoss
      const l1_60 = summarizeRuns(get('1k', def, atk, terrain, 60)).firstDefLoss
      const l01_20 = summarizeRuns(get('0.1k', def, atk, terrain, 20)).firstDefLoss
      const l01_60 = summarizeRuns(get('0.1k', def, atk, terrain, 60)).firstDefLoss
      const r1_20 = summarizeRuns(get('1k', def, atk, terrain, 20)).medianRounds
      const r1_60 = summarizeRuns(get('1k', def, atk, terrain, 60)).medianRounds
      const r01_20 = summarizeRuns(get('0.1k', def, atk, terrain, 20)).medianRounds
      const r01_60 = summarizeRuns(get('0.1k', def, atk, terrain, 60)).medianRounds
      if (l1_20 === l1_60) fortZeroLoss1k++
      if (l01_20 === l01_60) fortZeroLoss01k++
      if (r1_20 === r1_60) fortZeroRounds1k++
      if (r01_20 === r01_60) fortZeroRounds01k++
      const bucket = fortZeroLossByDef.get(def)
      bucket.total++
      if (l1_20 === l1_60) bucket.m1++
      if (l01_20 === l01_60) bucket.m01++
      line(`| ${def} | ${atk} | ${terrain} | ${fmtK(l1_20, '1k')}→${fmtK(l1_60, '1k')} | ${fmtK(l01_20, '0.1k')}→${fmtK(l01_60, '0.1k')} | ${r1_20}→${r1_60} | ${r01_20}→${r01_60} |`)
    }
line()
const fortCells = DEFENDERS.length * ATTACKERS.length * TERRAINS.length
line(`Fort zero-difference (defender round-1 loss identical at fort 20 vs 60): 1k = ${fortZeroLoss1k}/${fortCells} cells (${((fortZeroLoss1k / fortCells) * 100).toFixed(1)}%); 0.1k = ${fortZeroLoss01k}/${fortCells} cells (${((fortZeroLoss01k / fortCells) * 100).toFixed(1)}%).`)
line(`Fort zero-difference (median rounds-to-end identical at fort 20 vs 60): 1k = ${fortZeroRounds1k}/${fortCells} cells; 0.1k = ${fortZeroRounds01k}/${fortCells} cells.`)
line()
line('Per-defender-size fort zero-difference (round-1 defender loss, cells per defender = attackers × terrains = 10):')
line()
line('| def (k) | 1k zero-diff | 0.1k zero-diff | of |')
line('|---:|---:|---:|---:|')
for (const def of DEFENDERS) {
  const b = fortZeroLossByDef.get(def)
  line(`| ${def} | ${b.m1} | ${b.m01} | ${b.total} |`)
}
line()

// Table D: attacker 10k vs 30k speed
line('## Table D — Attacker speed: atk=10k vs atk=30k (median rounds-to-end; Δ = rounds30 − rounds10, negative = 30k faster)')
line()
line('| def | terrain | fort | 1k Δrounds | 0.1k Δrounds | 1k rounds 10→30 | 0.1k rounds 10→30 |')
line('|---:|---|---:|---:|---:|---|---|')
let speedZero1k = 0
let speedZero01k = 0
const deltas1k = []
const deltas01k = []
const speedCells = DEFENDERS.length * TERRAINS.length * FORTS.length
for (const terrain of TERRAINS)
  for (const def of DEFENDERS)
    for (const fort of FORTS) {
      const r1_10 = summarizeRuns(get('1k', def, 10, terrain, fort)).medianRounds
      const r1_30 = summarizeRuns(get('1k', def, 30, terrain, fort)).medianRounds
      const r01_10 = summarizeRuns(get('0.1k', def, 10, terrain, fort)).medianRounds
      const r01_30 = summarizeRuns(get('0.1k', def, 30, terrain, fort)).medianRounds
      const d1 = r1_30 - r1_10
      const d01 = r01_30 - r01_10
      if (d1 === 0) speedZero1k++
      if (d01 === 0) speedZero01k++
      deltas1k.push(d1)
      deltas01k.push(d01)
      line(`| ${def} | ${terrain} | ${fort} | ${d1} | ${d01} | ${r1_10}→${r1_30} | ${r01_10}→${r01_30} |`)
    }
line()
line(`Attacker-speed zero-difference (atk 30k no faster than atk 10k, median rounds equal): 1k = ${speedZero1k}/${speedCells} cells; 0.1k = ${speedZero01k}/${speedCells} cells.`)
line(`Mean Δrounds (30k − 10k): 1k = ${(avg(deltas1k)).toFixed(2)}; 0.1k = ${(avg(deltas01k)).toFixed(2)}. Median Δrounds: 1k = ${median(deltas1k)}; 0.1k = ${median(deltas01k)}.`)
line()

// Headline aggregates
line('## Headline aggregates')
line()
{
  // How often do the modes disagree at all on round-1 losses / rounds?
  let lossDiffCells = 0
  let roundsDiffCells = 0
  let totalCells = 0
  let unresolved1k = 0
  let unresolved01k = 0
  for (const def of DEFENDERS)
    for (const atk of ATTACKERS)
      for (const terrain of TERRAINS)
        for (const fort of FORTS) {
          totalCells++
          const c1 = summarizeRuns(get('1k', def, atk, terrain, fort))
          const c01 = summarizeRuns(get('0.1k', def, atk, terrain, fort))
          if (c1.firstAtkLoss !== c01.firstAtkLoss || c1.firstDefLoss !== c01.firstDefLoss) lossDiffCells++
          if (c1.medianRounds !== c01.medianRounds) roundsDiffCells++
          if (c1.reasons['unresolved-30']) unresolved1k++
          if (c01.reasons['unresolved-30']) unresolved01k++
        }
  line(`- Cells (def×atk×terrain×fort = ${totalCells}) where round-1 losses differ between modes: ${lossDiffCells}/${totalCells}.`)
  line(`- Cells where median rounds-to-end differ between modes: ${roundsDiffCells}/${totalCells}.`)
  line(`- Cells with at least one unresolved (30-round capped) run: 1k = ${unresolved1k}/${totalCells}; 0.1k = ${unresolved01k}/${totalCells}.`)
}

console.log(out.join('\n'))
