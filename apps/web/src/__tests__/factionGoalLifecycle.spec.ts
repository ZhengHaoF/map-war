/**
 * W2a 中期目标生命周期回归测试：期限判定、完成/过期奖惩恰好一次、
 * 读档重放幂等、老存档兼容、AI 上下文注入与事件文案。
 *
 * 真实 store + 真实 kernel + 真实 scheduler；模型与提示词调用全部打桩，绝不触网。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useGameStore, type CityState, type GameEvent } from '@/stores/game'
import { Owner } from '@/data/owners'
import { GAME_START_DATE } from '@/utils/chronicle'
import { useGameScheduler } from '@/composables/useGameScheduler'
import { useAgentKernel } from '@/composables/useAgentKernel'
import { FACTION_GOALS, factionGoalId, goalResolutionKey } from '@/data/factionGoals'
import { evaluateFactionGoals } from '@/utils/factionGoals'
import { buildFactionContext, buildMinorContext } from '@/utils/aiContext'
import { summarizeTurn } from '@/utils/turnSummary'
import { describeEvent, eventBadge, isImportantEvent } from '@/utils/eventDescribe'
import { nextTurnDate } from '@/utils/turnDate'

const mocks = vi.hoisted(() => ({
  settle: vi.fn<(...args: unknown[]) => Promise<object>>(),
}))

vi.mock('@/utils/aiClassify', () => ({
  classifyFactions: () => ({ related: [], unrelated: [] }),
}))
vi.mock('@/utils/ai', async () => ({
  ...(await vi.importActual('@/utils/aiOrderContract')),
  buildFactionContext: () => '',
  buildMinorContext: () => '',
  decideFaction: vi.fn<() => Promise<object>>(),
  runWorldBatch: vi.fn<() => Promise<object>>(),
  runWorldSettle: mocks.settle,
  flavorBattles: vi.fn<() => Promise<object>>(),
}))
vi.mock('@/utils/troopAnimation', () => ({
  playArcAnimation: vi.fn<() => void>(),
  playScoutAnimation: vi.fn<() => void>(),
  startBattleAnimation: vi.fn<() => void>(),
  playCaptureAnimation: vi.fn<() => void>(),
  playDevelopAnimation: vi.fn<() => Promise<void>>(async () => {}),
}))
vi.mock('@/composables/useToast', () => ({ useToast: () => ({ push: vi.fn<() => void>() }) }))

const TIB_CAPITAL = '156540100'
const TIB_EXTRA = [
  '156540200',
  '156540300',
  '156540400',
  '156540500',
  '156540600',
  '156542500',
  '156510100',
  '156500000',
]
const tibDeadline = FACTION_GOALS[Owner.TIB]!.deadlineTurn!
const tibGoalKey = goalResolutionKey(Owner.TIB, factionGoalId(Owner.TIB))

function assign(cities: Record<string, CityState>, gb: string, patch: Partial<CityState>): void {
  cities[gb] = { ...cities[gb]!, ...patch }
}

/** 只留西藏一势力：完成态需 9 城 + 拉萨在握 + 平均士气 ≥ 60。 */
function makeTibOnlyWorld(completed: boolean): void {
  const store = useGameStore()
  const cities = Object.fromEntries(
    Object.entries(store.cities).map(([gb, city]) => [gb, { ...city }]),
  ) as Record<string, CityState>
  for (const city of Object.values(cities)) city.owner = Owner.NEUTRAL
  assign(cities, TIB_CAPITAL, {
    owner: Owner.TIB,
    cityLevel: 5,
    troops: 5,
    fieldForce: 0,
  })
  if (completed) {
    for (const gb of TIB_EXTRA) {
      assign(cities, gb, { owner: Owner.TIB, cityLevel: 2, morale: 70, troops: 5, fieldForce: 0 })
    }
  }
  store.cities = cities
  store.activeFactions = [Owner.TIB]
}

const goalEvents = (outcome?: 'completed' | 'expired') =>
  useGameStore().eventLog.filter(
    (e): e is Extract<GameEvent, { type: 'goalResolved' }> =>
      e.type === 'goalResolved' && (outcome === undefined || e.outcome === outcome),
  )
const goalMoneyEvents = (reason: string) =>
  useGameStore().eventLog.filter(
    (e) => e.type === 'treasuryChange' && e.faction === Owner.TIB && e.reason === reason,
  )

beforeEach(() => {
  localStorage.clear()
  const store = useGameStore()
  store.initWorld()
  store.activeFactions = [Owner.TIB]
  store.selectFaction(Owner.TIB)
  const scheduler = useGameScheduler()
  scheduler.queue.value = []
  scheduler.status.value = 'idle'
  scheduler.stoppedAt.value = null
  const kernel = useAgentKernel()
  kernel.discardPendingTurn()
  kernel.phase.value = 'idle'
  mocks.settle.mockReset().mockImplementation(async () => ({
    narrative: '叙事',
    newDate: nextTurnDate(useGameStore().currentDate),
    chatter: [],
  }))
})

describe('kernel settles faction goals exactly once', () => {
  it('pays the completion reward once and never again on later turns', async () => {
    const store = useGameStore()
    makeTibOnlyWorld(true)
    const kernel = useAgentKernel()
    const moraleBefore = store.cities[TIB_CAPITAL]!.morale

    expect(await kernel.endPlayerTurn()).toBe('committed')

    const resolved = goalEvents('completed')
    expect(resolved).toHaveLength(1)
    expect(resolved[0]).toMatchObject({
      faction: Owner.TIB,
      goalId: factionGoalId(Owner.TIB),
      outcome: 'completed',
      turn: 0,
      date: GAME_START_DATE,
    })
    expect(resolved[0]!.rewardText).toContain('获银 120 万')
    // 奖励落库一次：银库 +120（treasuryChange）、首都士气 +8（moraleChange）
    expect(goalMoneyEvents('达成中期目标')).toHaveLength(1)
    expect(store.eventLog.filter((e) => e.type === 'moraleChange' && e.targetGb === TIB_CAPITAL)).toHaveLength(1)
    expect(store.cities[TIB_CAPITAL]!.morale).toBe(moraleBefore + 8)
    expect(store.goalResolutions[tibGoalKey]).toMatchObject({
      outcome: 'completed',
      turn: 0,
      date: GAME_START_DATE,
    })

    // 第二回合：目标仍已完成，但记录已存在 → 不再发奖、不再写 goalResolved
    const moraleAfterReward = store.cities[TIB_CAPITAL]!.morale
    expect(await kernel.endPlayerTurn()).toBe('committed')
    expect(goalEvents()).toHaveLength(1)
    expect(goalMoneyEvents('达成中期目标')).toHaveLength(1)
    expect(store.cities[TIB_CAPITAL]!.morale).toBe(moraleAfterReward)
  })

  it('applies the expiry penalty once and never again on later turns', async () => {
    const store = useGameStore()
    makeTibOnlyWorld(false)
    store.turnCount = tibDeadline + 1
    const kernel = useAgentKernel()
    const moraleBefore = store.cities[TIB_CAPITAL]!.morale

    expect(await kernel.endPlayerTurn()).toBe('committed')

    const resolved = goalEvents('expired')
    expect(resolved).toHaveLength(1)
    expect(resolved[0]).toMatchObject({
      faction: Owner.TIB,
      outcome: 'expired',
      turn: tibDeadline + 1,
    })
    expect(resolved[0]!.rewardText).toContain('银库 -60')
    expect(goalMoneyEvents('错失中期目标')).toHaveLength(1)
    expect(store.cities[TIB_CAPITAL]!.morale).toBe(moraleBefore - 6)
    expect(store.goalResolutions[tibGoalKey]).toMatchObject({ outcome: 'expired' })

    const moraleAfterPenalty = store.cities[TIB_CAPITAL]!.morale
    expect(await kernel.endPlayerTurn()).toBe('committed')
    expect(goalEvents()).toHaveLength(1)
    expect(goalMoneyEvents('错失中期目标')).toHaveLength(1)
    expect(store.cities[TIB_CAPITAL]!.morale).toBe(moraleAfterPenalty)
  })
})

describe('save / replay idempotency', () => {
  it('replays goalResolved events without paying the reward a second time', async () => {
    const store = useGameStore()
    makeTibOnlyWorld(true)
    const kernel = useAgentKernel()
    expect(await kernel.endPlayerTurn()).toBe('committed')

    const treasuryAfter = store.getTreasury(Owner.TIB)
    const moraleAfter = store.cities[TIB_CAPITAL]!.morale
    const resolutionsAfter = { ...store.goalResolutions }
    expect(goalMoneyEvents('达成中期目标')).toHaveLength(1)
    expect(store.save('replay')).toBe(true)

    // 破坏当前世界（写进未存档的新事件），再读回刚存的档
    store.applyEvent({ type: 'treasuryChange', faction: Owner.TIB, delta: -300 })
    expect(store.getTreasury(Owner.TIB)).not.toBe(treasuryAfter)
    expect(store.load('replay')).toBe(true)

    // 重放只重建事件效果，不重新判定、不二次发奖
    expect(store.getTreasury(Owner.TIB)).toBe(treasuryAfter)
    expect(store.cities[TIB_CAPITAL]!.morale).toBe(moraleAfter)
    expect(store.goalResolutions).toEqual(resolutionsAfter)
    expect(goalEvents()).toHaveLength(1)
    expect(goalMoneyEvents('达成中期目标')).toHaveLength(1)
    expect(store.getSnapshot().goalResolutions).toEqual(resolutionsAfter)
  })

  it('loads a legacy save that has no goalResolutions field', () => {
    const store = useGameStore()
    makeTibOnlyWorld(false)
    store.applyEvent({ type: 'dateAdvance', date: '1931-04-08' })
    expect(store.save('legacy')).toBe(true)

    const key = 'mapwar_save_legacy'
    const data = JSON.parse(localStorage.getItem(key)!)
    // 老版本没有该字段：读出时视为空记录
    delete data.goalResolutions
    localStorage.setItem(key, JSON.stringify(data))

    expect(store.load('legacy')).toBe(true)
    expect(store.goalResolutions).toEqual({})
    expect(store.getSnapshot().goalResolutions).toEqual({})
    expect(
      evaluateFactionGoals(
        Owner.TIB,
        store.cities,
        store.turnCount,
        store.getTreasury(Owner.TIB),
        store.goalResolutions,
      )!.resolved,
    ).toBe(false)
  })

  it('rejects a saved goalResolved event with an unknown outcome', () => {
    const store = useGameStore()
    makeTibOnlyWorld(false)
    store.save('bad')
    const key = 'mapwar_save_bad'
    const data = JSON.parse(localStorage.getItem(key)!)
    data.eventLog.push({
      type: 'goalResolved',
      faction: Owner.TIB,
      goalId: factionGoalId(Owner.TIB),
      outcome: 'bogus',
      turn: 1,
      date: '1931-04-08',
    })
    localStorage.setItem(key, JSON.stringify(data))
    expect(store.load('bad')).toBe(false)
  })
})

describe('AI context and readable text', () => {
  it('injects the goal line with remaining turns into faction and minor contexts', () => {
    const store = useGameStore()
    store.initWorld()
    const factionCtx = buildFactionContext(Owner.KMT)
    expect(factionCtx).toContain('中期目标：巩固首都 · 统一全国 进度 ')
    expect(factionCtx).toMatch(/剩余 20 回合/)
    expect(factionCtx).toContain('未达成步骤：')

    const minorCtx = buildMinorContext([Owner.MA])
    expect(minorCtx).toContain('中期目标：马刀所向 · 西北纵横 进度 ')
    expect(minorCtx).toMatch(/剩余 24 回合/)
  })

  it('describes goalResolved in readable Chinese and marks it important', () => {
    const completed: GameEvent = {
      type: 'goalResolved',
      faction: Owner.TIB,
      goalId: factionGoalId(Owner.TIB),
      outcome: 'completed',
      turn: 3,
      date: '1931-04-22',
      rewardText: '获银 120 万、首都士气 +8',
    }
    const expired: GameEvent = {
      ...completed,
      outcome: 'expired',
      rewardText: '银库 -60、士气受损',
    }
    expect(describeEvent(completed, {})).toBe(
      '西藏 达成中期目标「凭险自守 · 雪域为屏」，获银 120 万、首都士气 +8',
    )
    expect(describeEvent(expired, {})).toBe(
      '西藏 错失中期目标「凭险自守 · 雪域为屏」，银库 -60、士气受损',
    )
    expect(eventBadge(completed)).toBe('目标')
    expect(isImportantEvent(completed)).toBe(true)
    expect(isImportantEvent(expired)).toBe(true)
  })

  it('surfaces goalResolved as an important row in the turn summary', () => {
    const event: GameEvent = {
      type: 'goalResolved',
      faction: Owner.TIB,
      goalId: factionGoalId(Owner.TIB),
      outcome: 'expired',
      turn: 24,
      date: '1931-09-16',
    }
    const summary = summarizeTurn({ events: [event], player: Owner.TIB, cities: {} })
    const row = summary.groups.flatMap((group) => group.rows).find((item) => item.badge === '目标')
    expect(row?.text).toContain('错失中期目标「凭险自守 · 雪域为屏」')
    expect(row?.important).toBe(true)
  })
})
