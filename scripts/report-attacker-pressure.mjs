#!/usr/bin/env node
/**
 * Offline controlled experiment: attacker-attrition "defender pressure" term (Option B).
 *
 * Mirrors, verbatim, the deterministic core of:
 *   - apps/web/src/utils/battleFormula.ts  (computeBaseBattle + checkMoraleCollapse)
 *   - apps/web/src/data/gameConfig.ts      (BATTLE section + FORT_CURVE_SEED)
 *   - apps/web/src/composables/useGameScheduler.ts (per-round order: base losses -> morale -> collapse -> zero-troops)
 *
 * The ONLY variable is alpha (BATTLE.attackerPressureFactor):
 *   attackerLossRate = baseRate x terrainF x moraleFactor(atkMorale) x (1 + alpha x min(cap, defEff / atkEff))
 *   defEff = defTroops * fortF          (defender effective strength: numbers x fortification)
 *   atkEff = atkForce * distanceFactor (attacker effective strength: numbers x expedition decay)
 *   alpha = 0 reproduces the previous formula bit for bit.
 *
 * Loop semantics (no AI flavor shocks, no reinforcements):
 *   rounds 1..30; each round: base = computeBaseBattle(...);
 *   appliedLoss = min(currentTroops, max(BATTLE_MIN_ATTRITION_PER_ROUND, baseLoss));
 *   troops -= appliedLoss (floored at 0, 0.1k grid); morale += moraleDelta clamped to [0, 100];
 *   then checkMoraleCollapse({ battleId, turns: round, ... }) -- turns is incremented on the
 *   attack event before the collapse check in the real scheduler (stores/game.ts `bi.turns++`).
 *   End conditions, in scheduler order: collapse (defender checked first inside the helper),
 *   else defender zero, else attacker zero; otherwise the battle is unresolved at the 30-round cap.
 *
 * Pure ESM, zero dependencies. Run: node scripts/report-attacker-pressure.mjs
 */

// ─── Constants mirrored from apps/web/src/data/gameConfig.ts (BATTLE + anchors) ───

const FORT_CURVE_SEED = 20
const BATTLE_MIN_ATTRITION_PER_ROUND = 0.1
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
  // The experiment variable (production default is 0.15 / 3).
  attackerPressureFactor: 0.15,
  attackerPressureCap: 3,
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

const roundLoss = (x) => Math.round(x * 10) / 10

function fortFactor(fort) {
  const rawF =
    fort <= FORT_CURVE_SEED
      ? fort / 100
      : FORT_CURVE_SEED / 100 +
        (1 - FORT_CURVE_SEED / 100) * Math.sqrt((fort - FORT_CURVE_SEED) / (100 - FORT_CURVE_SEED))
  return 1 + rawF * (BATTLE.fortMaxFactor - 1)
}

function computeBaseBattle(input, alpha = BATTLE.attackerPressureFactor) {
  const r = BATTLE
  const df = input.distanceFactor ?? 1.0
  const effectiveAtk = input.atkForce * df
  const ratio = Math.min(
    r.ratioClamp[1],
    Math.max(r.ratioClamp[0], effectiveAtk / Math.max(input.defTroops, 1)),
  )
  const fortF = fortFactor(input.fort)
  const terrainF = r.terrainFactor[(input.terrain ?? 'plain').toLowerCase()] ?? 1.0

  // Defender pressure term (Option B): the attacker pays for how strong the defender is.
  const pressureRatio = Math.min(
    r.attackerPressureCap,
    (input.defTroops * fortF) / Math.max(effectiveAtk, 1),
  )
  const pressureF = 1 + alpha * pressureRatio

  const atkLossRate = r.baseRate * terrainF * moraleFactor(input.atkMorale) * pressureF
  const defLossRate = (r.baseRate * ratio) / fortF * moraleFactor(input.defMorale)

  const attackerLoss = Math.max(BATTLE_MIN_ATTRITION_PER_ROUND, roundLoss(input.atkForce * atkLossRate))
  const defenderLoss = Math.max(BATTLE_MIN_ATTRITION_PER_ROUND, roundLoss(input.defTroops * defLossRate))

  return {
    attackerLoss,
    defenderLoss,
    atkMoraleDelta: moraleDeltaFromLoss(attackerLoss / Math.max(input.atkForce, 1)),
    // 工事同样庇护守方士气：同一 fortF 缩放守方士气损失（与 battleFormula.ts 一致）。
    defMoraleDelta: moraleDeltaFromLoss((defenderLoss / Math.max(input.defTroops, 1)) / fortF),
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

const ALPHAS = [0, 0.1, 0.15, 0.2, 0.25]
const ATTACKERS = [6, 15, 30, 60]
const DEFENDERS = [1, 5, 10, 20, 40]
const FORTS = [20, 60, 100]
const TERRAINS = ['PLAIN', 'MOUNTAIN']
/** 士气组合：均衡 / 低士气攻方（无整军硬攻）/ 高士气攻方（整军后）/ 低士气守方（守军刚被击溃） */
const MORALE_SETS = [
  { id: 'M1', atk: 70, def: 55 },
  { id: 'M2', atk: 42, def: 57 },
  { id: 'M3', atk: 90, def: 70 },
  { id: 'M4', atk: 70, def: 35 },
]
const BATTLE_IDS = ['battle_1', 'battle_2', 'battle_9']
const MAX_ROUNDS = 30

const clampMorale = (m) => Math.max(MORALE_MIN, Math.min(MORALE_MAX, m))
/** Kill binary FP noise: losses/troops live on the 0.1k grid by construction. */
const snap01 = (v) => Math.round(v * 10) / 10

function simulateBattle({ battleId, def, atk, terrain, fort, atkMorale0, defMorale0, alpha }) {
  let atkForce = atk
  let defTroops = def
  let atkMorale = atkMorale0
  let defMorale = defMorale0
  let endReason = 'unresolved-30'
  let roundsToEnd = MAX_ROUNDS
  let attackerLossTotal = 0
  let defenderLossTotal = 0

  for (let round = 1; round <= MAX_ROUNDS; round++) {
    const base = computeBaseBattle(
      { atkForce, defTroops, atkMorale, defMorale, fort, terrain, distanceFactor: 1.0 },
      alpha,
    )
    const atkLoss = Math.min(atkForce, Math.max(BATTLE_MIN_ATTRITION_PER_ROUND, base.attackerLoss))
    const defLoss = Math.min(defTroops, Math.max(BATTLE_MIN_ATTRITION_PER_ROUND, base.defenderLoss))
    attackerLossTotal = snap01(attackerLossTotal + atkLoss)
    defenderLossTotal = snap01(defenderLossTotal + defLoss)
    atkForce = Math.max(0, snap01(atkForce - atkLoss))
    defTroops = Math.max(0, snap01(defTroops - defLoss))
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

  return {
    roundsToEnd,
    endReason,
    attackerWon: endReason === 'collapse-defender' || endReason === 'defender-zero',
    attackerLossTotal,
    defenderLossTotal,
    finalAtkForce: atkForce,
    finalDefTroops: defTroops,
    atkMorale,
    defMorale,
  }
}

// ─── Sanity: mirror must reproduce the vectors pinned in battleFormula.spec.ts ───

function assertEq(label, actual, expected) {
  if (actual !== expected) {
    console.error(`MIRROR CHECK FAILED: ${label}: got ${actual}, expected ${expected}`)
    process.exit(1)
  }
}
{
  const atk = (args, alpha) =>
    computeBaseBattle({ atkMorale: 70, defMorale: 70, terrain: 'PLAIN', ...args }, alpha).attackerLoss

  // alpha = 0 -> previous formula, bit for bit (spec: α=0 与旧公式逐位一致)
  assertEq('alpha=0 1000v1000 fort20 MOUNTAIN atkLoss', atk({ atkForce: 1000, defTroops: 1000, fort: 20, terrain: 'MOUNTAIN' }, 0), 120)
  assertEq('alpha=0 60k v 1k fort20 atkLoss', atk({ atkForce: 60000, defTroops: 1000, fort: 20 }, 0), 4800)
  // parity at fort 20 -> x1.18 (spec: 兵力相当 + 工事 20 约 ×1.18)
  assertEq('0.15 1000v1000 fort20 atkLoss', atk({ atkForce: 1000, defTroops: 1000, fort: 20 }), 94.4)
  assertEq('0.15 1000v1000 fort0 atkLoss', atk({ atkForce: 1000, defTroops: 1000, fort: 0 }), 92)
  // 3x defenders -> capped x1.45 (spec: 攻 3 倍守军触顶 ×1.45)
  assertEq('0.15 1000v3000 fort0 atkLoss', atk({ atkForce: 1000, defTroops: 3000, fort: 0 }), 116)
  assertEq('0.15 1000v6000 fort0 atkLoss (cap)', atk({ atkForce: 1000, defTroops: 6000, fort: 0 }), 116)
  // small garrison -> negligible (spec: 打 1k 小守军几乎无影响)
  assertEq('0.15 60k v 1k fort20 atkLoss', atk({ atkForce: 60000, defTroops: 1000, fort: 20 }), 4814.4)
  // unchanged defender side
  assertEq(
    '0.15 1000v1000 fort20 defLoss',
    computeBaseBattle({ atkForce: 1000, defTroops: 1000, atkMorale: 70, defMorale: 70, fort: 20 }).defenderLoss,
    66.7,
  )
}

// ─── Run the grid ───

const results = new Map() // key: alpha|def|atk|terrain|fort|moraleSet -> runs[] (3 battleIds)
for (const alpha of ALPHAS)
  for (const ms of MORALE_SETS)
    for (const def of DEFENDERS)
      for (const atk of ATTACKERS)
        for (const terrain of TERRAINS)
          for (const fort of FORTS) {
            const runs = BATTLE_IDS.map((battleId) =>
              simulateBattle({
                battleId, def, atk, terrain, fort,
                atkMorale0: ms.atk, defMorale0: ms.def, alpha,
              }),
            )
            results.set(`${alpha}|${def}|${atk}|${terrain}|${fort}|${ms.id}`, { alpha, ms, def, atk, terrain, fort, runs })
          }

const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b)
  const mid = Math.floor(s.length / 2)
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2
}
const avg = (xs) => xs.reduce((s, x) => s + x, 0) / xs.length
const fmt = (v, d = 1) => Number.isInteger(v) ? String(v) : v.toFixed(d)

const cells = [...results.values()]
const cellKey = (c) => `${c.def}|${c.atk}|${c.terrain}|${c.fort}|${c.ms.id}`
const byAlpha = new Map(ALPHAS.map((a) => [a, new Map(cells.filter((c) => c.alpha === a).map((c) => [cellKey(c), c]))]))

function summarize(alpha) {
  const list = cells.filter((c) => c.alpha === alpha)
  const runs = list.flatMap((c) => c.runs)
  const wins = runs.filter((r) => r.attackerWon).length
  return {
    sims: runs.length,
    medianRounds: median(runs.map((r) => r.roundsToEnd)),
    meanRounds: avg(runs.map((r) => r.roundsToEnd)),
    winRate: wins / runs.length,
    meanAtkLoss: avg(runs.map((r) => r.attackerLossTotal)),
    medianAtkLoss: median(runs.map((r) => r.attackerLossTotal)),
    unresolved: runs.filter((r) => r.endReason === 'unresolved-30').length,
  }
}

function flipsVsBase(alpha) {
  const baseMap = byAlpha.get(0)
  let flips = 0
  let total = 0
  for (const [key, c] of byAlpha.get(alpha)) {
    const b = baseMap.get(key)
    for (let i = 0; i < c.runs.length; i++) {
      total++
      if (c.runs[i].attackerWon !== b.runs[i].attackerWon) flips++
    }
  }
  return { flips, total }
}

function lossDeltaVsBase(alpha) {
  const baseMap = byAlpha.get(0)
  const rel = []
  for (const [key, c] of byAlpha.get(alpha)) {
    const b = baseMap.get(key)
    for (let i = 0; i < c.runs.length; i++) {
      const base = b.runs[i].attackerLossTotal
      rel.push(base > 0 ? (c.runs[i].attackerLossTotal - base) / base : 0)
    }
  }
  return { mean: avg(rel), median: median(rel) }
}

// ─── Report ───

const out = []
const line = (s = '') => out.push(s)

line('# Battle attacker-pressure experiment (Option B): alpha sweep')
line()
line('Mirror checks passed: alpha=0 reproduces the previous formula (1000v1000 fort20 MOUNTAIN atkLoss 120;')
line('60k v 1k fort20 atkLoss 4800), alpha=0.15 reproduces the pinned spec vectors (94.4 / 92 / 116 capped / 4814.4),')
line('and the defender side is untouched (1000v1000 fort20 defLoss 66.7).')
line()
line(`Grid: attacker {${ATTACKERS.join(', ')}}k x defender {${DEFENDERS.join(', ')}}k x fort {${FORTS.join(', ')}} x terrain {${TERRAINS.join(', ')}}`)
line(`      x morale {${MORALE_SETS.map((m) => `${m.id} ${m.atk}/${m.def}`).join(', ')}} x battleId {${BATTLE_IDS.join(', ')}}`)
line(`      x alpha {${ALPHAS.join(', ')}} = ${cells.length * BATTLE_IDS.length} simulations (30 rounds max, distanceFactor 1.0, no AI flavor, no reinforcement).`)
line('Win = the defender collapses or reaches zero troops; anything else counts as a defender win (including the 30-round cap).')
line()

// Table 0: the multiplier mapping itself
line('## Table 0 — Pressure multiplier mapping: 1 + alpha x min(cap, defEff/atkEff)')
line()
line('| defEff/atkEff | ' + ALPHAS.map((a) => `alpha=${a}`).join(' | ') + ' |')
line('|---:|' + ALPHAS.map(() => '---:').join('|') + '|')
for (const r of [0.02, 0.2, 0.5, 1, 1.2, 1.5, 2, 3, 5]) {
  const ratio = Math.min(BATTLE.attackerPressureCap, r)
  line(`| ${r} | ${ALPHAS.map((a) => `x${(1 + a * ratio).toFixed(3)}`).join(' | ')} |`)
}
line()
line('Examples: equal strengths on a fort-20 city = defEff/atkEff 1.2 -> x1.18 at alpha=0.15; three times the defenders')
line('effective strength = 3 -> x1.45 and capped (more defenders no longer add cost); 60k attacking a fort-20 1k garrison')
line('= 1.2/60 = 0.02 -> x1.003, i.e. sweeping small garrisons feels exactly as before.')
line()

// Table 1: headline aggregates per alpha
line('## Table 1 — Headline aggregates per alpha (all cells)')
line()
line('| alpha | median rounds | mean rounds | attacker win rate | winner flips vs alpha=0 | mean attacker losses (k) | median attacker losses (k) | 30-round caps |')
line('|---:|---:|---:|---:|---:|---:|---:|---:|')
for (const alpha of ALPHAS) {
  const s = summarize(alpha)
  const f = alpha === 0 ? { flips: 0, total: s.sims } : flipsVsBase(alpha)
  line(`| ${alpha} | ${fmt(s.medianRounds)} | ${s.meanRounds.toFixed(2)} | ${(s.winRate * 100).toFixed(1)}% | ${f.flips}/${f.total} | ${s.meanAtkLoss.toFixed(1)} | ${fmt(s.medianAtkLoss)} | ${s.unresolved} |`)
}
line()

// Table 2: attacker-loss inflation by defender size and fort (first round, alpha=0 vs 0.15)
line('## Table 2 — Attacker round-1 loss inflation, alpha=0 vs 0.15 (attacker 15k, morale 70/55, PLAIN)')
line()
line('| defender (k) | fort | alpha=0 atkLoss | alpha=0.15 atkLoss | x factor | alpha=0.15 defLoss (k) |')
line('|---:|---:|---:|---:|---:|---:|')
for (const def of DEFENDERS)
  for (const fort of FORTS) {
    const input = { atkForce: 15, defTroops: def, atkMorale: 70, defMorale: 55, fort, terrain: 'PLAIN' }
    const b0 = computeBaseBattle(input, 0)
    const b15 = computeBaseBattle(input, 0.15)
    line(`| ${def} | ${fort} | ${fmt(b0.attackerLoss)} | ${fmt(b15.attackerLoss)} | x${(b15.attackerLoss / b0.attackerLoss).toFixed(3)} | ${fmt(b15.defenderLoss)} |`)
  }
line()

// Table 3: per-cell comparison alpha=0 vs 0.15 (median rounds over battleIds, win rate)
line('## Table 3 — Per-cell outcome, alpha=0 vs 0.15 (median rounds over 3 battleIds)')
line()
line('| atk (k) | def (k) | fort | terrain | morale | rounds (a=0) | rounds (a=0.15) | d rounds | attacker wins (a=0) | attacker wins (a=0.15) |')
line('|---:|---:|---:|---|---|---:|---:|---:|---:|---:|')
for (const ms of MORALE_SETS)
  for (const def of DEFENDERS)
    for (const atk of ATTACKERS)
      for (const terrain of TERRAINS)
        for (const fort of FORTS) {
          const key = `${def}|${atk}|${terrain}|${fort}|${ms.id}`
          const c0 = byAlpha.get(0).get(key)
          const c15 = byAlpha.get(0.15).get(key)
          const r0 = median(c0.runs.map((r) => r.roundsToEnd))
          const r15 = median(c15.runs.map((r) => r.roundsToEnd))
          const w0 = c0.runs.filter((r) => r.attackerWon).length
          const w15 = c15.runs.filter((r) => r.attackerWon).length
          line(`| ${atk} | ${def} | ${fort} | ${terrain} | ${ms.id} | ${fmt(r0)} | ${fmt(r15)} | ${fmt(r15 - r0)} | ${w0}/${c0.runs.length} | ${w15}/${c15.runs.length} |`)
        }
line()

// Table 4: sensitivity by defender size bucket
line('## Table 4 — Winner flips vs alpha=0, bucketed by defender size (runs = 4 atk x 2 terrain x 3 fort x 4 morale x 3 battleId = 288)')
line()
line('| defender (k) | ' + ALPHAS.filter((a) => a !== 0).map((a) => `alpha=${a} flips`).join(' | ') + ' |')
line('|---:|' + ALPHAS.filter((a) => a !== 0).map(() => '---:').join('|') + '|')
for (const def of DEFENDERS) {
  const row = []
  for (const alpha of ALPHAS.filter((a) => a !== 0)) {
    let flips = 0
    let total = 0
    for (const [key, c] of byAlpha.get(alpha)) {
      if (c.def !== def) continue
      const b = byAlpha.get(0).get(key)
      for (let i = 0; i < c.runs.length; i++) {
        total++
        if (c.runs[i].attackerWon !== b.runs[i].attackerWon) flips++
      }
    }
    row.push(`${flips}/${total}`)
  }
  line(`| ${def} | ${row.join(' | ')} |`)
}
line()

// Table 4b: flip direction
line('## Table 4b — Flip direction vs alpha=0 (which side gained the win)')
line()
line('| alpha | attacker win lost | attacker win gained | net attacker wins |')
line('|---:|---:|---:|---:|')
for (const alpha of ALPHAS.filter((a) => a !== 0)) {
  let lost = 0
  let gained = 0
  for (const [key, c] of byAlpha.get(alpha)) {
    const b = byAlpha.get(0).get(key)
    for (let i = 0; i < c.runs.length; i++) {
      if (b.runs[i].attackerWon && !c.runs[i].attackerWon) lost++
      if (!b.runs[i].attackerWon && c.runs[i].attackerWon) gained++
    }
  }
  line(`| ${alpha} | ${lost} | ${gained} | ${gained - lost} |`)
}
line()

// Table 4c: flips bucketed by defender/attacker strength ratio
line('## Table 4c — Winner flips vs alpha=0, bucketed by defender/attacker troop ratio (where does the new cost land?)')
line()
const RATIO_BUCKETS = [
  { id: 'def/atk < 0.5 (sweep a small garrison)', test: (r) => r < 0.5 },
  { id: '0.5 <= def/atk < 1 (attacker has the numbers)', test: (r) => r >= 0.5 && r < 1 },
  { id: '1 <= def/atk < 2 (rough parity)', test: (r) => r >= 1 && r < 2 },
  { id: '2 <= def/atk < 3 (attacker is outnumbered)', test: (r) => r >= 2 && r < 3 },
  { id: 'def/atk >= 3 (eggs against a rock)', test: (r) => r >= 3 },
]
line('| def/atk bucket | runs | ' + ALPHAS.filter((a) => a !== 0).map((a) => `alpha=${a} flips`).join(' | ') + ' |')
line('|---|---:|' + ALPHAS.filter((a) => a !== 0).map(() => '---:').join('|') + '|')
for (const bucket of RATIO_BUCKETS) {
  const row = []
  let runsInBucket = 0
  for (const alpha of ALPHAS.filter((a) => a !== 0)) {
    let flips = 0
    let total = 0
    for (const [key, c] of byAlpha.get(alpha)) {
      if (!bucket.test(c.def / c.atk)) continue
      const b = byAlpha.get(0).get(key)
      for (let i = 0; i < c.runs.length; i++) {
        total++
        if (c.runs[i].attackerWon !== b.runs[i].attackerWon) flips++
      }
    }
    runsInBucket = total
    row.push(`${flips}/${total}`)
  }
  line(`| ${bucket.id} | ${runsInBucket} | ${row.join(' | ')} |`)
}
line()

// Table 5: attacker-loss inflation summary per alpha
line('## Table 5 — Attacker cumulative losses vs alpha=0 (relative change per simulated battle)')
line()
line('| alpha | mean delta | median delta | min delta | max delta |')
line('|---:|---:|---:|---:|---:|')
for (const alpha of ALPHAS) {
  if (alpha === 0) {
    line('| 0 | 0.0% | 0.0% | 0.0% | 0.0% |')
    continue
  }
  const baseMap = byAlpha.get(0)
  const rel = []
  for (const [key, c] of byAlpha.get(alpha)) {
    const b = baseMap.get(key)
    for (let i = 0; i < c.runs.length; i++) {
      const base = b.runs[i].attackerLossTotal
      if (base > 0) rel.push((c.runs[i].attackerLossTotal - base) / base)
    }
  }
  line(`| ${alpha} | ${(avg(rel) * 100).toFixed(1)}% | ${(median(rel) * 100).toFixed(1)}% | ${(Math.min(...rel) * 100).toFixed(1)}% | ${(Math.max(...rel) * 100).toFixed(1)}% |`)
}
line()

// Table 6: the "charging a fortified garrison" decision — 6k/15k attacking a strong defender
line('## Table 6 — Does "charging a strong garrison" get punished? (attacker 6k, morale 70/55)')
line()
line('| defender (k) | fort | alpha=0 rounds | alpha=0.15 rounds | alpha=0 outcome | alpha=0.15 outcome | alpha=0 atk losses | alpha=0.15 atk losses |')
line('|---:|---:|---:|---:|---|---|---:|---:|')
for (const def of DEFENDERS)
  for (const fort of FORTS) {
    const key = `${def}|6|PLAIN|${fort}|M1`
    const c0 = byAlpha.get(0).get(key)
    const c15 = byAlpha.get(0.15).get(key)
    const outcome = (runs) => {
      const reasons = {}
      for (const r of runs) reasons[r.endReason] = (reasons[r.endReason] ?? 0) + 1
      return Object.entries(reasons).map(([k, v]) => `${k}x${v}`).join(', ')
    }
    line(`| ${def} | ${fort} | ${fmt(median(c0.runs.map((r) => r.roundsToEnd)))} | ${fmt(median(c15.runs.map((r) => r.roundsToEnd)))} | ${outcome(c0.runs)} | ${outcome(c15.runs)} | ${fmt(avg(c0.runs.map((r) => r.attackerLossTotal)))} | ${fmt(avg(c15.runs.map((r) => r.attackerLossTotal)))} |`)
  }
line()

// Aggregate helper used by the doc's conclusion section.
{
  const s0 = summarize(0)
  const s15 = summarize(0.15)
  line('## Headline deltas (alpha=0.15 vs alpha=0)')
  line()
  line(`- Mean rounds to end: ${s0.meanRounds.toFixed(2)} -> ${s15.meanRounds.toFixed(2)} (median ${fmt(s0.medianRounds)} -> ${fmt(s15.medianRounds)}).`)
  line(`- Attacker win rate: ${(s0.winRate * 100).toFixed(1)}% -> ${(s15.winRate * 100).toFixed(1)}%.`)
  const f = flipsVsBase(0.15)
  line(`- Winner flips: ${f.flips}/${f.total} simulated battles (${((f.flips / f.total) * 100).toFixed(1)}%).`)
  const ld = lossDeltaVsBase(0.15)
  line(`- Attacker cumulative losses: mean ${(ld.mean * 100).toFixed(1)}% higher, median ${(ld.median * 100).toFixed(1)}% higher.`)
  line(`- 30-round caps: ${s0.unresolved} -> ${s15.unresolved}.`)
}

console.log(out.join('\n'))
