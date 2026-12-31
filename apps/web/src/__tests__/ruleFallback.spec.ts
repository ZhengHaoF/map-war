/**
 * W3：模型失败时的规则兜底（LLM_FAILURE_RULE_FALLBACK）。
 *
 * 真实 store + 真实调度器 + 真实编排器，仅模型 / 动画 / 分类器打桩；不调用任何网络或模型接口。
 * 覆盖：请求失败兜底、合法空计划不介入、部分预检不介入、用户停止等待不兜底、
 * 批量失败走 ruleAi、全局预算与行动点预检约束、状态/摘要/横幅标注。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useGameStore } from '@/stores/game'
import { Owner } from '@/data/owners'
import { useGameScheduler } from '@/composables/useGameScheduler'
import { useAgentKernel } from '@/composables/useAgentKernel'
import { registerLocations } from '@/utils/locationResolver'
import seedCities from '@/data/chinaCities.seed.json'
import { aiStatusText, type AiStatus } from '@/utils/aiStatus'
import { summarizeTurn } from '@/utils/turnSummary'
import { RULE_AI_MAX_NEW_BATTLES_PER_TURN, RULE_AI_MAX_ORDERS_PER_TURN,
  WORLD_AI_DEADLINE_MS } from '@/data/gameConfig'
import type { GameOrder } from '@/utils/gameOrders'
import type { ExecutionContext } from '@/utils/gameplayRules'

/** 兜底标记是纯展示提示，不进 ExecutionContext 契约，测试里用交叉类型读取。 */
type FallbackContext = ExecutionContext & { fallback?: 'rule' }

const mocks = vi.hoisted(() => ({
  faction: vi.fn<(...args: unknown[]) => Promise<object>>(),
  batch: vi.fn<(...args: unknown[]) => Promise<object>>(),
  settle: vi.fn<(...args: unknown[]) => Promise<object>>(),
  flavor: vi.fn<(...args: unknown[]) => Promise<object>>(),
  classify: vi.fn<() => { related: Owner[]; unrelated: Owner[] }>(),
  submissions: [] as { orders: GameOrder[]; context?: FallbackContext }[],
}))
vi.mock('@/utils/aiClassify', () => ({ classifyFactions: () => mocks.classify() }))
vi.mock('@/utils/ai', async () => ({
  ...await vi.importActual('@/utils/aiOrderContract'),
  buildFactionContext: () => '', buildMinorContext: () => '',
  decideFaction: mocks.faction, runWorldBatch: mocks.batch, runWorldSettle: mocks.settle,
  flavorBattles: mocks.flavor,
}))
vi.mock('@/utils/troopAnimation', () => ({
  playArcAnimation: vi.fn<() => void>(), playScoutAnimation: vi.fn<() => void>(),
  startBattleAnimation: vi.fn<() => void>(), playCaptureAnimation: vi.fn<() => void>(),
  playDevelopAnimation: vi.fn<() => Promise<void>>(async () => {}),
}))
// 真实调度器 + 记录入队上下文（执行、回执、战果、日期都走真实路径）
vi.mock('@/composables/useGameScheduler', async () => {
  const actual = await vi.importActual<typeof import('@/composables/useGameScheduler')>(
    '@/composables/useGameScheduler')
  return {
    ...actual,
    useGameScheduler: () => {
      const real = actual.useGameScheduler()
      return {
        ...real,
        // 世界指令经 restoreQueue（内部 submit）入队，包在这里才能看到执行上下文
        restoreQueue: (entries: { order: GameOrder; context: ExecutionContext }[]) => {
          for (const entry of entries)
            mocks.submissions.push({ orders: [entry.order], context: entry.context as FallbackContext })
          real.restoreQueue(entries)
        },
      }
    },
  }
})
vi.mock('@/composables/useToast', () => ({ useToast: () => ({ push: vi.fn<(value: unknown) => void>() }) }))

const statuses = () => useGameStore().eventLog.filter((e): e is AiStatus => e.type === 'aiStatus')
const receipts = () => useGameStore().eventLog
  .filter(e => e.type === 'commandReceipt')
const fallbackSubmissions = () => mocks.submissions
  .flatMap(s => (s.context?.fallback === 'rule' ? s.orders.map(order => ({ order, context: s.context! })) : []))

/** 让 faction 处于「本城正被进攻」的守势：势力建议器据此给出 recruit/fortify 等示例。 */
function besiege(faction: Owner, attacker: Owner, id: string): string {
  const store = useGameStore()
  const city = Object.values(store.cities)
    .filter(c => c.owner === faction)
    .sort((a, b) => b.troops - a.troops)[0]!
  const from = Object.values(store.cities).find(c => c.owner === attacker)!
  store.applyEvent({ type: 'battleStart', battleId: id, fromGb: from.gb, targetGb: city.gb,
    fromName: from.name, toName: city.name, attacker, defender: faction })
  return city.gb
}

beforeEach(() => {
  localStorage.clear()
  mocks.submissions.length = 0
  const store = useGameStore()
  store.initWorld()
  store.selectFaction(Owner.SCC)
  registerLocations(seedCities.map(c => ({
    type: 'Feature', properties: { gb: c.gb, name: c.name },
    geometry: { type: 'Point', coordinates: [104, 28] },
  })) as GeoJSON.Feature[], 'gb')
  const scheduler = useGameScheduler()
  scheduler.queue.value = []
  scheduler.status.value = 'idle'
  scheduler.stoppedAt.value = null
  const kernel = useAgentKernel()
  kernel.discardPendingTurn()
  kernel.phase.value = 'idle'
  kernel.resetWaitProgress()
  mocks.classify.mockReset().mockReturnValue({ related: [Owner.YUN], unrelated: [] })
  mocks.faction.mockReset().mockResolvedValue({ orders: [], decisionStatus: { status: 'empty' } })
  mocks.batch.mockReset().mockResolvedValue({ orders: [], errors: [], parseSucceeded: true })
  mocks.settle.mockReset().mockResolvedValue({ narrative: '叙事', newDate: '1931-04-08',
    chatter: [], aiStatus: { status: 'ok' } })
  mocks.flavor.mockReset().mockResolvedValue({})
})

describe('related faction model failure', () => {
  it('补发规则兜底指令：经预检执行并留下回执，状态/摘要标注兜底', async () => {
    besiege(Owner.YUN, Owner.KMT, 'yun-front')
    mocks.faction.mockRejectedValue(new Error('401 Unauthorized'))
    await useAgentKernel().endPlayerTurn()

    const factionStatus = statuses().find(e => e.phase === 'faction')!
    expect(factionStatus).toMatchObject({ status: 'failed', reason: 'request', fallback: 2 })
    expect(factionStatus.fallbackLabels).toHaveLength(2)
    expect(aiStatusText(factionStatus)).toContain('模型失败，已按规则兜底执行 2 条指令')
    // 仍算降级
    expect(factionStatus.status).toBe('failed')

    // 兜底指令带着 fallback 标记入队，且 actor 是被兜底的势力（不是玩家）
    const submitted = fallbackSubmissions()
    expect(submitted).toHaveLength(2)
    expect(submitted.every(s => s.context.actor === Owner.YUN)).toBe(true)
    // 经调度器真实执行 → 有回执（行动点/银粮均已支付，说明过了 checkLiveOrder 预检）
    const yunReceipts = receipts().filter(e => e.faction === Owner.YUN)
    expect(yunReceipts).toHaveLength(2)
    expect(yunReceipts.every(e => e.ok)).toBe(true)
    expect(yunReceipts.map(e => e.label.split(' ')[0]).sort()).toEqual(['fortify', 'recruit'])

    // 进度横幅：多一行「规则兜底 N 条」
    const task = useAgentKernel().worldAiTasks.value.find(t => t.id === 'fallback:rule')
    expect(task).toMatchObject({ label: '规则兜底 2 条', factions: [Owner.YUN] })

    // 回合摘要：降级提示改为「已按规则兜底执行 N 条」而不是「决策缺失」
    const summary = summarizeTurn({
      events: useGameStore().eventLog,
      player: Owner.SCC,
      cities: useGameStore().cities,
    })
    const rows = summary.groups.flatMap(g => g.rows)
    const text = rows.map(r => r.text).join('\n')
    expect(text).toContain('已按规则兜底执行 2 条指令')
    expect(text).not.toContain('决策缺失，不代表主动按兵不动')
    // turnSummary 把兜底单独成行（徽章「规则兜底」），而不是笼统的 AI 降级行
    const fallbackRow = rows.find(r => r.badge === '规则兜底')!
    expect(fallbackRow.important).toBe(true)
    expect(fallbackRow.text).toMatch(/^滇系模型失败，已按规则兜底执行 2 条指令（.+）$/)
  })

  it('合法空计划不介入：不产生任何兜底指令', async () => {
    besiege(Owner.YUN, Owner.KMT, 'yun-front')
    mocks.faction.mockResolvedValue({ orders: [], decisionStatus: { status: 'empty' } })
    await useAgentKernel().endPlayerTurn()

    const factionStatus = statuses().find(e => e.phase === 'faction')!
    expect(factionStatus).toMatchObject({ status: 'empty' })
    expect(factionStatus.fallback).toBeUndefined()
    expect(aiStatusText(factionStatus)).toContain('有效回复，无行动计划')
    expect(fallbackSubmissions()).toEqual([])
    expect(useAgentKernel().worldAiTasks.value.some(t => t.id === 'fallback:rule')).toBe(false)
  })

  it('部分指令被预检拒绝（partial/filtered）不介入', async () => {
    besiege(Owner.YUN, Owner.KMT, 'yun-front')
    mocks.faction.mockResolvedValue({ orders: [],
      decisionStatus: { status: 'partial', reason: 'filtered' } })
    await useAgentKernel().endPlayerTurn()

    const factionStatus = statuses().find(e => e.phase === 'faction')!
    expect(factionStatus).toMatchObject({ status: 'partial', reason: 'filtered' })
    expect(factionStatus.fallback).toBeUndefined()
    expect(fallbackSubmissions()).toEqual([])
  })

  it('用户停止等待（cancelled）不兜底，保留已完成计划', async () => {
    besiege(Owner.YUN, Owner.KMT, 'yun-front')
    mocks.faction.mockImplementation(() => new Promise(() => {}))
    const kernel = useAgentKernel()
    const turn = kernel.endPlayerTurn()
    for (let i = 0; i < 30; i++) await Promise.resolve()
    expect(kernel.stopAiWaiting()).toBe(true)
    await turn

    const factionStatus = statuses().find(e => e.phase === 'faction')!
    expect(factionStatus).toMatchObject({ status: 'failed', reason: 'cancelled' })
    expect(factionStatus.fallback).toBeUndefined()
    expect(aiStatusText(factionStatus)).toContain('已停止等待')
    expect(fallbackSubmissions()).toEqual([])
    expect(useGameStore().eventLog.filter(e => e.type === 'dateAdvance')).toHaveLength(1)
  })

  it('行动点耗尽时兜底被预检/预算拒绝：0 条且文案说明未找到可执行指令', async () => {
    besiege(Owner.YUN, Owner.KMT, 'yun-front')
    useGameStore().applyEvent({ type: 'actionSpent', faction: Owner.YUN, amount: 6 })
    expect(useGameStore().getActionPoints(Owner.YUN)).toBe(0)
    mocks.faction.mockRejectedValue(new Error('502'))
    await useAgentKernel().endPlayerTurn()

    const factionStatus = statuses().find(e => e.phase === 'faction')!
    expect(factionStatus).toMatchObject({ status: 'failed', reason: 'request', fallback: 0 })
    expect(aiStatusText(factionStatus)).toContain('未找到可执行指令')
    expect(fallbackSubmissions()).toEqual([])
    expect(receipts().filter(e => e.faction === Owner.YUN)).toEqual([])
  })

  it.each(['format', 'missing'] as const)('回复不可解析 / 结果缺失（%s）同样触发兜底', async reason => {
    besiege(Owner.YUN, Owner.KMT, 'yun-front')
    mocks.faction.mockResolvedValue({ orders: [], errors: [],
      decisionStatus: { status: 'failed', reason } })
    await useAgentKernel().endPlayerTurn()

    const factionStatus = statuses().find(e => e.phase === 'faction')!
    expect(factionStatus).toMatchObject({ status: 'failed', reason, fallback: 2 })
    expect(fallbackSubmissions()).toHaveLength(2)
    expect(receipts().filter(e => e.faction === Owner.YUN && e.ok)).toHaveLength(2)
  })

  it('超时（timeout）也兜底，世界仍推进一次日期', async () => {
    vi.useFakeTimers()
    try {
      besiege(Owner.YUN, Owner.KMT, 'yun-front')
      mocks.faction.mockImplementation(() => new Promise(() => {}))
      const kernel = useAgentKernel()
      const turn = kernel.endPlayerTurn()
      for (let i = 0; i < 30; i++) await Promise.resolve()
      await vi.advanceTimersByTimeAsync(WORLD_AI_DEADLINE_MS)
      vi.useRealTimers()
      await turn

      const factionStatus = statuses().find(e => e.phase === 'faction')!
      expect(factionStatus).toMatchObject({ status: 'failed', reason: 'timeout', fallback: 2 })
      expect(fallbackSubmissions()).toHaveLength(2)
      expect(useGameStore().eventLog.filter(e => e.type === 'dateAdvance')).toHaveLength(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it('多家同时失败时兜底总量受 RULE_AI_MAX_ORDERS_PER_TURN 收敛', async () => {
    mocks.classify.mockReturnValue({ related: [Owner.YUN, Owner.MA], unrelated: [] })
    besiege(Owner.YUN, Owner.KMT, 'yun-front')
    besiege(Owner.MA, Owner.KMT, 'ma-front')
    mocks.faction.mockRejectedValue(new Error('502'))
    await useAgentKernel().endPlayerTurn()

    const fallbackStatuses = statuses().filter(e => e.phase === 'faction' && e.fallback !== undefined)
    expect(fallbackStatuses).toHaveLength(2)
    expect(fallbackSubmissions().length).toBeLessThanOrEqual(RULE_AI_MAX_ORDERS_PER_TURN)
    expect(fallbackSubmissions()).toHaveLength(3)
    expect(fallbackStatuses.reduce((n, e) => n + (e.fallback ?? 0), 0)).toBe(3)
    // battle 上限：兜底不重复开新战线（这里全是内政/整备，没有 battle）
    expect(fallbackSubmissions().some(s => s.order.order === 'battle')).toBe(false)
  })
})

describe('world batch model failure', () => {
  it('批量失败 → llmMinor 走 decideRuleMinorFactions 兜底', async () => {
    mocks.classify.mockReturnValue({ related: [], unrelated: [Owner.KMT, Owner.NEA] })
    mocks.batch.mockRejectedValue(new Error('502'))
    await useAgentKernel().endPlayerTurn()

    const batchStatus = statuses().find(e => e.phase === 'batch')!
    expect(batchStatus).toMatchObject({ status: 'failed', reason: 'request' })
    expect(batchStatus.fallback).toBeGreaterThan(0)
    expect(aiStatusText(batchStatus)).toContain('模型失败，已按规则兜底执行')
    const submitted = fallbackSubmissions()
    expect(submitted.length).toBe(batchStatus.fallback)
    expect(submitted.every(s => (batchStatus.factions as string[]).includes(s.context.actor!))).toBe(true)
    expect(batchStatus.fallbackLabels).toHaveLength(batchStatus.fallback!)
    expect(submitted.length).toBeLessThanOrEqual(RULE_AI_MAX_ORDERS_PER_TURN)
    // 新战斗（若有）同样受 RULE_AI_MAX_NEW_BATTLES_PER_TURN 约束
    expect(submitted.filter(s => s.order.order === 'battle').length)
      .toBeLessThanOrEqual(RULE_AI_MAX_NEW_BATTLES_PER_TURN)
  })

  it('批量合法空计划不介入', async () => {
    mocks.classify.mockReturnValue({ related: [], unrelated: [Owner.KMT, Owner.NEA] })
    await useAgentKernel().endPlayerTurn()
    const batchStatus = statuses().find(e => e.phase === 'batch')!
    expect(batchStatus).toMatchObject({ status: 'empty' })
    expect(batchStatus.fallback).toBeUndefined()
    expect(fallbackSubmissions()).toEqual([])
  })
})
