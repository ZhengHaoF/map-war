/**
 * 常驻状态栏（StatusBar）单测。
 * 覆盖：银库/粮仓/行动点取自现有 store 与既有经济公式；结束时回合调用与指挥面板
 * 同一个处理函数（useEndTurn 的单个导出）；推演进行中禁用并显示进度文案；
 * 行动点为 0 仍可结束回合（既有设计）。
 */
import { mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'
import StatusBar from '@/components/StatusBar.vue'
import PlayerAiPanel from '@/components/PlayerAiPanel.vue'
import { useGameStore } from '@/stores/game'
import { useAgentKernel } from '@/composables/useAgentKernel'
import { useGameScheduler } from '@/composables/useGameScheduler'
import { computeFactionEconomy } from '@/utils/economy'
import { ACTION_POINTS_PER_TURN } from '@/data/gameConfig'
import { OWNER_LABELS, Owner } from '@/data/owners'
import * as endTurnApi from '@/composables/useEndTurn'

vi.mock('@/composables/useToast', () => ({ useToast: () => ({ push: vi.fn<() => void>() }) }))

const stubs = { GameModal: { template: '<div><slot /></div>' }, WorldProgressBanner: true }

function world(): void {
  const store = useGameStore()
  store.initWorld()
  store.selectFaction(Owner.SCC)
  const scheduler = useGameScheduler()
  scheduler.status.value = 'idle'
  scheduler.queue.value = []
  const kernel = useAgentKernel()
  kernel.loading.value = false
  kernel.progress.value = ''
  kernel.turnSummary.value = null
}

beforeEach(world)
afterEach(() => { vi.restoreAllMocks() })

describe('StatusBar 常驻数值', () => {
  it('renders faction, treasury, granary and action points from the store', () => {
    const store = useGameStore()
    const wrapper = mount(StatusBar)

    expect(wrapper.find('[data-testid="status-bar"]').exists()).toBe(true)
    expect(wrapper.get('[data-testid="status-bar-faction"]').text()).toBe(OWNER_LABELS[Owner.SCC])

    const treasury = wrapper.get('[data-testid="status-bar-treasury"]').text()
    expect(treasury).toContain(String(store.getTreasury(Owner.SCC)))
    expect(treasury).toContain('万银')

    const granary = wrapper.get('[data-testid="status-bar-granary"]').text()
    expect(granary).toContain(String(store.getGranary(Owner.SCC)))
    expect(granary).toContain('万石')

    const points = wrapper.get('[data-testid="status-bar-action-points"]').text()
    expect(points).toContain(String(store.getActionPoints(Owner.SCC)))
    expect(points).toContain(`/${ACTION_POINTS_PER_TURN}`)

    // 数值区是可被读屏播报的状态区
    expect(wrapper.get('[data-testid="status-bar-stats"]').attributes('role')).toBe('status')
    wrapper.unmount()
  })

  it('shows per-turn net silver and food from the shared economy formula', () => {
    const store = useGameStore()
    const wrapper = mount(StatusBar)
    const eco = computeFactionEconomy(store.cities, Owner.SCC, store.turnCount)
    const net = (v: number) => `${Math.round(v * 10) / 10}/回合`
    expect(wrapper.get('[data-testid="status-bar-treasury"]').text()).toContain(net(eco.silverNet))
    expect(wrapper.get('[data-testid="status-bar-granary"]').text()).toContain(net(eco.foodNet))
    wrapper.unmount()
  })

  it('stays hidden before a faction is chosen and after the game is over', async () => {
    const store = useGameStore()
    store.initWorld()
    const hidden = mount(StatusBar)
    expect(hidden.find('[data-testid="status-bar"]').exists()).toBe(false)

    store.selectFaction(Owner.SCC)
    await nextTick()
    expect(hidden.find('[data-testid="status-bar"]').exists()).toBe(true)

    store.gameOver = { ended: true, winner: Owner.SCC, reason: 'allEnemiesDefeated', endedAt: '1932-01-01' }
    await nextTick()
    expect(hidden.find('[data-testid="status-bar"]').exists()).toBe(false)
    hidden.unmount()
  })
})

describe('StatusBar 结束回合', () => {
  it('clicking it runs the same handler the command panel uses', async () => {
    const spy = vi.spyOn(endTurnApi, 'endPlayerTurn').mockResolvedValue('committed')

    const bar = mount(StatusBar)
    await bar.get('[data-testid="status-bar-end-turn"]').trigger('click')
    bar.unmount()

    // 指挥面板的「结束回合」也接到同一个导出函数上（没有第二份实现）
    const panel = mount(PlayerAiPanel, { props: { visible: true }, global: { stubs } })
    const panelButton = panel.findAll('button').find((b) => b.text() === '结束回合')
    expect(panelButton).toBeDefined()
    await panelButton!.trigger('click')
    panel.unmount()

    expect(spy).toHaveBeenCalledTimes(2)
  })

  it('is disabled and shows the running progress while a world turn is executing', async () => {
    const kernel = useAgentKernel()
    kernel.loading.value = true
    kernel.progress.value = '执行 12 条指令…'

    const wrapper = mount(StatusBar)
    const button = wrapper.get('[data-testid="status-bar-end-turn"]')
    expect(button.attributes('disabled')).toBeDefined()
    expect(button.text()).toContain('执行 12 条指令…')

    kernel.loading.value = false
    await nextTick()
    expect(button.attributes('disabled')).toBeUndefined()
    expect(button.text()).toContain('结束回合')
    wrapper.unmount()
  })

  it('is disabled while the scheduler is still playing accepted orders', () => {
    const scheduler = useGameScheduler()
    scheduler.status.value = 'running'
    const wrapper = mount(StatusBar)
    expect(wrapper.get('[data-testid="status-bar-end-turn"]').attributes('disabled')).toBeDefined()
    scheduler.status.value = 'idle'
    wrapper.unmount()
  })

  it('still allows ending the turn when action points are exhausted', () => {
    const store = useGameStore()
    vi.spyOn(store, 'getActionPoints').mockReturnValue(0)
    const wrapper = mount(StatusBar)
    expect(wrapper.get('[data-testid="status-bar-action-points"]').text()).toContain('0/')
    expect(wrapper.get('[data-testid="status-bar-end-turn"]').attributes('disabled')).toBeUndefined()
    wrapper.unmount()
  })
})
