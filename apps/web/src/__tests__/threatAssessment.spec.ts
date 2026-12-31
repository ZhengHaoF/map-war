/**
 * threatAssessment 纯函数层单测
 *
 * 覆盖：战/和/盟三态与停战冷却的分级与降级、断供提级、中立过滤（includeNeutral）、
 *       排序（等级 → 兵力比 → 稳定键）、去重（myGb>enemyGb 唯一）、limit 截断、
 *       summarizeThreats 计数与 note 文案。
 *
 * 全部使用 chinaCities.seed.json 的真实 gb（邻接来自 cityAdjacency 预计算表）：
 *   156360700 赣州（CCP）、156440200 韶关（KMT）、156431000 郴州（KMT）、
 *   156441400 梅州（KMT）、156441600 河源（KMT，同时接壤赣州与韶关）、
 *   156350400 三明（CCP）。
 * 城市记录在测试里手工构造，因此与 store 播种/存档无关，纯函数输入完全可控。
 */
import { describe, it, expect } from 'vitest'
import {
  assessFactionThreats,
  summarizeThreats,
  threatLevelLabel,
  type BorderThreat,
} from '@/utils/threatAssessment'
import { Owner } from '@/data/owners'
import { relationKey, type Relation } from '@/utils/diplomacy'
import { adjacentOf } from '@/data/cityAdjacency'
import type { CityState } from '@/stores/game'

const GZ = '156360700' // 赣州（赣南）
const SG = '156440200' // 韶关（粤北）
const CZ = '156431000' // 郴州（湘南）
const MZ = '156441400' // 梅州（粤东）
const HY = '156441600' // 河源（粤中）
const SM = '156350400' // 三明（闽西）

const DATE = '1931-06-01'

function city(
  gb: string,
  name: string,
  owner: Owner,
  troops: number,
  extra: Partial<CityState> = {},
): CityState {
  return {
    gb,
    name,
    owner,
    cityLevel: 2,
    industry: 10,
    food: 30,
    fort: 20,
    troops,
    fieldForce: 0,
    morale: 55,
    ...extra,
  }
}

/** 有一座已整合的补给中心（cityLevel >= 3）→ supplied = true */
function hubCity(): CityState {
  return city(GZ, '赣州', Owner.CCP, 10, { cityLevel: 3 })
}

/** 整合中 → 不可能是补给中心，且无其它己方城 ⇒ supplied = false */
function unsuppliedCity(troops: number): CityState {
  return city(GZ, '赣州', Owner.CCP, troops, { cityLevel: 1, occupationUntilTurn: 3 })
}

const noRelations: Record<string, Relation> = {}

function rel(a: Owner, b: Owner, relation: Relation): Record<string, Relation> {
  return { [relationKey(a, b)]: relation }
}

const warKmt = rel(Owner.CCP, Owner.KMT, { status: 'war' })

function keysOf(threats: readonly BorderThreat[]): string[] {
  return threats.map((t) => `${t.myGb}>${t.enemyGb}`)
}

describe('邻接夹具自检', () => {
  it('赣州与韶关 / 郴州 / 梅州接壤，河源同时接壤赣州与韶关', () => {
    expect(adjacentOf(GZ)).toEqual(expect.arrayContaining([SG, CZ, MZ, HY]))
    expect(adjacentOf(SG)).toContain(HY)
    expect(adjacentOf(GZ)).toContain(HY)
  })
})

describe('threatLevelLabel', () => {
  it('三档中文标签', () => {
    expect(threatLevelLabel('critical')).toBe('危急')
    expect(threatLevelLabel('warning')).toBe('警戒')
    expect(threatLevelLabel('watch')).toBe('关注')
  })
})

describe('assessFactionThreats —— 危急 / 警戒 / 关注 分级', () => {
  it('交战中：ratio 1.5 → critical，0.9 → warning，0.6 → watch', () => {
    const cities: Record<string, CityState> = {
      [GZ]: hubCity(),
      [SG]: city(SG, '韶关', Owner.KMT, 15), // 15/10 = 1.5
      [CZ]: city(CZ, '郴州', Owner.KMT, 9), // 0.9
      [MZ]: city(MZ, '梅州', Owner.KMT, 6), // 0.6
    }
    const byGb = new Map(
      assessFactionThreats(cities, Owner.CCP, warKmt, DATE, 0).map((t) => [t.enemyGb, t]),
    )
    expect(byGb.get(SG)!.atWar).toBe(true)
    expect(byGb.get(SG)!.ratio).toBe(1.5)
    expect(byGb.get(SG)!.level).toBe('critical')
    expect(byGb.get(CZ)!.level).toBe('warning')
    expect(byGb.get(MZ)!.level).toBe('watch')
  })

  it('和平中：ratio ≥ 1.5 → warning，1.0~1.5 → watch', () => {
    const cities: Record<string, CityState> = {
      [GZ]: hubCity(),
      [SG]: city(SG, '韶关', Owner.KMT, 16), // 1.6
      [CZ]: city(CZ, '郴州', Owner.KMT, 12), // 1.2
    }
    const threats = assessFactionThreats(cities, Owner.CCP, noRelations, DATE, 0)
    const byGb = new Map(threats.map((t) => [t.enemyGb, t]))
    expect(byGb.get(SG)!.atWar).toBe(false)
    expect(byGb.get(SG)!.level).toBe('warning')
    expect(byGb.get(CZ)!.level).toBe('watch')
  })

  it('enemyTotal = 驻军 + 外出兵力；我方按 0.5 兜底避免除零', () => {
    const cities: Record<string, CityState> = {
      [GZ]: city(GZ, '赣州', Owner.CCP, 10, { cityLevel: 3 }),
      [SG]: city(SG, '韶关', Owner.KMT, 15, { fieldForce: 5 }),
    }
    const [t] = assessFactionThreats(cities, Owner.CCP, noRelations, DATE, 0)
    expect(t.enemyTroops).toBe(15)
    expect(t.enemyTotal).toBe(20)
    expect(t.ratio).toBe(2)

    const empty: Record<string, CityState> = {
      [GZ]: city(GZ, '赣州', Owner.CCP, 0, { cityLevel: 3 }),
      [SG]: city(SG, '韶关', Owner.KMT, 2),
    }
    expect(assessFactionThreats(empty, Owner.CCP, noRelations, DATE, 0)[0]!.ratio).toBe(4)
  })

  it('己方邻城不计入；无城 / 无接壤邻城时返回空数组', () => {
    const cities: Record<string, CityState> = {
      [GZ]: hubCity(),
      [SM]: city(SM, '三明', Owner.CCP, 12),
      [SG]: city(SG, '韶关', Owner.KMT, 20),
    }
    const threats = assessFactionThreats(cities, Owner.CCP, noRelations, DATE, 0)
    expect(threats).toHaveLength(1)
    expect(threats[0]!.enemyGb).toBe(SG)

    const lonely = city('999999999', '孤城', Owner.CCP, 10)
    expect(assessFactionThreats({ '999999999': lonely }, Owner.CCP, noRelations, DATE, 0)).toEqual(
      [],
    )
    const enemyOnly: Record<string, CityState> = { [SG]: city(SG, '韶关', Owner.KMT, 20) }
    expect(assessFactionThreats(enemyOnly, Owner.CCP, noRelations, DATE, 0)).toEqual([])
  })
})

describe('assessFactionThreats —— 同盟 / 停战降级', () => {
  it('同盟一律降为 watch，并标 allied（不标 atWar）', () => {
    const cities: Record<string, CityState> = {
      [GZ]: hubCity(),
      [SG]: city(SG, '韶关', Owner.KMT, 50), // ratio 5.0 本应 critical
    }
    const [t] = assessFactionThreats(
      cities,
      Owner.CCP,
      rel(Owner.CCP, Owner.KMT, { status: 'alliance' }),
      DATE,
      0,
    )
    expect(t.allied).toBe(true)
    expect(t.truce).toBe(false)
    expect(t.atWar).toBe(false)
    expect(t.level).toBe('watch')
    expect(t.note).toContain('同盟')
  })

  it('停战冷却期内降为 watch 并标 truce；冷却过期后恢复原始分级', () => {
    const cities: Record<string, CityState> = {
      [GZ]: hubCity(),
      [SG]: city(SG, '韶关', Owner.KMT, 20), // 2.0
    }
    const relations = rel(Owner.CCP, Owner.KMT, {
      status: 'peace',
      truceUntil: '1931-08-01',
    })

    const truce = assessFactionThreats(cities, Owner.CCP, relations, '1931-06-01', 0)[0]!
    expect(truce.truce).toBe(true)
    expect(truce.level).toBe('watch')
    expect(truce.note).toContain('停战冷却')

    const expired = assessFactionThreats(cities, Owner.CCP, relations, '1931-09-01', 0)[0]!
    expect(expired.truce).toBe(false)
    expect(expired.level).toBe('warning') // 和平 + 2.0 ≥ 1.5
  })
})

describe('assessFactionThreats —— 断供提级', () => {
  it('未宣战但断供且 ratio ≥ 1.0 → critical', () => {
    const cities: Record<string, CityState> = {
      [GZ]: unsuppliedCity(10),
      [SG]: city(SG, '韶关', Owner.KMT, 10), // ratio 1.0
    }
    const [t] = assessFactionThreats(cities, Owner.CCP, noRelations, DATE, 0)
    expect(t.supplied).toBe(false)
    expect(t.atWar).toBe(false)
    expect(t.ratio).toBe(1.0)
    expect(t.level).toBe('critical')
    expect(t.note).toContain('断供')
  })

  it('同兵力比但已连通补给中心 → 不升级（和平下只是 warning）', () => {
    const cities: Record<string, CityState> = {
      [GZ]: city(GZ, '赣州', Owner.CCP, 10, { cityLevel: 3 }),
      [SG]: city(SG, '韶关', Owner.KMT, 15), // 1.5
    }
    const [t] = assessFactionThreats(cities, Owner.CCP, noRelations, DATE, 0)
    expect(t.supplied).toBe(true)
    expect(t.level).toBe('warning')
    expect(t.note).not.toContain('断供')
  })
})

describe('assessFactionThreats —— 中立过滤（includeNeutral）', () => {
  const cities: Record<string, CityState> = {
    [GZ]: hubCity(),
    [MZ]: city(MZ, '梅州', Owner.NEUTRAL, 20),
  }

  it('默认忽略中立 / 无主邻城', () => {
    expect(assessFactionThreats(cities, Owner.CCP, noRelations, DATE, 0)).toEqual([])
  })

  it('includeNeutral 开启后纳入中立邻城', () => {
    const threats = assessFactionThreats(cities, Owner.CCP, noRelations, DATE, 0, 12, {
      includeNeutral: true,
    })
    expect(threats).toHaveLength(1)
    expect(threats[0]!.enemyOwner).toBe(Owner.NEUTRAL)
    expect(threats[0]!.ratio).toBe(2)
  })

  it('includeNeutral 显式 false 与缺省行为一致', () => {
    expect(
      assessFactionThreats(cities, Owner.CCP, noRelations, DATE, 0, 12, {
        includeNeutral: false,
      }),
    ).toEqual([])
  })
})

describe('assessFactionThreats —— 排序与去重', () => {
  const cities: Record<string, CityState> = {
    [GZ]: hubCity(),
    [SG]: city(SG, '韶关', Owner.KMT, 30), // 3.0 critical
    [CZ]: city(CZ, '郴州', Owner.KMT, 12), // 1.2 critical（边界）
    [MZ]: city(MZ, '梅州', Owner.KMT, 9), // 0.9 warning
  }

  it('先按等级、再按兵力比降序', () => {
    const threats = assessFactionThreats(cities, Owner.CCP, warKmt, DATE, 0)
    expect(threats.map((t) => t.level)).toEqual(['critical', 'critical', 'warning'])
    expect(keysOf(threats)).toEqual([`${GZ}>${SG}`, `${GZ}>${CZ}`, `${GZ}>${MZ}`])
    expect(threats[0]!.ratio).toBeGreaterThanOrEqual(threats[1]!.ratio)
  })

  it('同等级同兵力比时按 gb 稳定排序（不依赖邻接表顺序）', () => {
    const twoMine: Record<string, CityState> = {
      [GZ]: hubCity(),
      [SG]: city(SG, '韶关', Owner.CCP, 10, { cityLevel: 3 }),
      [HY]: city(HY, '河源', Owner.KMT, 20), // 同敌城分别接壤赣州与韶关，比值同为 2.0
    }
    const threats = assessFactionThreats(twoMine, Owner.CCP, warKmt, DATE, 0)
    expect(keysOf(threats)).toEqual([`${GZ}>${HY}`, `${SG}>${HY}`])
    expect(threats[0]!.ratio).toBe(2)
    expect(threats[1]!.ratio).toBe(2)
  })

  it('(myGb, enemyGb) 去重：键唯一，同一敌城从两座己方城看是两条独立条目', () => {
    const twoMine: Record<string, CityState> = {
      [GZ]: hubCity(),
      [SG]: city(SG, '韶关', Owner.CCP, 10, { cityLevel: 3 }),
      [HY]: city(HY, '河源', Owner.KMT, 20),
      [CZ]: city(CZ, '郴州', Owner.KMT, 8),
    }
    const threats = assessFactionThreats(twoMine, Owner.CCP, warKmt, DATE, 0)
    const keys = keysOf(threats)
    expect(new Set(keys).size).toBe(keys.length)
    // 河源与郴州在真实邻接表中均同时接壤赣州与韶关 → 各两条
    expect(keys.filter((k) => k.endsWith(HY))).toHaveLength(2)
    expect(keys.filter((k) => k.endsWith(CZ))).toHaveLength(2)
  })
})

describe('assessFactionThreats —— limit 截断', () => {
  const cities: Record<string, CityState> = {
    [GZ]: hubCity(),
    [SG]: city(SG, '韶关', Owner.KMT, 30),
    [CZ]: city(CZ, '郴州', Owner.KMT, 12),
    [MZ]: city(MZ, '梅州', Owner.KMT, 9),
  }

  it('limit 截断保留最严重者', () => {
    const threats = assessFactionThreats(cities, Owner.CCP, warKmt, DATE, 0, 1)
    expect(threats).toHaveLength(1)
    expect(threats[0]!.enemyGb).toBe(SG)
  })

  it('limit <= 0 表示不限条数', () => {
    expect(assessFactionThreats(cities, Owner.CCP, warKmt, DATE, 0, 0)).toHaveLength(3)
    expect(assessFactionThreats(cities, Owner.CCP, warKmt, DATE, 0, -1)).toHaveLength(3)
  })

  it('默认 limit 为 12', () => {
    const many: Record<string, CityState> = {
      [GZ]: hubCity(),
      [SG]: city(SG, '韶关', Owner.CCP, 10, { cityLevel: 3 }),
      [MZ]: city(MZ, '梅州', Owner.CCP, 10, { cityLevel: 3 }),
    }
    for (const gb of [...adjacentOf(GZ), ...adjacentOf(SG), ...adjacentOf(MZ)]) {
      if (gb === GZ || gb === SG || gb === MZ) continue
      many[gb] = city(gb, `敌${gb}`, Owner.KMT, 30)
    }
    expect(assessFactionThreats(many, Owner.CCP, warKmt, DATE, 0, 0).length).toBeGreaterThan(12)
    expect(assessFactionThreats(many, Owner.CCP, warKmt, DATE, 0)).toHaveLength(12)
  })
})

describe('summarizeThreats', () => {
  it('按等级计数，空数组归零', () => {
    const cities: Record<string, CityState> = {
      [GZ]: hubCity(),
      [SG]: city(SG, '韶关', Owner.KMT, 30), // 3.0 交战 → critical
      [CZ]: city(CZ, '郴州', Owner.KMT, 9), // 0.9 交战 → warning
      [MZ]: city(MZ, '梅州', Owner.KMT, 5), // 0.5 交战 → watch
    }
    const threats = assessFactionThreats(cities, Owner.CCP, warKmt, DATE, 0)
    expect(summarizeThreats(threats)).toEqual({ critical: 1, warning: 1, watch: 1 })
    expect(summarizeThreats([])).toEqual({ critical: 0, warning: 0, watch: 0 })
  })

  it('只统计传入列表，计数总和等于列表长度', () => {
    const cities: Record<string, CityState> = {
      [GZ]: hubCity(),
      [SG]: city(SG, '韶关', Owner.KMT, 30),
      [CZ]: city(CZ, '郴州', Owner.KMT, 12),
      [MZ]: city(MZ, '梅州', Owner.KMT, 9),
    }
    const threats = assessFactionThreats(cities, Owner.CCP, warKmt, DATE, 0)
    const counts = summarizeThreats(threats)
    expect(counts.critical + counts.warning + counts.watch).toBe(threats.length)
    expect(counts).toEqual({ critical: 2, warning: 1, watch: 0 })
  })
})

describe('note 文案', () => {
  it('交战态包含外交态与一位小数的兵力比', () => {
    const cities: Record<string, CityState> = {
      [GZ]: hubCity(),
      [SG]: city(SG, '韶关', Owner.KMT, 30),
    }
    const [atWar] = assessFactionThreats(cities, Owner.CCP, warKmt, DATE, 0)
    expect(atWar.note).toContain('交战')
    expect(atWar.note).toContain('兵力比 3.0')

    const [peace] = assessFactionThreats(cities, Owner.CCP, noRelations, DATE, 0)
    expect(peace.note).toContain('对峙')
  })
})
