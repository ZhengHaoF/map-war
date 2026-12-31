/**
 * 实机试玩打磨两项修复的回归测试：
 *
 * 1) describeEvent 对 commandReceipt 的「人话化」：上游军令标签以英文动词
 *    （recruit/battle/moveTroops/develop/fortify/rally/deploy/stopBattle）与 9 位 gb
 *    编码拼接，日志/摘要里必须显示为中文动词与中文城名，而不是英文与数字。
 * 2) TurnSummaryModal 的「天下大势」卡：只有 scope === 'world-turn' 的叙事才进卡，
 *    玩家/结算叙事（无 scope）不得误触发，避免世界叙事被私人叙事挤掉。
 *
 * 城市名使用真实种子数据（chinaCities.seed.json）构建映射，保证 156511500 → 宜宾市
 * 这类解析与线上一致。
 */
import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import { describeEvent } from '@/utils/eventDescribe'
import TurnSummaryModal from '@/components/TurnSummaryModal.vue'
import { useGameStore, type GameEvent } from '@/stores/game'
import { Owner } from '@/data/owners'
import { chinaCities } from '@/data/chinaCities'

const YIBIN = '156511500'
const YIBIN_NAME = '宜宾市'

/** 与 store.cities 同形的 gb → { name } 映射，取自真实种子数据。 */
const CITY_NAMES: Record<string, { name: string }> = Object.fromEntries(
  chinaCities.map((c) => [c.gb, { name: c.name }]),
)

function receipt(label: string): GameEvent {
  return {
    type: 'commandReceipt',
    faction: Owner.SCC,
    label,
    ok: true,
    spentPoints: 1,
    spentSilver: 2.5,
    spentFood: 1,
    remainingPoints: 2,
    remainingSilver: 10,
    remainingFood: 20,
  }
}

/** 英文军令动词 → 中文标签（上游 GameOrder.order 的全部取值）。 */
const ORDER_VERB_LABELS: readonly (readonly [string, string])[] = [
  ['recruit', '募兵'],
  ['battle', '进攻'],
  ['moveTroops', '调兵'],
  ['develop', '兴业'],
  ['fortify', '筑防'],
  ['rally', '整军'],
  ['deploy', '出兵'],
  ['stopBattle', '停战'],
]

describe('describeEvent —— commandReceipt 人话化', () => {
  it('种子数据里 156511500 就是宜宾市（解析前提自检）', () => {
    expect(CITY_NAMES[YIBIN]?.name).toBe(YIBIN_NAME)
  })

  it('八种英文军令动词全部翻成中文标签，且不再残留英文原词', () => {
    for (const [verb, label] of ORDER_VERB_LABELS) {
      const text = describeEvent(receipt(`${verb} ${YIBIN} 数量5`), CITY_NAMES)
      expect(text).toContain(label)
      expect(text).not.toMatch(new RegExp(`\\b${verb}\\b`))
    }
  })

  it('9 位 gb 编码解析为中文城名，数字不再出现在回执文案里', () => {
    const text = describeEvent(receipt(`recruit ${YIBIN} 数量5`), CITY_NAMES)
    expect(text).toContain(YIBIN_NAME)
    expect(text).not.toContain(YIBIN)
    // 数量后缀照常保留
    expect(text).toContain('数量5')
  })

  it('出兵/调兵的双城标签按序逐段人话化', () => {
    const text = describeEvent(receipt('moveTroops 156511500 → 156510100 数量3'), CITY_NAMES)
    expect(text).toContain('调兵')
    expect(text).not.toMatch(/\b156510100\b/)
    expect(text).not.toContain('moveTroops')
  })

  it('未知城市 gb 退化为原编码，不抛错（读档旧数据容错）', () => {
    const text = describeEvent(receipt('develop 199999999'), CITY_NAMES)
    expect(text).toContain('兴业')
    expect(text).toContain('199999999')
  })

  it('失败回执保留「未执行」前缀与失败原因', () => {
    const failed: GameEvent = {
      type: 'commandReceipt',
      faction: Owner.SCC,
      label: `fortify ${YIBIN}`,
      ok: false,
      reason: '行动点不足',
      spentPoints: 0,
      spentSilver: 0,
      spentFood: 0,
      remainingPoints: 0,
      remainingSilver: 10,
      remainingFood: 20,
    }
    const text = describeEvent(failed, CITY_NAMES)
    expect(text).toContain('未执行')
    expect(text).toContain('筑防')
    expect(text).toContain(YIBIN_NAME)
    expect(text).toContain('行动点不足')
  })
})

// ─── TurnSummaryModal「天下大势」 ───

const MODAL_STUBS = { GameModal: { template: '<div><slot /></div>' } }

function narrative(aiMessage: string, extra: Partial<Extract<GameEvent, { type: 'narrative' }>> = {}): GameEvent {
  return {
    type: 'narrative',
    playerInput: '天下大势',
    aiMessage,
    ...extra,
  }
}

function mountModal(events: GameEvent[]) {
  return mount(TurnSummaryModal, {
    props: { visible: true, events },
    global: { stubs: MODAL_STUBS },
  })
}

function resetStore(): void {
  const store = useGameStore()
  store.currentFaction = Owner.SCC
  store.currentDate = '1933-03-01'
  store.cities = {}
  store.relations = {}
  store.eventLog = []
}

describe('TurnSummaryModal —— 天下大势叙事卡', () => {
  it('世界回合叙事（scope=world-turn）渲染到「天下大势」卡', () => {
    resetStore()
    const wrapper = mountModal([narrative('长江以北烽烟四起，各军整备待发。', { scope: 'world-turn' })])
    const card = wrapper.get('.tsm-narrative')
    expect(card.text()).toContain('天下大势')
    expect(card.text()).toContain('长江以北烽烟四起，各军整备待发。')
    expect(card.attributes('aria-label')).toBe('天下大势')
    wrapper.unmount()
  })

  it('非 world-turn 叙事不触发「天下大势」卡', () => {
    resetStore()
    const wrapper = mountModal([narrative('我军已克昭通，川南震动。', { kind: 'player' })])
    expect(wrapper.find('.tsm-narrative').exists()).toBe(false)
    expect(wrapper.find('[aria-label="天下大势"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('结算叙事（kind=settlement）无 scope 时同样不触发', () => {
    resetStore()
    const wrapper = mountModal([narrative('本回合结算：银库尚可支撑。', { kind: 'settlement' })])
    expect(wrapper.find('.tsm-narrative').exists()).toBe(false)
    wrapper.unmount()
  })

  it('世界叙事与私人叙事混排时，卡内只取世界回合那一条', () => {
    resetStore()
    const wrapper = mountModal([
      narrative('私人叙事：主公夜读兵书。', { kind: 'player' }),
      narrative('世界叙事：日军犯热河，华北震动。', { scope: 'world-turn' }),
    ])
    const card = wrapper.get('.tsm-narrative')
    expect(card.text()).toContain('日军犯热河，华北震动。')
    expect(card.text()).not.toContain('主公夜读兵书')
    wrapper.unmount()
  })

  it('空白的 world-turn 叙事被跳过，且回落到更早一条有效世界叙事', () => {
    resetStore()
    const wrapper = mountModal([
      narrative('前序世界叙事：榆关陷落。', { scope: 'world-turn' }),
      narrative('   ', { scope: 'world-turn' }),
    ])
    const card = wrapper.get('.tsm-narrative')
    expect(card.text()).toContain('榆关陷落')
    wrapper.unmount()
  })

  it('无任何叙事时空态照常显示，不出现空的白卡', () => {
    resetStore()
    const wrapper = mountModal([])
    expect(wrapper.find('.tsm-narrative').exists()).toBe(false)
    expect(wrapper.find('.tsm-empty').text()).toContain('本方暂无需要处理的新变化。')
    wrapper.unmount()
  })
})
