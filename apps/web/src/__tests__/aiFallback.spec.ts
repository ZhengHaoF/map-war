import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import { Owner } from '@/data/owners'
import { useGameStore } from '@/stores/game'
import { useAgentKernel } from '@/composables/useAgentKernel'
import { aiStatusText, type AiStatus } from '@/utils/aiStatus'
import { buildEventHistory } from '@/utils/aiHistory'
import { summarizeTurn } from '@/utils/turnSummary'
import { clearLocations, registerLocations } from '@/utils/locationResolver'
import seedCities from '@/data/chinaCities.seed.json'
import TurnSummaryModal from '@/components/TurnSummaryModal.vue'
import { runWorldSettle } from '@/utils/ai/worldAi'
import { flavorBattles } from '@/utils/ai/battleFlavorAi'
import { decideFaction } from '@/utils/ai/factionAi'
import type { BattleInfo } from '@/stores/game'
import type { BaseResult } from '@/utils/battleFormula'
import type { GameOrder } from '@/utils/gameOrders'

const mocks = vi.hoisted(() => ({
  faction: vi.fn<() => Promise<object>>(), batch: vi.fn<() => Promise<object>>(),
  settle: vi.fn<() => Promise<object>>(), call: vi.fn<() => Promise<unknown>>(),
  invoke: vi.fn<() => Promise<object>>(), toast: vi.fn<(value: unknown) => void>(),
  submit: vi.fn<(orders: GameOrder[], context: object) => void>(),
  advance: vi.fn<() => Promise<void>>(),
  // advance 桩会 splice 掉 mocks.submit.mock.calls，兜底测试另存一份入队记录
  submitted: [] as { orders: GameOrder[]; context: { fallback?: string; actor?: Owner } }[],
}))
vi.mock('@/utils/ai', async () => ({
  ...await vi.importActual('@/utils/aiOrderContract'),
  buildFactionContext: () => '', buildMinorContext: () => '',
  decideFaction: mocks.faction, runWorldBatch: mocks.batch, runWorldSettle: mocks.settle,
}))
vi.mock('@/utils/ai/client', () => ({ callLlm: mocks.call }))
vi.mock('@/utils/ai/invoke', () => ({ invokeAgentDecision: mocks.invoke }))
vi.mock('@/utils/aiClassify', () => ({
  classifyFactions: () => ({ related: [Owner.YUN], unrelated: [Owner.KMT, Owner.NEA] }),
}))
vi.mock('@/composables/useGameScheduler', async () => {
  const { ref } = await import('vue')
  return { useGameScheduler: () => ({ submit: mocks.submit, advance: mocks.advance,
    settleActiveBattles: async () => {},
    status: ref('idle'), queue: ref([]), stoppedAt: ref(null), executionResults: ref([]),
    // 契约桩：提交记录即队列（advance 会消费 submit 记录），暂停/恢复不在本文件覆盖
    detachQueue: () => [],
    restoreQueue: (entries: { order: GameOrder; context: object }[]) => {
      for (const e of entries) mocks.submit([e.order], e.context)
    } }) }
})
vi.mock('@/composables/useDiplomacyBus', () => ({ useDiplomacyBus: () => ({}) }))
vi.mock('@/composables/useToast', () => ({ useToast: () => ({ push: mocks.toast }) }))
const raw = (value: unknown) => ({ choices: [{ message: { content: JSON.stringify(value) } }] })
beforeEach(() => {
  vi.clearAllMocks()
  const store = useGameStore()
  store.initWorld()
  store.selectFaction(Owner.SCC)
  mocks.faction.mockResolvedValue({ orders: [] })
  mocks.batch.mockResolvedValue({ orders: [], errors: [], parseSucceeded: true })
  mocks.settle.mockResolvedValue({ narrative: '正常叙事', newDate: '1931-04-08', chatter: [], aiStatus: { status: 'ok' } })
  mocks.advance.mockImplementation(async () => {
    for (const [orders] of mocks.submit.mock.calls.splice(0)) {
      for (const o of orders) if (o.order === 'setCurrentDate')
        store.applyEvent({ type: 'dateAdvance', date: o.date! })
    }
  })
})
const statuses = () => useGameStore().eventLog.filter((e): e is AiStatus => e.type === 'aiStatus')
describe('world turn degradation ledger', () => {
  it('records failed faction and batch separately, settles economy/date once and warns', async () => {
    mocks.faction.mockRejectedValue(new Error('provider details should not be saved'))
    mocks.batch.mockRejectedValue(new Error('401'))
    await useAgentKernel().endPlayerTurn()
    // 兜底条数（fallback/fallbackLabels）单独断言：本夹具未注册位置，initiative/规则池拿不到合法指令
    expect(statuses().map(e => ({ type: e.type, phase: e.phase, factions: e.factions,
      status: e.status, reason: e.reason }))).toEqual([
      { type: 'aiStatus', phase: 'faction', factions: [Owner.YUN], status: 'failed', reason: 'request' },
      { type: 'aiStatus', phase: 'batch', factions: [Owner.KMT, Owner.NEA], status: 'failed', reason: 'request' },
      { type: 'aiStatus', phase: 'settlement', factions: [], status: 'ok' },
    ])
    expect(statuses().slice(0, 2).map(e => e.fallback)).toEqual([0, 0])
    const store = useGameStore()
    expect(store.currentDate).toBe('1931-04-08')
    expect(store.turnCount).toBe(1)
    expect(store.eventLog.filter(e => e.type === 'economicTick')).toHaveLength(1)
    expect(store.eventLog.filter(e => e.type === 'dateAdvance')).toHaveLength(1)
    expect(JSON.stringify(statuses())).not.toContain('provider details')
    expect(mocks.toast).toHaveBeenLastCalledWith(expect.objectContaining({ title: '回合结束（AI 降级）' }))
    // 降级口径已改：模型失败 → 说明已按规则兜底，不再是「决策缺失，不代表主动按兵不动」
    expect(buildEventHistory()).toContain('模型失败，已按规则兜底')
    expect(buildEventHistory()).not.toContain('决策缺失，不代表主动按兵不动')
  })
  it('valid empty decisions remain distinguishable and do not produce a warning', async () => {
    await useAgentKernel().endPlayerTurn()
    expect(statuses().map(e => e.status)).toEqual(['empty', 'empty', 'ok'])
    expect(mocks.toast).toHaveBeenLastCalledWith(expect.objectContaining({ title: '回合结束', tone: 'green' }))
  })
  it('marks unparseable batch and faction responses instead of voluntary inactivity', async () => {
    mocks.faction.mockResolvedValue({ orders: [], decisionStatus: { status: 'failed', reason: 'format' } })
    mocks.batch.mockResolvedValue({ orders: [], errors: [], parseSucceeded: false })
    await useAgentKernel().endPlayerTurn()
    expect(statuses().slice(0, 2).every(e => e.status === 'failed' && e.reason === 'format')).toBe(true)
  })
  it('marks filtered batch plans and only submits accepted orders', async () => {
    mocks.batch.mockResolvedValue({ orders: [{ order: 'recruit', gb: 'bad', actor: '未知' }],
      errors: [['bad']], parseSucceeded: true })
    await useAgentKernel().endPlayerTurn()
    expect(statuses()).toContainEqual(expect.objectContaining({ phase: 'batch', status: 'partial', reason: 'filtered' }))
  })
  it('persists the advisory ledger without changing balances during replay', async () => {
    const store = useGameStore()
    const before = store.getSnapshot()
    const status: AiStatus = { type: 'aiStatus', phase: 'faction', factions: [Owner.YUN], status: 'failed', reason: 'request' }
    store.applyEvent(status)
    expect(store.getSnapshot()).toEqual(before)
    expect(store.save('ledger')).toBe(true)
    store.applyEvent({ type: 'treasuryChange', faction: Owner.SCC, delta: -10 })
    expect(store.load('ledger')).toBe(true)
    expect(store.getSnapshot()).toEqual(before)
    expect(store.eventLog).toContainEqual(status)
  })
  it('shows a persistent warning and missing faction name in the summary', () => {
    const event: AiStatus = { type: 'aiStatus', phase: 'faction', factions: [Owner.YUN], status: 'failed', reason: 'request' }
    const wrapper = mount(TurnSummaryModal, { props: { visible: true, events: [event] },
      global: { stubs: { GameModal: { template: '<div><slot /></div>' } } } })
    expect(wrapper.get('[role="alert"]').text()).toContain('AI 降级')
    expect(wrapper.text()).toContain('滇系决策')
    expect(wrapper.text()).toContain('不自动重跑')
    wrapper.unmount()
  })
  it('does not show a degradation banner for successful empty decisions', () => {
    const event: AiStatus = { type: 'aiStatus', phase: 'faction', factions: [Owner.YUN], status: 'empty' }
    const wrapper = mount(TurnSummaryModal, { props: { visible: true, events: [event] },
      global: { stubs: { GameModal: { template: '<div><slot /></div>' } } } })
    expect(wrapper.find('[role="alert"]').exists()).toBe(false)
    expect(aiStatusText(event)).toContain('有效回复，无行动计划')
    wrapper.unmount()
  })
  it('prevents two end-turn calls while the first is in flight', async () => {
    let resolve!: (value: object) => void
    mocks.faction.mockImplementation(() => new Promise(r => { resolve = r }))
    const first = useAgentKernel().endPlayerTurn()
    await vi.waitFor(() => expect(mocks.faction).toHaveBeenCalled())
    await useAgentKernel().endPlayerTurn()
    resolve({ orders: [] })
    await first
    expect(useGameStore().eventLog.filter(e => e.type === 'economicTick')).toHaveLength(1)
  })
})
/**
 * W3：模型失败 / 超时 / 格式错误 / 结果缺失时的规则兜底（LLM_FAILURE_RULE_FALLBACK）。
 * 桩与上文一致（模型与调度器均打桩）；额外注册位置表，让 checkLiveOrder 预检能解析城市。
 */
describe('LLM failure rule fallback', () => {
  const submitCalls = () => mocks.submitted
  const worldOrders = () => submitCalls().flatMap(({ orders }) => orders)
    .filter(o => o.order !== 'setCurrentDate')
  const fallbackCalls = () => submitCalls().filter(({ context }) => context?.fallback === 'rule')
  const fallbackOrders = () => fallbackCalls().flatMap(({ orders }) => orders)
  const flush = async () => { for (let i = 0; i < 30; i++) await Promise.resolve() }
  /** 让滇系处于「本城正被进攻」的守势：势力建议器据此给出征兵/筑防等可执行示例。 */
  const besiegeYun = (id: string) => {
    const store = useGameStore()
    const city = Object.values(store.cities).filter(c => c.owner === Owner.YUN)
      .sort((a, b) => b.troops - a.troops)[0]!
    const from = Object.values(store.cities).find(c => c.owner === Owner.KMT)!
    store.applyEvent({ type: 'battleStart', battleId: id, fromGb: from.gb, targetGb: city.gb,
      fromName: from.name, toName: city.name, attacker: Owner.KMT, defender: Owner.YUN })
  }
  beforeEach(() => {
    mocks.submitted.length = 0
    mocks.submit.mockImplementation((orders, context) => {
      mocks.submitted.push({ orders, context: context as { fallback?: string; actor?: Owner } })
    })
    registerLocations(seedCities.map(c => ({
      type: 'Feature', properties: { gb: c.gb, name: c.name },
      geometry: { type: 'Point', coordinates: [104, 28] },
    })) as GeoJSON.Feature[], 'gb')
  })
  afterEach(() => { clearLocations() })

  it('a) 请求失败（401 / 抛错）→ 相关势力按 initiative 示例兜底并带标记', async () => {
    besiegeYun('yun-front')
    mocks.faction.mockRejectedValue(new Error('401 Unauthorized'))
    await useAgentKernel().endPlayerTurn()

    const status = statuses().find(e => e.phase === 'faction')!
    expect(status).toMatchObject({ status: 'failed', reason: 'request', fallback: 2 })
    expect(aiStatusText(status)).toContain('模型失败，已按规则兜底执行 2 条指令')
    // ≤ 2 条、无 battle，且都带 fallback: 'rule' 标记与正确 actor
    const fallback = fallbackOrders()
    expect(fallback).toHaveLength(2)
    expect(fallback.map(o => o.order).sort()).toEqual(['fortify', 'recruit'])
    expect(fallbackCalls().every(({ context }) => context.actor === Owner.YUN)).toBe(true)
  })

  it('a2) 回复不可解析（format）→ 同样兜底', async () => {
    besiegeYun('yun-front')
    mocks.faction.mockResolvedValue({ orders: [], errors: [],
      decisionStatus: { status: 'failed', reason: 'format' } })
    await useAgentKernel().endPlayerTurn()
    const status = statuses().find(e => e.phase === 'faction')!
    expect(status).toMatchObject({ status: 'failed', reason: 'format', fallback: 2 })
    expect(fallbackOrders()).toHaveLength(2)
  })

  it('b) 合法空计划 → 不产生任何兜底指令', async () => {
    besiegeYun('yun-front')
    mocks.faction.mockResolvedValue({ orders: [], errors: [], parseSucceeded: true })
    await useAgentKernel().endPlayerTurn()
    const status = statuses().find(e => e.phase === 'faction')!
    expect(status).toMatchObject({ status: 'empty' })
    expect(status.fallback).toBeUndefined()
    expect(fallbackOrders()).toEqual([])
    expect(worldOrders()).toEqual([])
  })

  it('d) 用户停止等待（cancelled）→ 不兜底，仍推进一次日期', async () => {
    besiegeYun('yun-front')
    mocks.faction.mockImplementation(() => new Promise(() => {}))
    const kernel = useAgentKernel()
    const turn = kernel.endPlayerTurn()
    await flush()
    expect(kernel.stopAiWaiting()).toBe(true)
    await turn
    const status = statuses().find(e => e.phase === 'faction')!
    expect(status).toMatchObject({ status: 'failed', reason: 'cancelled' })
    expect(status.fallback).toBeUndefined()
    expect(fallbackOrders()).toEqual([])
    expect(useGameStore().eventLog.filter(e => e.type === 'dateAdvance')).toHaveLength(1)
  })

  it('e) 世界批量失败 → llmMinor 走 decideRuleMinorFactions 兜底', async () => {
    mocks.batch.mockRejectedValue(new Error('502'))
    await useAgentKernel().endPlayerTurn()
    const status = statuses().find(e => e.phase === 'batch')!
    expect(status).toMatchObject({ status: 'failed', reason: 'request' })
    expect(status.fallback).toBeGreaterThan(0)
    expect(status.fallbackLabels).toHaveLength(status.fallback!)
    const fallback = fallbackOrders()
    expect(fallback.length).toBe(status.fallback)
    expect(fallback.length).toBeLessThanOrEqual(3) // 全局兜底预算 RULE_AI_MAX_ORDERS_PER_TURN
    expect(fallback.filter(o => o.order === 'battle').length).toBeLessThanOrEqual(1)
    const actors = fallbackCalls().map(({ context }) => context.actor)
    expect(actors.every(actor => actor === Owner.KMT || actor === Owner.NEA)).toBe(true)
  })

  it('摘要把兜底写成「规则兜底」行，而不是「决策缺失」', () => {
    const store = useGameStore()
    const status: AiStatus = { type: 'aiStatus', phase: 'faction', factions: [Owner.YUN],
      status: 'failed', reason: 'request', fallback: 2,
      fallbackLabels: ['征兵 · 昆明市', '筑防 · 昆明市'] }
    const summary = summarizeTurn({ events: [status], player: Owner.SCC, cities: store.cities })
    const rows = summary.groups.flatMap(g => g.rows)
    expect(rows).toContainEqual({ badge: '规则兜底', important: true,
      text: '滇系模型失败，已按规则兜底执行 2 条指令（征兵 · 昆明市；筑防 · 昆明市）' })
    expect(rows.map(r => r.text).join('\n')).not.toContain('决策缺失')
  })
})

describe('fallback modules', () => {
  it.each(['request', 'format'] as const)('reports settlement %s failure and deterministic next date', async reason => {
    if (reason === 'request') mocks.call.mockRejectedValue(new Error('offline'))
    else mocks.call.mockResolvedValue(raw({ newDate: '1931-04-30', chatter: [{ from: 'x', content: 'fake' }] }))
    const result = await runWorldSettle('1931-04-01')
    expect(result.aiStatus).toEqual({ status: 'failed', reason })
    expect(result.newDate).toBe('1931-04-08')
    expect(result.chatter).toEqual([])
    expect(result.narrative).toContain('未取得有效回复')
  })
  it('valid settlement narrative does not get marked degraded', async () => {
    mocks.call.mockResolvedValue(raw({ narrative: '正常叙事', newDate: '1931-04-08', chatter: [] }))
    expect((await runWorldSettle('1931-04-01')).aiStatus).toEqual({ status: 'ok' })
  })
  it('faction parse failure has an explicit decision status', async () => {
    mocks.invoke.mockResolvedValue({ orders: [], errors: [], parseSucceeded: false })
    expect((await decideFaction(Owner.YUN, '')).decisionStatus).toEqual({ status: 'failed', reason: 'format' })
  })
  it('valid faction empty plan is not a parse failure', async () => {
    mocks.invoke.mockResolvedValue({ orders: [], errors: [], raw: raw({ orders: [] }), parseSucceeded: true })
    expect((await decideFaction(Owner.YUN, '')).decisionStatus).toEqual({ status: 'empty' })
  })
  const battle = { id: 'b1', from: '156510100', to: '156511500', fromName: '成都', toName: '宜宾',
    attacker: Owner.SCC, defender: Owner.YUN } as BattleInfo
  const bases = new Map([['b1', { attackerLoss: 1, defenderLoss: 1 } as BaseResult]])
  it.each(['request', 'format'] as const)('reports battle flavor %s failure without throwing', async reason => {
    if (reason === 'request') mocks.call.mockRejectedValue(new Error('offline'))
    else mocks.call.mockResolvedValue(raw({ wrong: [] }))
    const report = vi.fn<(value: Pick<AiStatus, 'status' | 'reason'>) => void>()
    expect(await flavorBattles([battle], bases, report)).toEqual({})
    expect(report).toHaveBeenCalledWith({ status: 'failed', reason })
  })
  it('marks missing battle entries, but accepts valid empty events', async () => {
    const report = vi.fn<(value: Pick<AiStatus, 'status' | 'reason'>) => void>()
    mocks.call.mockResolvedValueOnce(raw({ results: [] }))
    await flavorBattles([battle], bases, report)
    expect(report).toHaveBeenLastCalledWith({ status: 'partial', reason: 'missing' })
    mocks.call.mockResolvedValueOnce(raw({ results: [{ battleId: 'b1', events: [], narrative: '静' }] }))
    expect(await flavorBattles([battle], bases, report)).toEqual({ b1: { events: [], narrative: '静' } })
    expect(report).toHaveBeenLastCalledWith({ status: 'ok' })
  })
})
