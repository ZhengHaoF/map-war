/**
 * hegemonBalance 单测
 * 覆盖：detectHegemon 均衡/rising/dominant（城数与兵力口径）、NEUTRAL 排除、
 * 确定性决胜（troopShare → Owner 代码）、getHegemonRivals 接壤对手，
 * 以及 ruleAi 的低士气 rally 防守与对 dominant 霸主的围堵压力。
 */
import { describe, it, expect, beforeEach } from 'vitest'
import { setActivePinia, createPinia } from 'pinia'
import { useGameStore } from '../stores/game'
import type { CityState } from '../stores/game'
import {
  HEGEMON_RISING_CITY_SHARE,
  HEGEMON_DOMINANT_CITY_SHARE,
  HEGEMON_RISING_TROOP_SHARE,
  HEGEMON_DOMINANT_TROOP_SHARE,
  detectHegemon,
  getHegemonRivals,
} from '../utils/hegemonBalance'
import { ruleDecideFaction, aggressionOf } from '../utils/ruleAi'
import { adjacentOf } from '../data/cityAdjacency'
import { Owner } from '../data/owners'
import {
  RULE_AI_TREASURY_RESERVE,
  RALLY_SILVER_FLAT,
  RALLY_SILVER_PER_POINT,
} from '../data/gameConfig'

beforeEach(() => {
  setActivePinia(createPinia())
})

function city(gb: string, owner: Owner, troops = 10, morale = 70): CityState {
  return {
    gb,
    name: gb,
    owner,
    cityLevel: 2,
    industry: 10,
    food: 20,
    fort: 20,
    troops,
    fieldForce: 0,
    morale,
  }
}

/** 按「势力 → 城数/单城兵力」批量造城（gb 仅作键，纯函数口径不依赖邻接） */
function world(specs: { owner: Owner; count: number; troops?: number }[]): Record<string, CityState> {
  const cities: Record<string, CityState> = {}
  let n = 0
  for (const s of specs) {
    for (let i = 0; i < s.count; i++) {
      n += 1
      const gb = `g${n}`
      cities[gb] = city(gb, s.owner, s.troops ?? 10)
    }
  }
  return cities
}

describe('hegemonBalance 常量', () => {
  it('阈值与规格一致', () => {
    expect(HEGEMON_RISING_CITY_SHARE).toBe(0.28)
    expect(HEGEMON_DOMINANT_CITY_SHARE).toBe(0.4)
    expect(HEGEMON_RISING_TROOP_SHARE).toBe(0.35)
    expect(HEGEMON_DOMINANT_TROOP_SHARE).toBe(0.5)
  })
})

describe('detectHegemon', () => {
  it('空世界 / 纯中立世界返回 null', () => {
    expect(detectHegemon({})).toBeNull()
    expect(detectHegemon(world([{ owner: Owner.NEUTRAL, count: 5 }]))).toBeNull()
  })

  it('均衡世界（最大势力城数/兵力占比均未达崛起线）返回 null', () => {
    const cities = world([
      { owner: Owner.KMT, count: 2 },
      { owner: Owner.CCP, count: 2 },
      { owner: Owner.JPN, count: 2 },
      { owner: Owner.NEA, count: 2 },
    ])
    expect(detectHegemon(cities)).toBeNull()
  })

  it('城数占比达崛起线（0.28）→ rising', () => {
    // KMT 3/10 城、兵力同为 3/10，未达主导线
    const cities = world([
      { owner: Owner.KMT, count: 3 },
      { owner: Owner.CCP, count: 2 },
      { owner: Owner.JPN, count: 2 },
      { owner: Owner.NEA, count: 2 },
      { owner: Owner.SHX, count: 1 },
    ])
    const status = detectHegemon(cities)
    expect(status).not.toBeNull()
    expect(status!.faction).toBe(Owner.KMT)
    expect(status!.level).toBe('rising')
    expect(status!.cityCount).toBe(3)
    expect(status!.cityShare).toBeCloseTo(0.3)
    expect(status!.troopShare).toBeCloseTo(0.3)
    expect(status!.label).toBe('国民政府')
  })

  it('城数占比达主导线（0.40）→ dominant（兵力占比不高亦可）', () => {
    // KMT 4/10 城但单城兵力仅 1k，dominant 纯由城数触发
    const cities = world([
      { owner: Owner.KMT, count: 4, troops: 1 },
      { owner: Owner.CCP, count: 2 },
      { owner: Owner.JPN, count: 2 },
      { owner: Owner.NEA, count: 2 },
    ])
    const status = detectHegemon(cities)
    expect(status!.faction).toBe(Owner.KMT)
    expect(status!.level).toBe('dominant')
    expect(status!.cityShare).toBeCloseTo(0.4)
    expect(status!.troopShare).toBeLessThan(HEGEMON_RISING_TROOP_SHARE)
  })

  it('城数同列时按兵力占比决胜，兵力达崛起线（0.35）→ rising', () => {
    // 五方各 2/10 城（城数并列），KMT 单城 40k、余方 15k → KMT 兵力 80/200 = 0.40
    const cities = world([
      { owner: Owner.KMT, count: 2, troops: 40 },
      { owner: Owner.CCP, count: 2, troops: 15 },
      { owner: Owner.JPN, count: 2, troops: 15 },
      { owner: Owner.NEA, count: 2, troops: 15 },
      { owner: Owner.SHX, count: 2, troops: 15 },
    ])
    const status = detectHegemon(cities)
    expect(status!.faction).toBe(Owner.KMT)
    expect(status!.level).toBe('rising')
    expect(status!.cityShare).toBeCloseTo(0.2)
    expect(status!.troopShare).toBeCloseTo(0.4)
  })

  it('兵力占比达主导线（0.50）→ dominant（城数占比未达崛起线亦可）', () => {
    // 同上结构，KMT 单城 60k → 兵力 120/240 = 0.50
    const cities = world([
      { owner: Owner.KMT, count: 2, troops: 60 },
      { owner: Owner.CCP, count: 2, troops: 15 },
      { owner: Owner.JPN, count: 2, troops: 15 },
      { owner: Owner.NEA, count: 2, troops: 15 },
      { owner: Owner.SHX, count: 2, troops: 15 },
    ])
    const status = detectHegemon(cities)
    expect(status!.faction).toBe(Owner.KMT)
    expect(status!.level).toBe('dominant')
    expect(status!.cityShare).toBeCloseTo(0.2)
    expect(status!.troopShare).toBeCloseTo(0.5)
  })

  it('NEUTRAL 不计入分母：大量中立城不稀释占比、也不成霸主', () => {
    // 非中立口径：KMT 4/10 城 → dominant；若误计 20 座中立城将仅 4/30
    const cities = world([
      { owner: Owner.KMT, count: 4, troops: 1 },
      { owner: Owner.CCP, count: 2 },
      { owner: Owner.JPN, count: 2 },
      { owner: Owner.NEA, count: 2 },
      { owner: Owner.NEUTRAL, count: 20, troops: 1000 },
    ])
    const status = detectHegemon(cities)
    expect(status!.faction).toBe(Owner.KMT)
    expect(status!.level).toBe('dominant')
    expect(status!.cityShare).toBeCloseTo(0.4)
    // 兵力分母同样排除中立：120k 中立兵力不入账 → 4/(4+60)
    expect(status!.troopShare).toBeCloseTo(4 / 64)
  })

  it('NEUTRAL 占多数但非中立势力均衡时仍返回 null', () => {
    const cities = world([
      { owner: Owner.NEUTRAL, count: 10 },
      { owner: Owner.KMT, count: 2 },
      { owner: Owner.CCP, count: 2 },
      { owner: Owner.JPN, count: 2 },
      { owner: Owner.NEA, count: 2 },
    ])
    expect(detectHegemon(cities)).toBeNull()
  })

  it('城数与兵力双双同列时按 Owner 代码升序决胜（确定性）', () => {
    // KMT/CCP 各 2/4 城、兵力相等 → 代码升序 CCP 在前
    const cities = world([
      { owner: Owner.KMT, count: 2 },
      { owner: Owner.CCP, count: 2 },
    ])
    const status = detectHegemon(cities)
    expect(status!.faction).toBe(Owner.CCP)
    expect(status!.level).toBe('dominant')
    expect(status!.cityShare).toBeCloseTo(0.5)
  })
})

describe('getHegemonRivals', () => {
  // 真实邻接（chinaCities.seed.adjacent.json）：156441400（梅州）邻接
  // 156350600 / 156350800 / 156360700 / 156441500 / 156441600 / 156445100 / 156445200
  it('只列与霸主接壤的非中立对手，去重并按代码排序', () => {
    const cities: Record<string, CityState> = {
      '156441400': city('156441400', Owner.KMT),
      '156350600': city('156350600', Owner.CCP),
      '156350800': city('156350800', Owner.JPN),
      '156360700': city('156360700', Owner.NEUTRAL), // 接壤但中立 → 排除
      '156441500': city('156441500', Owner.KMT), // 接壤但己方 → 排除
      '156445100': city('156445100', Owner.CCP), // 接壤的第二座 CCP 城 → 去重
      '156330900': city('156330900', Owner.NEA), // 不接壤（舟山孤岛）→ 排除
    }
    expect(adjacentOf('156441400')).toContain('156350600')
    expect(getHegemonRivals(Owner.KMT, cities)).toEqual([Owner.CCP, Owner.JPN])
  })

  it('霸主无城 / 无接壤对手时返回空数组', () => {
    const cities: Record<string, CityState> = {
      '156330900': city('156330900', Owner.KMT), // 孤岛，无邻接
      '156350600': city('156350600', Owner.CCP),
    }
    expect(getHegemonRivals(Owner.KMT, cities)).toEqual([])
    expect(getHegemonRivals(Owner.JPN, cities)).toEqual([])
  })
})

describe('ruleAi 低士气 rally 防守', () => {
  function initWorld() {
    const store = useGameStore()
    store.initWorld()
    return store
  }

  /** 开局停战对（蒋–阎、蒋–桂，至 1931-10）：威胁判定会跳过停战邻城，受试势力需避开此对 */
  function isTrucePair(a: Owner, b: Owner): boolean {
    return (
      (a === Owner.KMT && (b === Owner.SHX || b === Owner.GXC)) ||
      (b === Owner.KMT && (a === Owner.SHX || a === Owner.GXC))
    )
  }

  /** 找「有非停战外国邻接城」的非 KMT 势力及其边界城 */
  function findDefender(store: ReturnType<typeof useGameStore>) {
    const cities = store.cities as unknown as Record<string, CityState>
    for (const f of store.activeFactions) {
      if (f === Owner.KMT) continue
      for (const c of Object.values(cities)) {
        if (c.owner !== f) continue
        const hasThreat = adjacentOf(c.gb).some((gb) => {
          const t = cities[gb]
          return t && t.owner !== f && t.owner !== Owner.NEUTRAL && !isTrucePair(f, t.owner)
        })
        if (hasThreat) return { faction: f, frontier: c }
      }
    }
    return null
  }

  /**
   * 把受试势力统一布防：己方各城同兵力同士气、全部邻城（含中立）压成重兵——
   * 无可打目标（①求战全灭）、无富余城可增援（donor 需 ≥ 受威胁城+2）、
   * 边界必受威胁；如此触发哪座城都不影响结论。
   */
  function setupDefence(
    store: ReturnType<typeof useGameStore>,
    faction: Owner,
    morale: number,
  ): void {
    const cities = store.cities as unknown as Record<string, CityState>
    const mine = Object.values(cities).filter((c) => c.owner === faction)
    for (const c of mine) {
      c.troops = 10
      c.fieldForce = 0
      c.morale = morale
    }
    const neighbourGbs = new Set<string>()
    for (const c of mine) {
      for (const gb of adjacentOf(c.gb)) neighbourGbs.add(gb)
    }
    for (const gb of neighbourGbs) {
      const t = cities[gb]
      if (t && t.owner !== faction) {
        t.troops = 100
        t.fieldForce = 0
      }
    }
  }

  it('受威胁城士气 ≤35 且无可用增援、国库允许时优先 rally', () => {
    const store = initWorld()
    const found = findDefender(store)
    expect(found).not.toBeNull()
    const { faction } = found!
    setupDefence(store, faction, 20)

    // 国库前提：扣除规则 AI 保留底数后仍足够 rally(15) 费用
    const rallyCost = RALLY_SILVER_FLAT + 15 * RALLY_SILVER_PER_POINT
    expect(store.getTreasury(faction) - RULE_AI_TREASURY_RESERVE).toBeGreaterThanOrEqual(rallyCost)

    const d = ruleDecideFaction(faction)
    expect(d).not.toBeNull()
    expect(d!.order.order).toBe('rally')
    expect(d!.order.amount).toBe(15)
    const mine = Object.values(store.cities as unknown as Record<string, CityState>)
      .filter((c) => c.owner === faction)
      .map((c) => c.gb)
    expect(mine).toContain(d!.order.gb)
    expect(d!.reason).toContain('整军')
  })

  it('受威胁城士气 >35 时不 rally（回落到征兵/筑防兜底）', () => {
    const store = initWorld()
    const found = findDefender(store)
    expect(found).not.toBeNull()
    setupDefence(store, found!.faction, 70)

    const d = ruleDecideFaction(found!.faction)
    expect(d).not.toBeNull()
    expect(d!.order.order).not.toBe('rally')
    expect(['recruit', 'fortify']).toContain(d!.order.order)
  })
})

describe('ruleAi 对 dominant 霸主的围堵压力', () => {
  it('兵力介于「打折门槛」与「原门槛」之间时仍向霸主开战', () => {
    const store = useGameStore()
    store.initWorld()
    const cities = store.cities as unknown as Record<string, CityState>

    // 开局 KMT 占非中立城数过半（种子态即 dominant），找与 KMT 接壤的非停战势力
    const hegemon = detectHegemon(cities)
    expect(hegemon?.faction).toBe(Owner.KMT)
    expect(hegemon?.level).toBe('dominant')

    let picked: { faction: Owner; fromGb: string; toGb: string } | null = null
    for (const f of store.activeFactions) {
      if (f === Owner.KMT || f === Owner.SHX || f === Owner.GXC) continue
      for (const c of Object.values(cities)) {
        if (c.owner !== f) continue
        const tGb = adjacentOf(c.gb).find((gb) => cities[gb]?.owner === Owner.KMT)
        if (tGb) {
          picked = { faction: f, fromGb: c.gb, toGb: tGb }
          break
        }
      }
      if (picked) break
    }
    expect(picked).not.toBeNull()
    const { faction, fromGb, toGb } = picked!

    // 唯一可 hunt 目标为该 KMT 城：其余己方城清空、其余邻城压成重兵
    const mine = Object.values(cities).filter((c) => c.owner === faction)
    for (const c of mine) {
      c.troops = 0
      c.fieldForce = 0
      for (const gb of adjacentOf(c.gb)) {
        const t = cities[gb]
        if (t && t.owner !== faction) {
          t.troops = 10000
          t.fieldForce = 0
        }
      }
    }
    cities[toGb]!.troops = 100
    cities[toGb]!.fieldForce = 0

    // 出发城兵力：高于打折门槛（needRatio−0.2）、低于原门槛
    const needRatio = Math.max(1.15, 2.4 - aggressionOf(faction) * 1.4)
    const discounted = Math.max(1.05, needRatio - 0.2)
    const attackerTroops = Math.ceil(100 * discounted) + 1
    expect(attackerTroops).toBeGreaterThanOrEqual(100 * discounted)
    expect(attackerTroops).toBeLessThan(100 * needRatio)
    cities[fromGb]!.troops = attackerTroops
    cities[fromGb]!.fieldForce = 0

    const d = ruleDecideFaction(faction)
    expect(d).not.toBeNull()
    expect(d!.order.order).toBe('battle')
    expect(d!.order.from).toBe(fromGb)
    expect(d!.order.to).toBe(toGb)
  })
})
