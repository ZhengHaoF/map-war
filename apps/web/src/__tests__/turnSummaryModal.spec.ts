/**
 * TurnSummaryModal 组件单测
 * 覆盖：空态、战局速览条（银粮净变化 / 易主城池 / 危急边防）、
 * 时局新电（跨越 1931-09-18 时显示、无日期窗口时隐藏）、
 * AI 降级警告与「知道了」关闭事件。
 *
 * 战局速览的危急计数使用真实邻接表：赣州（156360700，CCP）接壤韶关
 * （156440200，KMT）；交战且兵力比 3.0 时韶关方向计为一处危急。
 */
import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import TurnSummaryModal from '@/components/TurnSummaryModal.vue'
import { useGameStore, type CityState, type GameEvent } from '@/stores/game'
import { Owner } from '@/data/owners'
import { relationKey } from '@/utils/diplomacy'

const GANZHOU = '156360700'
const SHAOGUAN = '156440200'
const CHENZHOU = '156431000'

const stubs = { GameModal: { template: '<div><slot /></div>' } }

function city(gb: string, name: string, owner: Owner, troops: number, cityLevel = 2): CityState {
  return {
    gb,
    name,
    owner,
    cityLevel,
    industry: 10,
    food: 30,
    fort: 20,
    troops,
    fieldForce: 0,
    morale: 55,
  }
}

function mountModal(events: GameEvent[]) {
  return mount(TurnSummaryModal, {
    props: { visible: true, events },
    global: { stubs },
  })
}

function setupCcpThreatWorld(): void {
  const store = useGameStore()
  store.currentFaction = Owner.CCP
  store.currentDate = '1931-06-01'
  store.cities = {
    [GANZHOU]: city(GANZHOU, '赣州', Owner.CCP, 10, 3),
    [SHAOGUAN]: city(SHAOGUAN, '韶关', Owner.KMT, 30),
    [CHENZHOU]: city(CHENZHOU, '郴州', Owner.KMT, 5),
  }
  store.relations = { [relationKey(Owner.CCP, Owner.KMT)]: { status: 'war' } }
  store.eventLog = []
}

function setupKmtWorld(eventLog: GameEvent[]): void {
  const store = useGameStore()
  store.currentFaction = Owner.KMT
  store.currentDate = '1931-09-20'
  store.cities = {
    [SHAOGUAN]: city(SHAOGUAN, '韶关', Owner.KMT, 10, 3),
  }
  store.relations = {}
  store.eventLog = eventLog
}

describe('空态与关闭', () => {
  it('无事件且未择势力时显示空态文案，不显示速览与新电', () => {
    const wrapper = mountModal([])
    expect(wrapper.get('.tsm-empty').text()).toContain('本方暂无需要处理的新变化。')
    expect(wrapper.find('.tsm-snapshot').exists()).toBe(false)
    expect(wrapper.find('.tsm-dispatches').exists()).toBe(false)
    wrapper.unmount()
  })

  it('点击「知道了」发出 close 事件一次', async () => {
    const wrapper = mountModal([])
    const button = wrapper.get('.tsm-footer button')
    expect(button.text()).toContain('知道了')
    await button.trigger('click')
    expect(wrapper.emitted('close')).toHaveLength(1)
    wrapper.unmount()
  })
})

describe('战局速览', () => {
  it('显示本方银粮净变化、易主城池数与危急边防数', () => {
    setupCcpThreatWorld()
    const events: GameEvent[] = [
      {
        type: 'economicTick',
        entries: [
          {
            faction: Owner.CCP,
            silverDelta: 12.5,
            foodDelta: -3.2,
            silverTax: 20,
            silverUpkeep: 7.5,
            foodProduce: 10,
            foodUpkeep: 13.2,
            arrear: false,
            famine: false,
          },
          {
            faction: Owner.KMT,
            silverDelta: 999,
            foodDelta: 999,
            silverTax: 999,
            silverUpkeep: 0,
            foodProduce: 999,
            foodUpkeep: 0,
            arrear: false,
            famine: false,
          },
        ],
      },
      { type: 'capture', targetGb: SHAOGUAN, actor: Owner.CCP },
      { type: 'capture', targetGb: CHENZHOU, actor: Owner.KMT },
    ]
    const wrapper = mountModal(events)
    const strip = wrapper.get('.tsm-snapshot')
    expect(strip.text()).toContain('战局速览')
    expect(strip.text()).toContain('+12.5万')
    expect(strip.text()).toContain('-3.2万石')
    expect(strip.text()).not.toContain('999')
    expect(strip.text()).toContain('易主 2 城')
    expect(strip.text()).toContain('危急边防 1 处')
    wrapper.unmount()
  })

  it('未择势力且无易主时不渲染经济与危急项', () => {
    const store = useGameStore()
    store.currentFaction = null
    const events: GameEvent[] = [
      {
        type: 'economicTick',
        entries: [
          {
            faction: Owner.CCP,
            silverDelta: 12.5,
            foodDelta: -3.2,
            silverTax: 20,
            silverUpkeep: 7.5,
            foodProduce: 10,
            foodUpkeep: 13.2,
            arrear: false,
            famine: false,
          },
        ],
      },
    ]
    const wrapper = mountModal(events)
    expect(wrapper.find('.tsm-snapshot').exists()).toBe(false)
    wrapper.unmount()
  })
})

describe('时局新电', () => {
  it('日期跨越 1931-09-18 时显示九一八电讯并高亮与我有关', () => {
    setupKmtWorld([{ type: 'dateAdvance', date: '1931-09-01' }])
    const wrapper = mountModal([{ type: 'dateAdvance', date: '1931-09-20' }])
    const section = wrapper.get('.tsm-dispatches')
    expect(section.text()).toContain('时局新电')
    expect(wrapper.findAll('.tsm-dispatch')).toHaveLength(1)
    expect(section.text()).toContain('战事')
    expect(section.text()).toContain('1931-09-18')
    expect(section.text()).toContain('九一八：南满铁路爆破')
    expect(wrapper.get('.tsm-dispatch').classes()).toContain('tsm-dispatch--related')
    wrapper.unmount()
  })

  it('窗口内无历史事件时不显示新电，也不重复上一窗口的九一八', () => {
    setupKmtWorld([
      { type: 'dateAdvance', date: '1931-09-18' },
      { type: 'dateAdvance', date: '1931-09-25' },
    ])
    const wrapper = mountModal([{ type: 'dateAdvance', date: '1931-09-25' }])
    expect(wrapper.find('.tsm-dispatches').exists()).toBe(false)
    expect(wrapper.text()).not.toContain('九一八：南满铁路爆破')
    wrapper.unmount()
  })

  it('本回合无日期推进时不显示新电', () => {
    setupKmtWorld([{ type: 'dateAdvance', date: '1931-09-01' }])
    const wrapper = mountModal([])
    expect(wrapper.find('.tsm-dispatches').exists()).toBe(false)
    wrapper.unmount()
  })

  it('无上次日期推进时从开局兜底，最新在前且最多两条', () => {
    setupKmtWorld([])
    const wrapper = mountModal([{ type: 'dateAdvance', date: '1931-07-20' }])
    const cards = wrapper.findAll('.tsm-dispatch')
    expect(cards).toHaveLength(2)
    expect(cards[0]!.text()).toContain('1931-07-20')
    expect(cards[0]!.text()).toContain('江淮大水')
    expect(cards[1]!.text()).toContain('1931-07-02')
    expect(cards[1]!.text()).toContain('万宝山事件')
    expect(wrapper.get('.tsm-dispatches').text()).not.toContain('中村事件')
    wrapper.unmount()
  })
})

describe('AI 降级警告', () => {
  it('无 aiStatus 事件时不显示降级警告', () => {
    setupCcpThreatWorld()
    const wrapper = mountModal([])
    expect(wrapper.find('[role="alert"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('仅有 failed 且无 fallback 字段时保持旧文案', () => {
    setupCcpThreatWorld()
    const events: GameEvent[] = [
      {
        type: 'aiStatus',
        phase: 'faction',
        factions: [Owner.YUN],
        status: 'failed',
        reason: 'request',
      },
    ]
    const wrapper = mountModal(events)
    const alert = wrapper.get('[role="alert"]').text()
    expect(alert).toContain('AI 降级')
    expect(alert).toContain('不能视为敌方主动不行动')
    expect(alert).toContain('详细状态见下方与完整事件')
    expect(alert).toContain('不自动重跑')
    wrapper.unmount()
  })

  it('failed 带 fallback:2 时显示规则兜底新文案，不再说不能视为敌方主动不行动', () => {
    setupCcpThreatWorld()
    const events: GameEvent[] = [
      {
        type: 'aiStatus',
        phase: 'faction',
        factions: [Owner.YUN],
        status: 'failed',
        reason: 'request',
        fallback: 2,
        fallbackLabels: ['进驻县城', '征粮'],
      },
    ]
    const wrapper = mountModal(events)
    const alert = wrapper.get('[role="alert"]').text()
    expect(alert).toContain('部分模型请求失败，已按规则兜底补发指令（详见下方）')
    expect(alert).toContain('不自动重跑')
    expect(alert).not.toContain('不能视为敌方主动不行动')
    wrapper.unmount()
  })

  it('failed 带 fallback:0 时显示未找到可执行指令', () => {
    setupCcpThreatWorld()
    const events: GameEvent[] = [
      {
        type: 'aiStatus',
        phase: 'faction',
        factions: [Owner.YUN],
        status: 'failed',
        reason: 'request',
        fallback: 0,
        fallbackLabels: [],
      },
    ]
    const wrapper = mountModal(events)
    const alert = wrapper.get('[role="alert"]').text()
    expect(alert).toContain('已按规则兜底，但未找到可执行指令（见下方）')
    expect(alert).toContain('不自动重跑')
    expect(alert).not.toContain('不能视为敌方主动不行动')
    wrapper.unmount()
  })

  it('多条 fallback 事件按总和判断：一条 0 一条 2 仍显示兜底补发指令', () => {
    setupCcpThreatWorld()
    const events: GameEvent[] = [
      {
        type: 'aiStatus',
        phase: 'faction',
        factions: [Owner.YUN],
        status: 'failed',
        reason: 'request',
        fallback: 0,
        fallbackLabels: [],
      },
      {
        type: 'aiStatus',
        phase: 'batch',
        factions: [Owner.SCC],
        status: 'failed',
        reason: 'timeout',
        fallback: 2,
        fallbackLabels: ['驻防'],
      },
    ]
    const wrapper = mountModal(events)
    expect(wrapper.get('[role="alert"]').text()).toContain('已按规则兜底补发指令')
    wrapper.unmount()
  })
})
