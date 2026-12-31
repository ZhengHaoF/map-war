/** Actual model output, offline replay. Not a second live game or latency test. */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useGameStore } from '@/stores/game'
import { Owner } from '@/data/owners'
import { CITY_CONNECTION_NODES } from '@/utils/campaignRoutes'
import { clearLocations, registerLocations } from '@/utils/locationResolver'
import { init, resetBattleRuntime, type GameOrder } from '@/utils/gameOrders'
import { useGameScheduler } from '@/composables/useGameScheduler'
import { useAiOrchestrator } from '@/composables/useAiOrchestrator'
import { buildEconomicTickEvent } from '@/utils/economicTick'
import { normalizeCommsFrom } from '@/utils/commsEntity'
import fixture from './fixtures/live-play-step-5.json'

vi.mock('@/utils/troopAnimation', () => ({
  playArcAnimation: vi.fn<() => Promise<void>>().mockResolvedValue(undefined),
  playScoutAnimation: vi.fn<() => Promise<void>>().mockResolvedValue(undefined),
  startBattleAnimation: vi.fn<() => object>(() => ({ graphics: {}, stop: () => {} })),
  playCaptureAnimation: vi.fn<() => Promise<void>>().mockResolvedValue(undefined),
  playDevelopAnimation: vi.fn<() => Promise<void>>().mockResolvedValue(undefined),
}))
vi.mock('@/utils/ai', () => ({
  sendTelegram: vi.fn<() => Promise<unknown[]>>().mockResolvedValue([]),
  flavorBattles: vi.fn<() => Promise<object>>().mockResolvedValue({}),
}))
vi.mock('@/composables/useToast', () => ({ useToast: () => ({ push: vi.fn<() => void>() }) }))

beforeEach(() => {
  const store = useGameStore()
  store.initWorld()
  store.selectFaction(Owner.SCC)
  clearLocations()
  registerLocations(Object.entries(CITY_CONNECTION_NODES).map(([gb, node]) => ({
    type: 'Feature', properties: { gb, name: store.cities[gb]!.name },
    geometry: { type: 'Point', coordinates: [node.lng, node.lat] },
  })), 'gb')
  resetBattleRuntime()
  init({} as never, undefined as never, {} as never)
  const scheduler = useGameScheduler()
  scheduler.queue.value = []
  scheduler.status.value = 'idle'
})

async function replayTurn(payload: unknown) {
  vi.stubGlobal('fetch', vi.fn<() => Promise<object>>().mockResolvedValue({
    ok: true, json: async () => ({ choices: [{ message: { content: JSON.stringify(payload) } }] }),
  }))
  const ai = useAiOrchestrator('user')
  ai.userMessage.value = 'Replay actual recorded player request'
  await ai.runSend()
  ai.applyStrategicRules()
  expect(ai.parseError.value).toBeNull()
  const approved = ai.getFinalApprovedOrders()
  const scheduler = useGameScheduler()
  scheduler.submit(approved)
  await scheduler.advance()
  return { approved, results: scheduler.executionResults.value }
}

describe('live-play response regression', () => {
  it('replays recruitment, the failed 6k assault and the now-infeasible 昭通 consolidation with cumulative balances', async () => {
    const store = useGameStore()
    const player = await replayTurn(fixture.player)
    expect(player.approved.map(o => o.order)).toEqual(['recruit', 'battle'])
    expect(player.results.every(r => r.ok)).toBe(true)
    expect(store.getTreasury(Owner.SCC)).toBe(1181.6)
    expect(store.getGranary(Owner.SCC)).toBe(707.2)
    expect(store.cities['156511500'].troops).toBe(4)
    store.applyEvent(buildEconomicTickEvent({
      cities: store.cities, activeFactions: store.activeFactions, turnCount: store.turnCount,
      getTreasury: f => store.getTreasury(f), getGranary: f => store.getGranary(f),
    }))
    expect(store.getTreasury(Owner.SCC)).toBe(1188.4)
    expect(store.getGranary(Owner.SCC)).toBe(892.6)
    // 0.1k 减员粒度（docs/battle-rounding-experiment.md）+ 守方压力项（docs/battle-attacker-pressure.md）后，
    // 6k 攻 1k 守不再是“一轮歼守”：攻方士气第 5 轮先碎（collapse），守军残 0.3k、士气 40。
    // 逐回合手算（宜宾→昭通 119.7km，expeditionFactor → distanceFactor=0.94015；
    // 昭通 MOUNTAIN → 地形 1.5；fort 20 → fortF=1.2；ratio 恒被钳到 3）：
    //   攻损率 = 0.08 × 1.5 × F(攻士气) × (1 + 0.15×min(3, 守军×1.2/(攻方前线×0.94015)))
    //   守损率 = 0.08 × 3 / 1.2 × F(守士气) = 0.2 × F(守士气)
    //   攻士气 delta = -round(攻损/攻方前线×30)；守士气 delta = -round(守损/max(守军,1)/1.2×30)
    //   ①攻 6.0/42，守 1.0/57：F=1.28、压力比 1.2/5.6409=0.2127→×1.0319，攻损 6×0.15849=0.951→1.0，
    //     守损 1×0.2×1.13=0.226→0.2；攻 -round(1/6×30)=-5→37，守 -round(0.2/1/1.2×30)=-5→52
    //   ②攻 5.0/37，守 0.8/52：F=1.33、压力比 1.2/4.7008=0.2553→×1.0383，攻损 5×0.16571=0.829→0.8，
    //     守损 0.8×0.2×1.18=0.189→0.2；攻 -5→32，守 -5→47
    //   ③攻 4.2/32，守 0.6/47：F=1.38、压力比 1.2/3.9486=0.3039→×1.0456，攻损 4.2×0.17315=0.727→0.7，
    //     守损 0.6×0.2×1.23=0.148→0.1；攻 -round(0.7/4.2×30)=-5→27，守 -round(0.1/1/1.2×30)=-3→44
    //   ④攻 3.5/27，守 0.5/44：F=1.43、压力比 1.2/3.2905=0.3647→×1.0547，攻损 3.5×0.18103=0.634→0.6，
    //     守损 0.5×0.2×1.26=0.126→0.1；攻 -5→22，守 -3→41
    //   ⑤攻 2.9/22，守 0.4/41：F=1.48、压力比 1.2/2.7264=0.4401→×1.0660，攻损 2.9×0.18933=0.549→0.5，
    //     守损 0.4×0.2×1.29=0.103→0.1；攻 -5→17（≤20 进崩溃区）→ battle_1|5|atk 判定命中，攻方溃败；
    //     守士气 41-3=38，再 +2（BATTLE_VICTORY_MORALE_DEFENDER）＝ 40；守军 0.4-0.1 = 0.3。
    const scheduler = useGameScheduler()
    let rounds = 0
    while (store.battles.some((b) => b.active) && rounds < 20) {
      await scheduler.settleActiveBattles()
      rounds++
    }
    expect(rounds).toBe(5)
    expect(store.battles.some((b) => b.active)).toBe(false)
    expect(store.cities['156530600']).toMatchObject({ owner: Owner.YUN, troops: 0.3, morale: 40, fort: 20 })
    expect(store.cities['156511500']).toMatchObject({ troops: 5, fieldForce: 0 })
    // 昭通未易主：记录里的“占领后整军筑防”不可行，调度器只收到仍需处理的那一条征兵。
    const consolidation = await replayTurn(fixture.consolidation)
    expect(consolidation.approved.map(o => o.order)).toEqual(['recruit'])
    expect(consolidation.results.every(r => r.ok)).toBe(true)
    expect(store.getTreasury(Owner.SCC)).toBe(1184.4)
    expect(store.getGranary(Owner.SCC)).toBe(890.6)
    expect(store.getActionPoints(Owner.SCC)).toBe(3)
    expect(store.cities['156530600']).toMatchObject({ fort: 20 })
    // Match the live continuation of the saved failed-turn scene, not a fresh
    // economic benchmark: its second settlement preceded the repaired date.
    store.applyEvent(buildEconomicTickEvent({
      cities: store.cities, activeFactions: store.activeFactions, turnCount: store.turnCount,
      getTreasury: f => store.getTreasury(f), getGranary: f => store.getGranary(f),
    }))
    store.applyEvent({ type: 'dateAdvance', date: '1931-04-08' })
    const followup = await replayTurn(fixture.followup)
    // 两条指令都落在昭通，而昭通仍属滇军：预检阶段即被拦下，没有可提交指令。
    expect(followup.approved).toEqual([])
    expect(store.getTreasury(Owner.SCC)).toBe(1192.7)
    expect(store.getGranary(Owner.SCC)).toBe(1076.9)
    expect(store.getActionPoints(Owner.SCC)).toBe(6)
    expect(store.cities['156530600']).toMatchObject({ owner: Owner.YUN, fort: 20 })
  })
  it('executes the actual 25-order minor batch with independent faction budgets', async () => {
    const store = useGameStore()
    const scheduler = useGameScheduler()
    for (const order of fixture.minorBatch.orders) {
      scheduler.submit([order as GameOrder], { authority: 'faction', actor: normalizeCommsFrom(order.actor) as Owner })
    }
    await scheduler.advance()
    expect(scheduler.executionResults.value).toHaveLength(25)
    expect(scheduler.executionResults.value.filter(r => !r.ok)).toEqual([])
    const receipts = store.eventLog.filter(e => e.type === 'commandReceipt')
    expect(receipts).toHaveLength(25)
    expect(receipts.every(e => e.remainingPoints >= 0 && e.remainingSilver >= 0 && e.remainingFood >= 0)).toBe(true)
    expect(store.getActionPoints(Owner.SCC)).toBe(6)
    expect(store.currentDate).toBe('1931-04-01')
  })
})
