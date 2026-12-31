/**
 * W3 开关关闭：LLM_FAILURE_RULE_FALLBACK = false → 回到旧行为（该势力本回合不出手，只记 AI 降级）。
 * 独立文件：开关是模块常量，只在模块加载时读一次。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useGameStore } from '@/stores/game'
import { Owner } from '@/data/owners'
import { useAgentKernel } from '@/composables/useAgentKernel'
import { registerLocations } from '@/utils/locationResolver'
import seedCities from '@/data/chinaCities.seed.json'
import { aiStatusText, type AiStatus } from '@/utils/aiStatus'
import type { GameOrder } from '@/utils/gameOrders'

const mocks = vi.hoisted(() => ({
  faction: vi.fn<(...args: unknown[]) => Promise<object>>(),
  batch: vi.fn<(...args: unknown[]) => Promise<object>>(),
  settle: vi.fn<(...args: unknown[]) => Promise<object>>(),
  classify: vi.fn<() => { related: Owner[]; unrelated: Owner[] }>(),
  submit: vi.fn<(orders: GameOrder[], context: object) => void>(),
  advance: vi.fn<() => Promise<void>>(),
  queued: [] as GameOrder[],
  submitted: [] as GameOrder[],
}))
vi.mock('@/data/gameConfig', async () => ({
  ...await vi.importActual('@/data/gameConfig'),
  LLM_FAILURE_RULE_FALLBACK: false,
}))
vi.mock('@/utils/aiClassify', () => ({ classifyFactions: () => mocks.classify() }))
vi.mock('@/utils/ai', async () => ({
  ...await vi.importActual('@/utils/aiOrderContract'),
  buildFactionContext: () => '', buildMinorContext: () => '',
  decideFaction: mocks.faction, runWorldBatch: mocks.batch, runWorldSettle: mocks.settle,
}))
vi.mock('@/composables/useGameScheduler', async () => {
  const { ref } = await import('vue')
  return { useGameScheduler: () => ({ submit: mocks.submit, advance: mocks.advance,
    settleActiveBattles: async () => {},
    status: ref('idle'), queue: ref([]), stoppedAt: ref(null), executionResults: ref([]),
    detachQueue: () => [],
    restoreQueue: (entries: { order: GameOrder; context: object }[]) => {
      for (const e of entries) mocks.submit([e.order], e.context)
    } }) }
})
vi.mock('@/composables/useDiplomacyBus', () => ({ useDiplomacyBus: () => ({}) }))
vi.mock('@/composables/useToast', () => ({ useToast: () => ({ push: vi.fn<(value: unknown) => void>() }) }))

const statuses = () => useGameStore().eventLog.filter((e): e is AiStatus => e.type === 'aiStatus')

beforeEach(() => {
  localStorage.clear()
  vi.clearAllMocks()
  const store = useGameStore()
  store.initWorld()
  store.selectFaction(Owner.SCC)
  registerLocations(seedCities.map(c => ({
    type: 'Feature', properties: { gb: c.gb, name: c.name },
    geometry: { type: 'Point', coordinates: [104, 28] },
  })) as GeoJSON.Feature[], 'gb')
  const kernel = useAgentKernel()
  kernel.discardPendingTurn()
  kernel.phase.value = 'idle'
  kernel.resetWaitProgress()
  mocks.classify.mockReturnValue({ related: [Owner.YUN], unrelated: [Owner.KMT] })
  mocks.faction.mockResolvedValue({ orders: [], decisionStatus: { status: 'empty' } })
  mocks.batch.mockResolvedValue({ orders: [], errors: [], parseSucceeded: true })
  mocks.settle.mockResolvedValue({ narrative: '叙事', newDate: '1931-04-08', chatter: [],
    aiStatus: { status: 'ok' } })
  mocks.queued.length = 0
  mocks.submitted.length = 0
  mocks.submit.mockImplementation(orders => { mocks.queued.push(...orders); mocks.submitted.push(...orders) })
  mocks.advance.mockImplementation(async () => {
    for (const order of mocks.queued.splice(0))
      if (order.order === 'setCurrentDate')
        store.applyEvent({ type: 'dateAdvance', date: order.date! })
  })
})

describe('LLM_FAILURE_RULE_FALLBACK = false', () => {
  it('模型失败时不补发任何规则指令，保持旧的「该势力本回合不出手」', async () => {
    // 守势夹具：即使势力建议器有可执行示例，开关关闭也不允许兜底
    const store = useGameStore()
    const city = Object.values(store.cities)
      .filter(c => c.owner === Owner.YUN)
      .sort((a, b) => b.troops - a.troops)[0]!
    store.applyEvent({ type: 'battleStart', battleId: 'yun-front', fromGb: '156150100',
      targetGb: city.gb, fromName: '成都', toName: city.name,
      attacker: Owner.KMT, defender: Owner.YUN })
    mocks.faction.mockRejectedValue(new Error('502'))
    mocks.batch.mockRejectedValue(new Error('502'))
    await useAgentKernel().endPlayerTurn()

    const factionStatus = statuses().find(e => e.phase === 'faction')!
    expect(factionStatus).toMatchObject({ status: 'failed', reason: 'request' })
    expect(factionStatus.fallback).toBeUndefined()
    expect(aiStatusText(factionStatus)).toContain('决策缺失，不代表主动按兵不动')
    const batchStatus = statuses().find(e => e.phase === 'batch')!
    expect(batchStatus.fallback).toBeUndefined()

    // 除日期指令外没有任何世界指令被提交
    expect(mocks.submitted.filter(o => o.order !== 'setCurrentDate')).toEqual([])
    expect(useAgentKernel().worldAiTasks.value.some(t => t.id === 'fallback:rule')).toBe(false)
    // 世界仍按惯性完成经济与日期
    expect(store.eventLog.filter(e => e.type === 'dateAdvance')).toHaveLength(1)
  })
})
