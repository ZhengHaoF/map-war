import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import PlayerStatusPanel from '@/components/PlayerStatusPanel.vue'
import { useGameStore } from '@/stores/game'
import { Owner } from '@/data/owners'
import {
  factionGoalId,
  getFactionGoalDef,
  goalDeadlineOf,
  goalPenaltyOf,
  goalRewardOf,
} from '@/data/factionGoals'

const CHENGDU = '156510100'
const CHONGQING = '156500000'
const NANJING = '156320100'
/** SHX：坐镇太原 + 晋阳实业（总工业 180）+ 争冀陕门户 */
const TAIYUAN = '156140100'
const SHIJIAZHUANG = '156130100'

const stubs = {
  GameModal: { template: '<div><slot /></div>' },
  EventLogPanel: true,
}

function mountPanel() {
  return mount(PlayerStatusPanel, {
    props: { visible: true },
    global: { stubs },
  })
}

function neutraliseAll(): void {
  const store = useGameStore()
  for (const city of Object.values(store.cities)) city.owner = Owner.NEUTRAL
}

function giveCity(gb: string, owner: Owner): void {
  const store = useGameStore()
  const city = store.cities[gb]
  if (city) city.owner = owner
}

function setupFaction(faction: Owner) {
  const store = useGameStore()
  store.initWorld()
  store.selectFaction(faction)
  return store
}


function goalDeadline(faction: Owner): number {
  return goalDeadlineOf(getFactionGoalDef(faction)!)
}

function goalTermsText(faction: Owner): string {
  const def = getFactionGoalDef(faction)!
  const reward = goalRewardOf(def)
  const penalty = goalPenaltyOf(def)
  return (
    `达成：银 +${reward.treasury} 万、首都士气 +${reward.morale}；` +
    `过期：银 -${penalty.treasury} 万、士气 -${penalty.morale}`
  )
}

/** 写一条 goalResolved 结算记录（真实走 applyEvent，与 kernel 落库同路） */
function resolveGoal(faction: Owner, outcome: 'completed' | 'expired'): void {
  const store = useGameStore()
  store.applyEvent({
    type: 'goalResolved',
    faction,
    goalId: factionGoalId(faction),
    outcome,
    turn: store.turnCount,
    date: store.currentDate,
  })
}

describe('PlayerStatusPanel 战略目标', () => {
  it('SCC 显示中期目标进度卡：标题、计数、进度条与三步清单', () => {
    setupFaction(Owner.SCC)
    neutraliseAll()
    giveCity(CHENGDU, Owner.SCC)
    giveCity(CHONGQING, Owner.NEUTRAL)
    // 重庆保持中立：仅首步「底定成都」达成，补给步未达 24 城

    const wrapper = mountPanel()
    const section = wrapper.get('.psp-goals')

    expect(section.text()).toContain('战略目标')
    expect(section.text()).toContain('1/3')
    expect(section.text()).toContain('天府之国 · 先统巴蜀')
    expect(wrapper.get('[role="progressbar"]').attributes('aria-valuenow')).toBe('33')
    expect(wrapper.get('.goal-bar-fill').attributes('style')).toContain('width: 33%')

    const steps = wrapper.findAll('.goal-steps li')
    expect(steps).toHaveLength(3)
    expect(steps[0]!.classes()).toContain('done')
    expect(steps[0]!.text()).toContain('底定成都')
    expect(steps[0]!.text()).toContain('已达成')
    expect(steps[0]!.text()).toContain('已保有')
    expect(steps[1]!.classes()).not.toContain('done')
    expect(steps[1]!.text()).toContain('东下重庆')
    expect(steps[1]!.text()).toContain('待完成')
    expect(steps[1]!.text()).toContain('未保有')
    expect(steps[2]!.text()).toContain('全川补给通畅')
    expect(steps[2]!.text()).toContain('待完成')
    expect(steps[2]!.text()).toContain('补给通畅')
    wrapper.unmount()
  })

  it('KMT 显示目标进度，且银库步骤吃到实时国库（9000 ≥ 8500 达成）', () => {
    const store = setupFaction(Owner.KMT)
    neutraliseAll()
    giveCity(NANJING, Owner.KMT)
    // treasuryChange 单次增量被钳制到 ±500，分批补到 9000（≥8500 目标）
    while (store.getTreasury(Owner.KMT) < 9000) {
      store.applyEvent({
        type: 'treasuryChange',
        faction: Owner.KMT,
        delta: Math.min(500, 9000 - store.getTreasury(Owner.KMT)),
      })
    }
    // 南京已保有 + 银库已达标 = 2/3；城池数 1/205 未达标

    const wrapper = mountPanel()
    const section = wrapper.get('.psp-goals')

    expect(section.text()).toContain('巩固首都 · 统一全国')
    expect(section.text()).toContain('2/3')
    expect(wrapper.get('[role="progressbar"]').attributes('aria-valuenow')).toBe('67')
    expect(wrapper.get('.goal-bar-fill').attributes('style')).toContain('width: 67%')

    const steps = wrapper.findAll('.goal-steps li')
    expect(steps).toHaveLength(3)
    expect(steps[0]!.text()).toContain('巩固首都南京')
    expect(steps[0]!.text()).toContain('已达成')
    expect(steps[1]!.text()).toContain('待完成')
    expect(steps[1]!.text()).toContain('城池 1 / 205')
    expect(steps[2]!.classes()).toContain('done')
    expect(steps[2]!.text()).toContain('国库充盈')
    expect(steps[2]!.text()).toContain('银库 9000 / 8500')
    wrapper.unmount()
  })

  it('未择势力时不渲染战略目标节，其余分区照常', () => {
    const store = useGameStore()
    store.initWorld()

    const wrapper = mountPanel()
    expect(wrapper.find('.psp-goals').exists()).toBe(false)
    expect(wrapper.text()).not.toContain('天府之国')
    expect(wrapper.text()).toContain('领土总览')
    expect(wrapper.text()).toContain('府库')
    wrapper.unmount()
  })

  it('空城表时不渲染战略目标节（evaluateFactionGoals 返回 null）', () => {
    const store = setupFaction(Owner.SCC)
    store.cities = {}

    const wrapper = mountPanel()
    expect(wrapper.find('.psp-goals').exists()).toBe(false)
    expect(wrapper.text()).not.toContain('天府之国')
    expect(wrapper.text()).toContain('领土总览')
    wrapper.unmount()
  })

  it('进行中：显示期限剩余回合与奖惩行，剩余 >3 时不加警示 class', () => {
    const store = setupFaction(Owner.SCC)
    neutraliseAll()
    giveCity(CHENGDU, Owner.SCC)
    const deadline = goalDeadline(Owner.SCC)
    const remaining = deadline - store.turnCount

    const wrapper = mountPanel()
    const deadlineEl = wrapper.get('.goal-deadline')
    expect(deadlineEl.text()).toBe(`期限：第 ${deadline} 回合（剩余 ${remaining} 回合）`)
    expect(deadlineEl.classes()).not.toContain('warn')
    expect(deadlineEl.classes()).not.toContain('goal-deadline--expired')
    expect(wrapper.get('.goal-terms').text()).toBe(goalTermsText(Owner.SCC))
    expect(wrapper.find('.goal-badge').exists()).toBe(false)
    wrapper.unmount()
  })

  it('剩余 ≤3 回合：期限元素带 warn 警示 class', () => {
    const store = setupFaction(Owner.SCC)
    neutraliseAll()
    giveCity(CHENGDU, Owner.SCC)
    const deadline = goalDeadline(Owner.SCC)
    store.turnCount = deadline - 3

    const wrapper = mountPanel()
    const deadlineEl = wrapper.get('.goal-deadline')
    expect(deadlineEl.text()).toBe(`期限：第 ${deadline} 回合（剩余 3 回合）`)
    expect(deadlineEl.classes()).toContain('warn')
    wrapper.unmount()
  })

  it('已达成（结算记录）：显示已达成徽记，不出现剩余字样', () => {
    setupFaction(Owner.SCC)
    neutraliseAll()
    giveCity(CHENGDU, Owner.SCC)
    resolveGoal(Owner.SCC, 'completed')
    const deadline = goalDeadline(Owner.SCC)

    const wrapper = mountPanel()
    const meta = wrapper.get('.goal-meta')
    expect(meta.get('.goal-deadline').text()).toBe(`期限：第 ${deadline} 回合`)
    expect(meta.get('.goal-deadline').classes()).not.toContain('warn')
    expect(meta.text()).not.toContain('剩余')
    const badge = meta.get('.goal-badge')
    expect(badge.text()).toBe('已达成')
    expect(badge.classes()).not.toContain('goal-badge--expired')
    wrapper.unmount()
  })

  it('已达成（评估回退）：无结算记录但条件满足时同样显示已达成', () => {
    const store = setupFaction(Owner.SHX)
    neutraliseAll()
    giveCity(TAIYUAN, Owner.SHX)
    giveCity(SHIJIAZHUANG, Owner.SHX)
    store.cities[TAIYUAN]!.industry = 180
    const deadline = goalDeadline(Owner.SHX)

    const wrapper = mountPanel()
    const meta = wrapper.get('.goal-meta')
    expect(meta.get('.goal-deadline').text()).toBe(`期限：第 ${deadline} 回合`)
    expect(meta.text()).not.toContain('剩余')
    expect(meta.get('.goal-badge').text()).toBe('已达成')
    wrapper.unmount()
  })

  it('已过期：显示已过期（第 N 回合）并带过期 class', () => {
    setupFaction(Owner.SCC)
    neutraliseAll()
    giveCity(CHENGDU, Owner.SCC)
    resolveGoal(Owner.SCC, 'expired')
    const deadline = goalDeadline(Owner.SCC)

    const wrapper = mountPanel()
    const meta = wrapper.get('.goal-meta')
    const deadlineEl = meta.get('.goal-deadline')
    expect(deadlineEl.text()).toBe(`已过期（第 ${deadline} 回合）`)
    expect(deadlineEl.classes()).toContain('goal-deadline--expired')
    expect(meta.text()).not.toContain('剩余')
    const badge = meta.get('.goal-badge')
    expect(badge.text()).toBe('已过期')
    expect(badge.classes()).toContain('goal-badge--expired')
    wrapper.unmount()
  })
})
