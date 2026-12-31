/**
 * ruleAi 规则 AI 单测
 * 覆盖：attackScoreOf / aggressionOf / ruleDecideFaction 三档行为 / 全局预算收敛
 */
import { describe, it, expect, beforeEach } from 'vitest'
import { setActivePinia, createPinia } from 'pinia'
import { useGameStore } from '../stores/game'
import type { CityState } from '../stores/game'
import {
  ruleDecideFaction,
  decideRuleMinorFactions,
  attackScoreOf,
  aggressionOf,
} from '../utils/ruleAi'
import { adjacentOf } from '../data/cityAdjacency'
import { Owner } from '../data/owners'
import { checkLiveOrder } from '../utils/gameplayRules'

beforeEach(() => {
  setActivePinia(createPinia())
})

function initWorld() {
  const store = useGameStore()
  store.initWorld()
  return store
}

/** 连续扣银直至国库为负（欠饷），返回时断言已 < 0 */
function makeInsolvent(store: ReturnType<typeof useGameStore>, faction: Owner) {
  for (let i = 0; i < 200 && store.getTreasury(faction) >= 0; i++) {
    store.applyEvent({ type: 'treasuryChange', faction, delta: -500 })
  }
  expect(store.getTreasury(faction)).toBeLessThan(0)
}

/** 找出某势力的某座邻接他方势力的城市（无则 null） */
function findBorderCity(store: ReturnType<typeof useGameStore>, faction: Owner) {
  const cities = store.cities as unknown as Record<string, CityState>
  for (const c of Object.values(cities)) {
    if (c.owner !== faction) continue
    const hasForeign = adjacentOf(c.gb).some((g) => {
      const t = cities[g]
      return t && t.owner !== faction && t.owner !== Owner.NEUTRAL
    })
    if (hasForeign) return c
  }
  return null
}

describe('ruleAi 基础函数', () => {
  it('attackScore = cityLevel×3 + industry×2 + food − fort', () => {
    expect(attackScoreOf({ cityLevel: 5, industry: 10, food: 2, fort: 1 })).toBe(36) // 文档示例：上海
    expect(attackScoreOf({ cityLevel: 3, industry: 4, food: 7, fort: 2 })).toBe(22) // 文档示例：长沙
  })

  it('野心系数：日本/马家军高于西藏/晋系', () => {
    expect(aggressionOf(Owner.JPN)).toBeGreaterThan(aggressionOf(Owner.SHX))
    expect(aggressionOf(Owner.MA)).toBeGreaterThan(aggressionOf(Owner.TIB))
  })
})

describe('ruleDecideFaction', () => {
  it('开局冒烟：对每个非玩家势力的决策不抛错、输出合法', () => {
    const store = initWorld()
    const player = Owner.KMT
    const orders = store.activeFactions
      .filter((f) => f !== player)
      .map((f) => ruleDecideFaction(f))
      .filter((d): d is NonNullable<typeof d> => d !== null)
    expect(Array.isArray(orders)).toBe(true)
    for (const d of orders) {
      expect(['battle', 'moveTroops', 'recruit', 'fortify', 'develop']).toContain(d.order.order)
    }
    // battle 合法性：from 必须是己方城且可达（邻接表自证）
    for (const d of orders.filter((x) => x.order.order === 'battle')) {
      expect(store.cities[d.order.from!]?.owner).toBe(d.faction)
      expect(adjacentOf(d.order.from!).length).toBeGreaterThan(0)
    }
  })

  it('兵力压倒性优势时主动进攻邻接他方城', () => {
    const store = initWorld()
    // 找一个有他方邻接的势力（如贵系 GUI，邻接滇/川/桂/中央军且无开局停战）
    let f: Owner | null = null
    let frontier = null
    for (const cand of store.activeFactions) {
      if (cand === Owner.KMT) continue // 用非玩家势力
      const c = findBorderCity(store, cand)
      if (c) {
        f = cand
        frontier = c
        break
      }
    }
    expect(f).not.toBeNull()
    const c = frontier as CityState
    // 把该城驻军抬到 400k，远超任何邻敌（needRatio ≤ 2.12）
    store.applyEvent({ type: 'produce', targetGb: c.gb, amount: 400 })
    const d = ruleDecideFaction(f as Owner)
    expect(d).not.toBeNull()
    expect(d!.order.order).toBe('battle')
    expect(d!.order.from).toBe(c.gb)
  })

  it('兵力不足时不进攻（无法越过兵力门槛）', () => {
    const store = initWorld()
    const city = store.cities as unknown as Record<string, CityState>
    // 找一个有他方邻接的 GUI 城，把邻敌守军全部抬到极高（无 reducer 上限）使其不可打
    const guiCity = Object.values(city).find((x) => x.owner === Owner.GUI)
    if (!guiCity) return // 无 GUI 城（数据变动）则跳过
    const enemyGb = adjacentOf(guiCity.gb).find((g) => {
      const t = city[g]
      return t && t.owner !== Owner.GUI && t.owner !== Owner.NEUTRAL
    })
    if (!enemyGb) return
    store.applyEvent({ type: 'produce', targetGb: enemyGb, amount: 9999 })
    // GUI 城兵力不变 → 无法满足 needRatio（GUI 野心 0.3 → 门槛 ~1.98）
    const d = ruleDecideFaction(Owner.GUI)
    // 不应发起 battle（可能走守势/成长或静默，但绝不是进攻）
    expect(d === null || d.order.order !== 'battle').toBe(true)
  })

  it('战斗中势力不重复下令', () => {
    const store = initWorld()
    // 手工登记一场涉及 JPN 的 active 战斗（无动画路径，直接 applyEvent battleStart）
    store.applyEvent({
      type: 'battleStart',
      battleId: 'battle_test_rule',
      fromGb: 'x1',
      targetGb: 'x2',
      fromName: 'A',
      toName: 'B',
      attacker: Owner.JPN,
      defender: Owner.NEA,
    })
    const activeCount = store.battles.filter((b) => b.active).length
    expect(activeCount).toBe(1)
    // 战斗中的 JPN 不发起新动作（可能因无城返回 null，但绝不 battle）
    const d = ruleDecideFaction(Owner.JPN)
    expect(d === null || d.order.order !== 'battle').toBe(true)
  })

  it('欠饷且为进攻方时下达合法 stopBattle 止损撤退', () => {
    const store = initWorld()
    const faction = Owner.JPN
    const frontier = findBorderCity(store, faction)
    expect(frontier).not.toBeNull()
    const from = frontier as CityState
    const cities = store.cities as unknown as Record<string, CityState>
    const toGb = adjacentOf(from.gb).find((g) => {
      const t = cities[g]
      return t && t.owner !== faction && t.owner !== Owner.NEUTRAL
    })!
    const enemy = cities[toGb]
    store.applyEvent({
      type: 'battleStart',
      battleId: 'battle_insolvent_attacker',
      fromGb: from.gb,
      targetGb: toGb,
      fromName: from.name,
      toName: enemy.name,
      attacker: faction,
      defender: enemy.owner,
    })
    makeInsolvent(store, faction)

    const d = ruleDecideFaction(faction)
    expect(d).not.toBeNull()
    expect(d!.order.order).toBe('stopBattle')
    expect(d!.order.id).toBe('battle_insolvent_attacker')
    // checkLiveOrder 只放行 reason='retreat'（中文说明走 text / decision.reason）
    expect(d!.order.reason).toBe('retreat')
    expect(d!.order.text).toBe('国库欠饷，止损撤退')
    expect(d!.reason).toContain('国库欠饷')
    expect(d!.priority).toBe(60) // PRIORITY_REINFORCE
    // 合法性：与执行层同一守卫（actor=本势力时只能撤回本方发起的战斗）
    expect(checkLiveOrder(d!.order, { authority: 'faction', actor: faction }).ok).toBe(true)
  })

  it('欠饷但无进攻战线（守方/无战事）时返回 null 不烧银', () => {
    const store = initWorld()
    const faction = Owner.JPN
    const frontier = findBorderCity(store, faction)
    expect(frontier).not.toBeNull()
    const mine = frontier as CityState
    const cities = store.cities as unknown as Record<string, CityState>
    const enemyGb = adjacentOf(mine.gb).find((g) => {
      const t = cities[g]
      return t && t.owner !== faction && t.owner !== Owner.NEUTRAL
    })!
    const enemyOwner = cities[enemyGb].owner
    makeInsolvent(store, faction)
    // 无任何战斗：不发 battle/recruit/fortify/rally 等无力支付的指令
    expect(ruleDecideFaction(faction)).toBeNull()
    // 仅作为守方参战：仍返回 null（守方无权撤回敌方发起的战斗）
    store.applyEvent({
      type: 'battleStart',
      battleId: 'battle_insolvent_defender',
      fromGb: enemyGb,
      targetGb: mine.gb,
      fromName: cities[enemyGb].name,
      toName: mine.name,
      attacker: enemyOwner,
      defender: faction,
    })
    expect(ruleDecideFaction(faction)).toBeNull()
  })
})

describe('decideRuleMinorFactions 预算', () => {
  it('多势力求战时新开战不超过预算、指令总量受限', () => {
    const store = initWorld()
    // 抬升多个势力兵力使其都想打（GUI/YUN 等），再验证批量收敛
    const boosted = store.activeFactions.filter((f) => f !== Owner.KMT)
    for (const f of boosted) {
      const c = findBorderCity(store, f)
      if (c) store.applyEvent({ type: 'produce', targetGb: c.gb, amount: 400 })
    }
    const decisions = decideRuleMinorFactions(boosted)
    expect(decisions.length).toBeLessThanOrEqual(3)
    expect(decisions.filter((d) => d.order.order === 'battle').length).toBeLessThanOrEqual(1)
  })
})
