/**
 * Env-guarded real-engine gameplay audit (E2/E3/E4 + 12-faction goal sanity).
 *
 * Not part of the normal suite: every case is skipped unless MAPWAR_SIM_AUDIT=1.
 * Uses the real store/reducers, real executeOrder + checkLiveOrder guard,
 * real scheduler settlement and real 0.1k battle formula. AI flavor is stubbed
 * (the layer is deliberately disabled in every experiment), no network calls.
 *
 * Run:
 *   MAPWAR_SIM_AUDIT=1 vitest run tests/gameplaySimAudit.spec.ts --pool=threads --maxWorkers=1 --testTimeout=120000
 */
import { describe, it, expect, vi } from 'vitest'
import { mkdirSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { createPinia, setActivePinia } from 'pinia'
import { useGameStore } from '@/stores/game'
import { useGameScheduler } from '@/composables/useGameScheduler'
import { Owner, OWNER_LABELS } from '@/data/owners'
import { buildEconomicTickEvent } from '@/utils/economicTick'
import { evaluateFactionGoals } from '@/utils/factionGoals'
import { detectHegemon } from '@/utils/hegemonBalance'
import { checkLiveOrder } from '@/utils/gameplayRules'
import { executeOrder, init, resetBattleRuntime, type GameOrder } from '@/utils/gameOrders'
import { ruleDecideFaction, decideRuleMinorFactions, type RuleDecision } from '@/utils/ruleAi'
import { SOUTHWEST_SCENARIO, BRIDGEHEAD_GB, REAR_GB } from '@/utils/scenarioObjective'
import { nextTurnDate } from '@/utils/turnDate'
import { CITY_CONNECTION_NODES } from '@/utils/campaignRoutes'
import { clearLocations, registerLocations } from '@/utils/locationResolver'

vi.mock('@/utils/troopAnimation', () => ({
  playArcAnimation: vi.fn<() => Promise<void>>().mockResolvedValue(undefined),
  playScoutAnimation: vi.fn<() => Promise<void>>().mockResolvedValue(undefined),
  startBattleAnimation: vi.fn<() => { graphics: object; stop: () => void }>(() => ({
    graphics: {},
    stop: () => {},
  })),
  playCaptureAnimation: vi.fn<() => Promise<void>>().mockResolvedValue(undefined),
  playDevelopAnimation: vi.fn<() => Promise<void>>().mockResolvedValue(undefined),
}))
vi.mock('@/utils/ai', () => ({
  flavorBattles: vi.fn<() => Promise<object>>().mockResolvedValue({}),
}))
vi.mock('@/composables/useToast', () => ({ useToast: () => ({ push: vi.fn<() => void>() }) }))

const ACTIVE_12 = [
  Owner.KMT,
  Owner.CCP,
  Owner.JPN,
  Owner.NEA,
  Owner.SHX,
  Owner.GXC,
  Owner.SCC,
  Owner.MA,
  Owner.XJ,
  Owner.TIB,
  Owner.YUN,
  Owner.GUI,
] as const

const round1 = (n: number) => Math.round(n * 10) / 10
const pct = (n: number, d: number) => (d ? Math.round((n / d) * 1000) / 10 : 0)
const label = (f: Owner) => OWNER_LABELS[f] ?? f

function bootWorld() {
  setActivePinia(createPinia())
  const store = useGameStore()
  store.initWorld()
  resetBattleRuntime()
  init({} as never, undefined as never, {} as never)
  clearLocations()
  registerLocations(
    Object.entries(CITY_CONNECTION_NODES).map(([gb, node]) => ({
      type: 'Feature' as const,
      properties: { gb, name: store.cities[gb]!.name },
      geometry: { type: 'Point' as const, coordinates: [node.lng, node.lat] },
    })),
    'gb',
  )
  const scheduler = useGameScheduler()
  scheduler.queue.value = []
  scheduler.status.value = 'idle'
  return { store, scheduler }
}

type Rejection = { scope: string; turn: number; faction: Owner; order: string; reason: string }

/** Guard + execute one trusted faction order; every rejection is recorded, never silently dropped. */
async function runOrder(
  order: GameOrder,
  faction: Owner,
  turn: number,
  scope: string,
  rejections: Rejection[],
): Promise<{ ok: boolean; silver: number; food: number }> {
  const guard = checkLiveOrder(order, { actor: faction, authority: 'faction' })
  if (!guard.ok) {
    rejections.push({ scope, turn, faction, order: order.order, reason: guard.reason ?? 'guard rejected' })
    return { ok: false, silver: 0, food: 0 }
  }
  const result = await executeOrder(order, {
    actor: faction,
    authority: 'faction',
    presentation: 'fast',
  })
  if (!result.ok) {
    rejections.push({
      scope,
      turn,
      faction,
      order: order.order,
      reason: result.reason ?? 'executeOrder rejected',
    })
    return { ok: false, silver: 0, food: 0 }
  }
  return { ok: true, silver: result.cost?.silver ?? 0, food: result.cost?.food ?? 0 }
}

/** 0.1k grid audit over every mutable city/battle/ticket number. */
function scanFloatDrift(turn: number, store: ReturnType<typeof useGameStore>) {
  const offGrid: { turn: number; gb: string; field: string; value: number }[] = []
  const binaryNoise: { turn: number; gb: string; field: string; value: number }[] = []
  let binaryNoiseCount = 0
  let nonFinite = 0
  let negativeCityFields = 0
  let negativeBalances = 0
  const check = (gb: string, field: string, value: number, isBalance = false) => {
    if (!Number.isFinite(value)) {
      nonFinite++
      return
    }
    if (value < 0) {
      if (isBalance) negativeBalances++
      else negativeCityFields++
    }
    const scaled = value * 10
    if (Math.abs(scaled - Math.round(scaled)) > 1e-6) {
      if (offGrid.length < 8) offGrid.push({ turn, gb, field, value })
    } else if (Math.abs(scaled - Math.round(scaled)) > 1e-12) {
      binaryNoiseCount++
      if (binaryNoise.length < 8) binaryNoise.push({ turn, gb, field, value })
    }
  }
  for (const c of Object.values(store.cities)) {
    check(c.gb, 'troops', c.troops)
    check(c.gb, 'fieldForce', c.fieldForce)
    check(c.gb, 'morale', c.morale)
    check(c.gb, 'industry', c.industry)
    check(c.gb, 'food', c.food)
    check(c.gb, 'fort', c.fort)
  }
  for (const f of ACTIVE_12) {
    check(`treasury:${f}`, 'treasury', store.getTreasury(f), true)
    check(`granary:${f}`, 'granary', store.getGranary(f), true)
  }
  for (const b of store.battles) {
    check(b.id, 'totalAttackerLoss', b.totalAttackerLoss)
    check(b.id, 'totalDefenderLoss', b.totalDefenderLoss)
    check(b.id, 'lastAttackerLoss', b.lastAttackerLoss)
    check(b.id, 'lastDefenderLoss', b.lastDefenderLoss)
  }
  return {
    offGrid,
    binaryNoise,
    binaryNoiseCount,
    nonFinite,
    negativeCityFields,
    negativeBalances,
  }
}

// ─────────────────────────────────────────────────────────────
// E2 — 30-turn all-ruleAi world simulation (real orders + economy
//      + settlement + date advance), capped vs uncapped global budget.
// ─────────────────────────────────────────────────────────────
async function runE2(mode: 'capped' | 'uncapped', turns = 30) {
  const { store, scheduler } = bootWorld()
  const rejections: Rejection[] = []
  const cum = {
    battleStarts: 0,
    captures: 0,
    defenderCollapse: 0,
    attackerCollapse: 0,
    attackerRouted: 0,
    retreat: 0,
    ralliesDecided: 0,
    ralliesExecuted: 0,
    arrearFactionTurns: 0,
    famineFactionTurns: 0,
    ordersDecided: 0,
    ordersExecuted: 0,
    nonBattleOrders: 0,
  }
  const arrearByFaction = new Map<Owner, number>()
  const famineByFaction = new Map<Owner, number>()
  const decisionsByOrder = new Map<string, number>()
  const rejectionByReason = new Map<string, number>()
  const offGrid: unknown[] = []
  const binaryNoise: unknown[] = []
  let binaryNoiseCount = 0
  let nonFinite = 0
  let negativeCityFields = 0
  let negativeBalances = 0
  const series: unknown[] = []
  const hegemonSeries: { turn: number; faction: Owner | null; level: string }[] = []
  let hegemonFlips = 0
  const initialHegemon = detectHegemon(store.cities)
  let lastHegemonKey = initialHegemon ? `${initialHegemon.faction}:${initialHegemon.level}` : 'none'
  hegemonSeries.push({
    turn: 0,
    faction: initialHegemon?.faction ?? null,
    level: initialHegemon?.level ?? 'none',
  })

  for (let turn = 1; turn <= turns; turn++) {
    // 1) exact production economy tick
    const economicEvent = buildEconomicTickEvent(store)
    store.applyEvent(economicEvent)
    for (const entry of economicEvent.entries) {
      if (entry.arrear) {
        cum.arrearFactionTurns++
        arrearByFaction.set(entry.faction, (arrearByFaction.get(entry.faction) ?? 0) + 1)
      }
      if (entry.famine) {
        cum.famineFactionTurns++
        famineByFaction.set(entry.faction, (famineByFaction.get(entry.faction) ?? 0) + 1)
      }
    }

    const eventStart = store.eventLog.length
    const factionsAlive = [...store.activeFactions].filter((f) => f !== Owner.NEUTRAL)
    // 2) rule decisions: capped = global 3-order / 1-new-battle budget, uncapped = every
    //    surviving faction gets its single ruleDecision (per-faction 6 AP still applies).
    let decisions: RuleDecision[] = []
    if (mode === 'capped') {
      decisions = decideRuleMinorFactions(factionsAlive)
    } else {
      for (const f of factionsAlive) {
        const d = ruleDecideFaction(f)
        if (d) decisions.push(d)
      }
    }
    cum.ordersDecided += decisions.length
    for (const d of decisions) {
      decisionsByOrder.set(d.order.order, (decisionsByOrder.get(d.order.order) ?? 0) + 1)
      if (d.order.order === 'rally') cum.ralliesDecided++
      if (d.order.order !== 'battle') cum.nonBattleOrders++
      const r = await runOrder(d.order, d.faction, turn, `E2-${mode}`, rejections)
      if (r.ok) {
        cum.ordersExecuted++
        if (d.order.order === 'rally') cum.ralliesExecuted++
      }
    }

    // 3) real settlement (AI flavor stub returns {}, so pure base formula + 0.1k grid)
    await scheduler.settleActiveBattles()

    // 4) count events produced this turn
    const events = store.eventLog.slice(eventStart)
    for (const e of events) {
      if (e.type === 'battleStart') cum.battleStarts++
      else if (e.type === 'capture') cum.captures++
      else if (e.type === 'battleEnd') {
        if (e.reason === 'defenderCollapse') cum.defenderCollapse++
        else if (e.reason === 'attackerCollapse') cum.attackerCollapse++
        else if (e.reason === 'attackerRouted') cum.attackerRouted++
        else if (e.reason === 'retreat') cum.retreat++
      }
    }

    // 5) hegemon flips (faction or level change)
    const h = detectHegemon(store.cities)
    const key = h ? `${h.faction}:${h.level}` : 'none'
    if (key !== lastHegemonKey) {
      hegemonFlips++
      lastHegemonKey = key
    }
    hegemonSeries.push({ turn, faction: h?.faction ?? null, level: h?.level ?? 'none' })

    // 6) 0.1k drift scan
    const drift = scanFloatDrift(turn, store)
    offGrid.push(...drift.offGrid)
    binaryNoise.push(...drift.binaryNoise)
    binaryNoiseCount += drift.binaryNoiseCount
    nonFinite += drift.nonFinite
    negativeCityFields += drift.negativeCityFields
    negativeBalances += drift.negativeBalances

    // 7) date advance (also resets action points)
    store.applyEvent({ type: 'dateAdvance', date: nextTurnDate(store.currentDate) })

    series.push({
      turn,
      date: store.currentDate,
      factions: [...store.activeFactions].length,
      activeBattles: store.battles.filter((b) => b.active).length,
      battleStarts: cum.battleStarts,
      captures: cum.captures,
      defenderCollapse: cum.defenderCollapse,
      attackerCollapse: cum.attackerCollapse,
      hegemon: key,
    })
  }

  for (const r of rejections)
    rejectionByReason.set(r.reason, (rejectionByReason.get(r.reason) ?? 0) + 1)

  const finalFactions = [...store.activeFactions]
    .filter((f) => f !== Owner.NEUTRAL)
    .map((f) => {
      const owned = Object.values(store.cities).filter((c) => c.owner === f)
      return {
        faction: f,
        label: label(f),
        cities: owned.length,
        troops: round1(owned.reduce((s, c) => s + c.troops + c.fieldForce, 0)),
        avgMorale: owned.length
          ? round1(owned.reduce((s, c) => s + c.morale, 0) / owned.length)
          : 0,
        treasury: store.getTreasury(f),
        granary: store.getGranary(f),
      }
    })
    .sort((a, b) => b.cities - a.cities || b.troops - a.troops)

  return {
    mode,
    turns,
    cum,
    finalFactions,
    surviving: finalFactions.length,
    dead: ACTIVE_12.filter((f) => !store.activeFactions.includes(f)),
    hegemon: {
      initial: hegemonSeries[0],
      flips: hegemonFlips,
      series: hegemonSeries.filter((_, i) => i === 0 || i === hegemonSeries.length - 1),
    },
    arrearByFaction: Object.fromEntries(arrearByFaction),
    famineByFaction: Object.fromEntries(famineByFaction),
    decisionsByOrder: Object.fromEntries(decisionsByOrder),
    rejections: {
      total: rejections.length,
      guardVsExecution: {
        guard: rejections.filter((r) => r.reason !== 'executeOrder rejected').length,
        execution: rejections.filter((r) => r.reason === 'executeOrder rejected').length,
      },
      byReason: Object.fromEntries([...rejectionByReason].sort((a, b) => b[1] - a[1])),
      samples: rejections.slice(0, 12),
    },
    floatDrift: {
      offGridCount: offGrid.length,
      offGridSamples: offGrid,
      binaryNoiseSamples: binaryNoise,
      binaryNoiseCount,
      nonFinite,
      negativeCityFields,
      negativeBalances,
    },
    series,
  }
}

// ─────────────────────────────────────────────────────────────
// E3 — SCC Southwest campaign (capture 昭通, integrate, hold 3 turns)
//      vs YUN idle and vs YUN ruleDecideFaction.
// ─────────────────────────────────────────────────────────────
async function runE3(yunPolicy: 'idle' | 'ruleAi', turns = 30) {
  const { store, scheduler } = bootWorld()
  store.selectFaction(Owner.SCC)
  const start = store.applyEvent({
    type: 'scenarioStarted',
    id: SOUTHWEST_SCENARIO,
    faction: Owner.SCC,
  })
  expect(start.ok).toBe(true)

  const rejections: Rejection[] = []
  const yunDecisions: string[] = []
  const yunOrders: Record<string, number> = {}
  let sccAttacks = 0
  let yunAttacksOnZhaotong = 0
  let yunBattlesVsScc = 0
  let captureTurn: number | null = null
  let objectiveTurn: number | null = null
  let zhaotongOwnerChanges = 0
  let lastZhaotongOwner: Owner = store.cities[BRIDGEHEAD_GB]!.owner
  let resetCount = 0
  let lastHoldTurns = 0
  const timeline: unknown[] = []

  for (let turn = 1; turn <= turns; turn++) {
    const economicEvent = buildEconomicTickEvent(store)
    store.applyEvent(economicEvent)
    const eventStart = store.eventLog.length

    // ── SCC scripted play: recruit → attack → hold ──
    const yb = store.cities[REAR_GB]!
    const zt = store.cities[BRIDGEHEAD_GB]!
    const sccOwnsZt = zt.owner === Owner.SCC
    const activeFromYibin = store.battles.some((b) => b.active && b.from === REAR_GB)
    const activeOnZhaotong = store.battles.some((b) => b.active && b.to === BRIDGEHEAD_GB)

    if (!sccOwnsZt && !activeOnZhaotong && !activeFromYibin) {
      if (yb.troops < 12 && sccAttacks === 0) {
        const amount = Math.min(5, 12 - yb.troops)
        await runOrder(
          { order: 'recruit', gb: REAR_GB, amount },
          Owner.SCC,
          turn,
          'E3-SCC',
          rejections,
        )
      } else if (yb.troops > 0 && sccAttacks < 5) {
        sccAttacks++
        await runOrder(
          { order: 'battle', from: REAR_GB, to: BRIDGEHEAD_GB, deployAmount: yb.troops },
          Owner.SCC,
          turn,
          'E3-SCC',
          rejections,
        )
      }
    } else if (sccOwnsZt) {
      // hold: fortify to 40, keep morale ≥60, top up garrison
      if (zt.fort < 40)
        await runOrder(
          { order: 'fortify', gb: BRIDGEHEAD_GB, amount: Math.min(8, 40 - zt.fort) },
          Owner.SCC,
          turn,
          'E3-SCC',
          rejections,
        )
      if (zt.morale < 60)
        await runOrder(
          { order: 'rally', gb: BRIDGEHEAD_GB, amount: Math.min(15, 70 - zt.morale) },
          Owner.SCC,
          turn,
          'E3-SCC',
          rejections,
        )
      if (zt.troops < 6)
        await runOrder(
          { order: 'recruit', gb: BRIDGEHEAD_GB, amount: Math.min(4, 6 - zt.troops) },
          Owner.SCC,
          turn,
          'E3-SCC',
          rejections,
        )
    }

    // ── YUN policy ──
    if (yunPolicy === 'ruleAi') {
      const d = ruleDecideFaction(Owner.YUN)
      if (d) {
        yunDecisions.push(`T${turn} ${d.order.order}: ${d.reason}`)
        yunOrders[d.order.order] = (yunOrders[d.order.order] ?? 0) + 1
        if (d.order.order === 'battle' && d.order.to === BRIDGEHEAD_GB) yunAttacksOnZhaotong++
        if (
          d.order.order === 'battle' &&
          d.order.to &&
          store.cities[d.order.to]?.owner === Owner.SCC
        )
          yunBattlesVsScc++
        await runOrder(d.order, Owner.YUN, turn, 'E3-YUN', rejections)
      }
    }

    await scheduler.settleActiveBattles()

    const events = store.eventLog.slice(eventStart)
    for (const e of events) {
      if (e.type === 'capture') {
        if (e.targetGb === BRIDGEHEAD_GB) {
          const newOwner = store.cities[BRIDGEHEAD_GB]!.owner
          if (newOwner !== lastZhaotongOwner) {
            zhaotongOwnerChanges++
            lastZhaotongOwner = newOwner
          }
          if (newOwner === Owner.SCC && captureTurn === null) captureTurn = turn
        }
      }
    }
    const status = store.scenarioStatus
    if (status) {
      if (status.holdTurns < lastHoldTurns) resetCount++
      lastHoldTurns = status.holdTurns
      if (status.completed && objectiveTurn === null) objectiveTurn = status.completedTurn ?? turn
    }

    const cur = store.cities[BRIDGEHEAD_GB]!
    timeline.push({
      turn,
      date: store.currentDate,
      zhaotongOwner: cur.owner,
      zhaotongTroops: round1(cur.troops),
      zhaotongMorale: cur.morale,
      zhaotongFort: cur.fort,
      yibinTroops: round1(store.cities[REAR_GB]!.troops),
      sccCities: Object.values(store.cities).filter((c) => c.owner === Owner.SCC).length,
      yunCities: Object.values(store.cities).filter((c) => c.owner === Owner.YUN).length,
      activeBattles: store.battles.filter((b) => b.active).length,
      goal: status?.goal ?? '—',
      holdTurns: status?.holdTurns ?? 0,
      completedTurn: status?.completedTurn ?? null,
      sccTreasury: store.getTreasury(Owner.SCC),
      yunTreasury: store.getTreasury(Owner.YUN),
    })

    store.applyEvent({ type: 'dateAdvance', date: nextTurnDate(store.currentDate) })
    if (objectiveTurn !== null || store.gameOver?.ended) break
  }

  return {
    yunPolicy,
    turnsRun: timeline.length,
    captureTurn,
    objectiveTurn,
    turnsToObjective: objectiveTurn,
    zhaotongOwnerChanges,
    yunAttacksOnZhaotong,
    yunBattlesVsScc,
    yunOrders,
    yunDecisionsSample: yunDecisions.slice(0, 12),
    yunDecisionCount: yunDecisions.length,
    sccAttacks,
    resetCount,
    gameOver: store.gameOver,
    status: store.scenarioStatus,
    final: {
      zhaotongOwner: store.cities[BRIDGEHEAD_GB]!.owner,
      zhaotongTroops: round1(store.cities[BRIDGEHEAD_GB]!.troops),
      zhaotongMorale: store.cities[BRIDGEHEAD_GB]!.morale,
      zhaotongFort: store.cities[BRIDGEHEAD_GB]!.fort,
      yibinOwner: store.cities[REAR_GB]!.owner,
      sccCities: Object.values(store.cities).filter((c) => c.owner === Owner.SCC).length,
      yunCities: Object.values(store.cities).filter((c) => c.owner === Owner.YUN).length,
    },
    rejections: { total: rejections.length, samples: rejections.slice(0, 10) },
    timeline,
  }
}

// ─────────────────────────────────────────────────────────────
// E4 — Is rally still the dominant defense? Same 50-silver budget,
//      attacker 12k vs defender 6k / fort 20 / morale 50.
// ─────────────────────────────────────────────────────────────
type DefenseStrategy = 'idle' | 'rally-only' | 'fortify-only' | 'recruit-only' | 'mixed'
interface PlannedOrder {
  order: 'rally' | 'fortify' | 'recruit'
  amount: number
  silver: number
}

function defensePlan(strategy: DefenseStrategy): PlannedOrder[] {
  switch (strategy) {
    case 'idle':
      return []
    case 'rally-only':
      // 0.5 flat + 0.2/point → +20 for 4.5 silver; 11 orders = 49.5 silver
      return Array.from({ length: 11 }, () => ({ order: 'rally', amount: 20, silver: 4.5 }))
    case 'fortify-only':
      // 1 silver/point → fort 20 → 70
      return [{ order: 'fortify', amount: 50, silver: 50 }]
    case 'recruit-only':
      // 2 silver/k + 1 food/k → 25k total
      return [
        { order: 'recruit', amount: 15, silver: 30 },
        { order: 'recruit', amount: 10, silver: 20 },
      ]
    case 'mixed':
      // 2 rounds of (recruit 5k / fortify 10 / rally +15) = 47 silver
      return [
        { order: 'recruit', amount: 5, silver: 10 },
        { order: 'fortify', amount: 10, silver: 10 },
        { order: 'rally', amount: 15, silver: 3.5 },
        { order: 'recruit', amount: 5, silver: 10 },
        { order: 'fortify', amount: 10, silver: 10 },
        { order: 'rally', amount: 15, silver: 3.5 },
      ]
  }
}

async function runDefense(
  strategy: DefenseStrategy,
  terrain: 'PLAIN' | 'MOUNTAIN',
  maxRounds = 40,
  atkForce = 12,
) {
  const { store, scheduler } = bootWorld()
  const from = '156511500'
  const to = '156530600'
  // Controlled setup mirrors tests/gameplayFormulaAudit.spec.ts: no economy, no AI flavor,
  // fixed battle id => identical collapse seed stream across strategies.
  store.cities[from] = {
    ...store.cities[from]!,
    owner: Owner.SCC,
    troops: 0,
    fieldForce: atkForce,
    morale: 70,
  }
  store.cities[to] = {
    ...store.cities[to]!,
    owner: Owner.YUN,
    troops: 6,
    morale: 50,
    fort: 20,
    terrain,
  }
  const battleId = `e4_${terrain.toLowerCase()}`
  expect(
    store.applyEvent({
      type: 'battleStart',
      battleId,
      fromGb: from,
      targetGb: to,
      fromName: '宜宾',
      toName: '昭通',
      attacker: Owner.SCC,
      defender: Owner.YUN,
      marchDistanceKm: 0,
    }).ok,
  ).toBe(true)

  const plan = defensePlan(strategy)
  let planIndex = 0
  let silverSpent = 0
  let foodSpent = 0
  let rounds = 0
  let endReason: string | null = null
  let ordersRejected = 0
  let ordersExecuted = 0
  const rejects: string[] = []
  const roundLog: unknown[] = []

  while (store.battles.some((b) => b.id === battleId && b.active) && rounds < maxRounds) {
    // Defender spends action points (max 6) from its 50-silver shopping list before settlement.
    let ap = store.getActionPoints(Owner.YUN)
    while (ap > 0 && planIndex < plan.length) {
      const item = plan[planIndex]!
      const r = await runOrder(
        { order: item.order, gb: to, amount: item.amount },
        Owner.YUN,
        0,
        `E4-${strategy}`,
        [],
      )
      if (!r.ok) {
        ordersRejected++
        if (rejects.length < 5) rejects.push(`${item.order}+${item.amount}`)
        planIndex++ // a rejected plan item is dropped, budget not charged
        break
      }
      silverSpent = round1(silverSpent + r.silver)
      foodSpent = round1(foodSpent + r.food)
      ordersExecuted++
      planIndex++
      ap = store.getActionPoints(Owner.YUN)
    }

    await scheduler.settleActiveBattles()
    rounds++
    const city = store.cities[to]!
    const battle = store.battles.find((b) => b.id === battleId)
    roundLog.push({
      round: rounds,
      held: city.owner === Owner.YUN,
      troops: round1(city.troops),
      morale: city.morale,
      fort: city.fort,
      attackerFieldForce: round1(store.cities[from]!.fieldForce),
      attackerMorale: store.cities[from]!.morale,
      active: !!battle?.active,
    })
    const ended = store.eventLog
      .filter((e) => e.type === 'battleEnd' && e.battleId === battleId)
      .at(-1)
    if (ended?.type === 'battleEnd') {
      endReason = ended.reason ?? 'unknown'
    }
    if (!store.battles.some((b) => b.id === battleId && b.active)) break
    store.applyEvent({ type: 'dateAdvance', date: nextTurnDate(store.currentDate) })
  }

  const city = store.cities[to]!
  const attackEvents = store.eventLog.filter((e) => e.type === 'attack')
  const totalAttackerLoss = round1(
    attackEvents.reduce((s, e) => s + (e.type === 'attack' ? e.attackerLoss : 0), 0),
  )
  const totalDefenderLoss = round1(
    attackEvents.reduce((s, e) => s + (e.type === 'attack' ? e.defenderLoss : 0), 0),
  )
  const plannedSilver = round1(plan.reduce((s, p) => s + p.silver, 0))
  const held = city.owner === Owner.YUN
  return {
    strategy,
    terrain,
    atkForce,
    budgetSilver: 50,
    plannedSilver,
    silverSpent,
    foodSpent,
    ordersPlanned: plan.length,
    ordersExecuted,
    ordersRejected,
    rejects,
    roundsUntilBattleEnd: rounds,
    defenderHeldCity: held,
    endReason: endReason ?? (held ? 'cap-reached' : 'unknown'),
    survivalPerSilver: silverSpent ? Math.round((rounds / silverSpent) * 1000) / 1000 : 0,
    survivalPerSpentVsIdle: 0,
    battleTotals: { attackerLoss: totalAttackerLoss, defenderLoss: totalDefenderLoss },
    final: {
      cityOwner: city.owner,
      defenderTroops: round1(city.troops),
      defenderMorale: city.morale,
      defenderFort: city.fort,
      attackerFieldForce: round1(store.cities[from]!.fieldForce),
      attackerMorale: store.cities[from]!.morale,
    },
    rounds: roundLog,
  }
}

// ─────────────────────────────────────────────────────────────
// 12-faction strategic goal sanity at Turn 0.
// ─────────────────────────────────────────────────────────────
function runGoalAudit() {
  const { store } = bootWorld()
  const rows = ACTIVE_12.map((f) => {
    const evaluation = evaluateFactionGoals(
      f,
      store.cities,
      store.turnCount,
      store.getTreasury(f),
    )
    if (!evaluation) return { faction: f, label: label(f), missing: true }
    return {
      faction: f,
      label: label(f),
      title: evaluation.def.title,
      progressPct: evaluation.progressPct,
      completedCount: evaluation.completedCount,
      totalSteps: evaluation.totalSteps,
      completedAtStart: evaluation.completed,
      steps: evaluation.steps.map((s) => ({
        id: s.id,
        label: s.label,
        done: s.done,
        progressText: s.progressText,
      })),
      numeric: Object.values(store.cities)
        .filter((c) => c.owner === f)
        .reduce(
          (acc, c) => ({
            cities: acc.cities + 1,
            troops: acc.troops + c.troops + c.fieldForce,
            industry: acc.industry + c.industry,
            moraleSum: acc.moraleSum + c.morale,
          }),
          { cities: 0, troops: 0, industry: 0, moraleSum: 0 },
        ),
    }
  })
  return {
    turn: store.turnCount,
    date: store.currentDate,
    rows: rows.map((r) =>
      r.missing
        ? r
        : {
            ...r,
            numeric: {
              ...r.numeric,
              avgMorale: r.numeric.cities ? round1(r.numeric.moraleSum / r.numeric.cities) : 0,
            },
          },
    ),
    alreadyDoneSteps: rows.flatMap((r) =>
      r.missing ? [] : r.steps.filter((s) => s.done).map((s) => `${r.label}: ${s.label}`),
    ),
    trivial: rows.filter((r) => !r.missing && r.completedCount >= 2).map((r) => r.label),
    zeroProgress: rows
      .filter((r) => !r.missing && r.completedCount === 0)
      .map((r) => r.label),
  }
}

const AUDIT: {
  e2?: { capped: Awaited<ReturnType<typeof runE2>>; uncapped: Awaited<ReturnType<typeof runE2>> }
  e3?: { idle: Awaited<ReturnType<typeof runE3>>; ruleAi: Awaited<ReturnType<typeof runE3>> }
  e4?: Awaited<ReturnType<typeof runDefense>>[]
  goals?: ReturnType<typeof runGoalAudit>
} = {}

describe.skipIf(!process.env.MAPWAR_SIM_AUDIT)('real-engine gameplay simulation audit', () => {
  it('E2: 30-turn all-ruleAi world, capped vs uncapped', async () => {
    const capped = await runE2('capped', 30)
    const uncapped = await runE2('uncapped', 30)
    AUDIT.e2 = { capped, uncapped }
    for (const r of [capped, uncapped]) {
      expect(r.floatDrift.nonFinite).toBe(0)
      expect(r.floatDrift.negativeCityFields).toBe(0)
      expect(r.surviving).toBeGreaterThan(0)
    }
    console.log('E2_CAPPED', JSON.stringify(stripSeries(capped)))
    console.log('E2_UNCAPPED', JSON.stringify(stripSeries(uncapped)))
  }, 120_000)

  it('E3: SCC Southwest campaign vs YUN idle / ruleAi', async () => {
    const idle = await runE3('idle', 30)
    const ruleAi = await runE3('ruleAi', 30)
    AUDIT.e3 = { idle, ruleAi }
    console.log('E3_IDLE', JSON.stringify(stripTimeline(idle)))
    console.log('E3_RULEAI', JSON.stringify(stripTimeline(ruleAi)))
  }, 120_000)

  it('E4: rally / fortify / recruit / mixed under identical 50-silver budget', async () => {
    const rows: Awaited<ReturnType<typeof runDefense>>[] = []
    for (const terrain of ['PLAIN', 'MOUNTAIN'] as const)
      for (const strategy of [
        'idle',
        'rally-only',
        'fortify-only',
        'recruit-only',
        'mixed',
      ] as const)
        rows.push(await runDefense(strategy, terrain, 40, 12))
    // Sensitivity: 30k attacker (does not collapse early), to de-saturate "rounds held".
    for (const strategy of ['idle', 'rally-only', 'fortify-only', 'recruit-only', 'mixed'] as const)
      rows.push(await runDefense(strategy, 'PLAIN', 40, 30))
    const baselineOf = (r: (typeof rows)[number]) =>
      rows.find(
        (x) => x.terrain === r.terrain && x.atkForce === r.atkForce && x.strategy === 'idle',
      )!
    for (const r of rows) {
      const baseline = baselineOf(r)
      r.survivalPerSpentVsIdle = baseline.roundsUntilBattleEnd
        ? Math.round((r.roundsUntilBattleEnd / baseline.roundsUntilBattleEnd) * 100) / 100
        : 0
    }
    AUDIT.e4 = rows
    const summary = rows.map((r) => ({
      strategy: r.strategy,
      terrain: r.terrain,
      atkForce: r.atkForce,
      roundsUntilBattleEnd: r.roundsUntilBattleEnd,
      defenderHeldCity: r.defenderHeldCity,
      endReason: r.endReason,
      silverSpent: r.silverSpent,
      survivalPerSilver: r.survivalPerSilver,
      survivalVsIdle: r.survivalPerSpentVsIdle,
      ordersExecuted: r.ordersExecuted,
      ordersRejected: r.ordersRejected,
      final: r.final,
    }))
    console.log('E4', JSON.stringify(summary))
  }, 120_000)

  it('Goals: 12-faction Turn 0 reachability audit', () => {
    const report = runGoalAudit()
    AUDIT.goals = report
    console.log('GOALS', JSON.stringify(report))
    expect(report.rows).toHaveLength(12)
  }, 120_000)

  it('writes the consolidated artifact from the runs above', () => {
    expect(AUDIT.e2).toBeTruthy()
    expect(AUDIT.e3).toBeTruthy()
    expect(AUDIT.e4).toHaveLength(15)
    expect(AUDIT.goals?.rows).toHaveLength(12)
    const outDir = process.env.MAPWAR_SIM_AUDIT_OUT ?? resolve(tmpdir(), 'mapwar-sim-audit')
    mkdirSync(outDir, { recursive: true })
    writeFileSync(
      resolve(outDir, 'gameplay-sim-audit.json'),
      JSON.stringify(
        {
          generatedAt: new Date().toISOString(),
          methodology:
            'Real store/reducers + executeOrder/checkLiveOrder + scheduler settlement + 0.1k battle formula. AI flavor stub {}, no LLM, no diplomacy AI, no world events. Seeds/orders are deterministic scripts, not statistical samples.',
          e2: AUDIT.e2,
          e3: AUDIT.e3,
          e4: AUDIT.e4,
          goals: AUDIT.goals,
        },
        null,
        2,
      ),
    )
    console.log(`SIM_AUDIT_OUT ${resolve(outDir, 'gameplay-sim-audit.json')}`)
  }, 120_000)
})

function stripSeries(r: Awaited<ReturnType<typeof runE2>>) {
  const { series, ...rest } = r
  return { ...rest, seriesTail: series.slice(-3) }
}
function stripTimeline(r: Awaited<ReturnType<typeof runE3>>) {
  const { timeline, ...rest } = r
  return { ...rest, timelineTail: timeline.slice(-3) }
}
