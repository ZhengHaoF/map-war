/**
 * 结构化内政指令台 helper 单测（零 LLM / 零 store）。
 *
 * 覆盖：建单、成本、工业税基线提醒、工事 sqrt 递减提醒、占领整合提醒、区间裁剪与快捷档位。
 */
import { describe, it, expect } from 'vitest'
import {
  DOMESTIC_ACTIONS,
  DOMESTIC_MAX_AMOUNT,
  buildDomesticOrder,
  clampDomesticAmount,
  domesticCost,
  domesticOrderType,
  domesticRange,
  previewDomestic,
  type DomesticActionKind,
  type DomesticCitySnapshot,
  type DomesticResources,
} from '../utils/domesticPreview'
import {
  CITY_CAP_FORT,
  CITY_CAP_INDUSTRY,
  FORT_CURVE_SEED,
  TAX_INDUSTRY_LINEAR_CAP,
} from '@/data/gameConfig'
import { computeActionCost } from '../utils/economy'

function makeCity(overrides: Partial<DomesticCitySnapshot> = {}): DomesticCitySnapshot {
  return {
    gb: '156511500',
    name: '宜宾',
    troops: 10,
    morale: 70,
    industry: 10,
    food: 12,
    fort: 20,
    occupationUntilTurn: 0,
    ...overrides,
  }
}

function makeResources(overrides: Partial<DomesticResources> = {}): DomesticResources {
  return { treasury: 100, granary: 100, actionPoints: 6, ...overrides }
}

const preview = (kind: DomesticActionKind, amount: number, overrides: {
  city?: Partial<DomesticCitySnapshot>
  resources?: Partial<DomesticResources>
  turn?: number
} = {}) =>
  previewDomestic({
    kind,
    amount,
    city: makeCity(overrides.city),
    resources: makeResources(overrides.resources),
    turn: overrides.turn ?? 0,
  })

describe('buildDomesticOrder：5 个动作映射到合法 GameOrder', () => {
  it('recruit 构造征兵指令', () => {
    expect(buildDomesticOrder('recruit', 'gb1', 5)).toEqual({ order: 'recruit', gb: 'gb1', amount: 5 })
  })

  it('developIndustry / developFood 带正确 field', () => {
    expect(buildDomesticOrder('developIndustry', 'gb1', 3)).toEqual({
      order: 'develop',
      gb: 'gb1',
      amount: 3,
      field: 'industry',
    })
    expect(buildDomesticOrder('developFood', 'gb1', 4)).toEqual({
      order: 'develop',
      gb: 'gb1',
      amount: 4,
      field: 'food',
    })
  })

  it('fortify 与 rally 使用各自 order', () => {
    expect(buildDomesticOrder('fortify', 'gb1', 2)).toEqual({
      order: 'fortify',
      gb: 'gb1',
      amount: 2,
    })
    expect(buildDomesticOrder('rally', 'gb1', 8)).toEqual({ order: 'rally', gb: 'gb1', amount: 8 })
  })

  it('负数 / 小数被归一到非负一位小数', () => {
    expect(buildDomesticOrder('recruit', 'gb1', -5).amount).toBe(0)
    expect(buildDomesticOrder('recruit', 'gb1', 2.34).amount).toBe(2.3)
  })

  it('domesticOrderType 与 5 个动作标签表一致', () => {
    expect(DOMESTIC_ACTIONS.map((a) => a.label)).toEqual(['征兵', '工业', '粮产', '筑防', '整军'])
    expect(domesticOrderType('developFood')).toBe('develop')
    expect(domesticOrderType('rally')).toBe('rally')
  })
})

describe('domesticCost：复用 economy.computeActionCost', () => {
  it('recruit 同时耗银与粮', () => {
    const cost = domesticCost('recruit', 5)
    expect(cost).toEqual(computeActionCost('recruit', 5))
    expect(cost.silver).toBeGreaterThan(0)
    expect(cost.food).toBeGreaterThan(0)
  })

  it('develop（工业 / 粮产）与 fortify 只耗银', () => {
    expect(domesticCost('developIndustry', 5)).toEqual(computeActionCost('develop', 5))
    expect(domesticCost('developFood', 5)).toEqual(computeActionCost('develop', 5))
    expect(domesticCost('developFood', 5).food).toBe(0)
    expect(domesticCost('fortify', 5)).toEqual(computeActionCost('fortify', 5))
  })

  it('rally 含固定起步费，负数按绝对值计费', () => {
    expect(domesticCost('rally', 10)).toEqual(computeActionCost('rally', 10))
    expect(domesticCost('rally', -10)).toEqual(domesticCost('rally', 10))
  })
})

describe('previewDomestic：资源与属性前后值', () => {
  it('扣银 / 扣粮 / 扣 1 行动点，并给出属性增量', () => {
    const p = preview('recruit', 5)
    expect(p.order).toEqual({ order: 'recruit', gb: '156511500', amount: 5 })
    expect(p.apCost).toBe(1)
    expect(p.apBefore).toBe(6)
    expect(p.apAfter).toBe(5)
    expect(p.treasuryBefore).toBe(100)
    expect(p.treasuryAfter).toBe(100 - p.cost.silver)
    expect(p.granaryAfter).toBe(100 - p.cost.food)
    expect(p.stat).toMatchObject({ field: 'troops', before: 10, after: 15, delta: 5 })
  })

  it('develop(industry/food) 与 fortify 作用在各自字段', () => {
    expect(preview('developIndustry', 2).stat).toMatchObject({ field: 'industry', after: 12 })
    expect(preview('developFood', 2).stat).toMatchObject({ field: 'food', after: 14 })
    expect(preview('fortify', 2).stat).toMatchObject({ field: 'fort', after: 22 })
    expect(preview('rally', 2).stat).toMatchObject({ field: 'morale', after: 72 })
  })
})

describe('previewDomestic：递减与整合提示', () => {
  it('工业超过 TAX_INDUSTRY_LINEAR_CAP 时提示税饷减半', () => {
    const below = preview('developIndustry', 2, { city: { industry: 10 } })
    expect(below.warnings.map((w) => w.code)).not.toContain('industryTaxCap')

    const beyond = preview('developIndustry', 3, {
      city: { industry: TAX_INDUSTRY_LINEAR_CAP - 1 },
    })
    const warning = beyond.warnings.find((w) => w.code === 'industryTaxCap')
    expect(warning).toBeDefined()
    expect(warning!.text).toContain(String(TAX_INDUSTRY_LINEAR_CAP))
    expect(warning!.text).toContain('减半')
  })

  it('工事超过 FORT_CURVE_SEED 时提示平方根递减', () => {
    const atSeed = preview('fortify', 2, { city: { fort: FORT_CURVE_SEED - 2 } })
    expect(atSeed.warnings.map((w) => w.code)).not.toContain('fortCurve')

    const beyond = preview('fortify', 5, { city: { fort: FORT_CURVE_SEED } })
    const warning = beyond.warnings.find((w) => w.code === 'fortCurve')
    expect(warning).toBeDefined()
    expect(warning!.text).toContain('平方根')
  })

  it('占领整合期内提示剩余回合与 50% 产出', () => {
    const integrated = preview('recruit', 1, { city: { occupationUntilTurn: 0 }, turn: 3 })
    expect(integrated.integrationRemaining).toBe(0)
    expect(integrated.warnings.map((w) => w.code)).not.toContain('integration')

    const occupying = preview('recruit', 1, { city: { occupationUntilTurn: 5 }, turn: 3 })
    expect(occupying.integrationRemaining).toBe(2)
    const warning = occupying.warnings.find((w) => w.code === 'integration')
    expect(warning).toBeDefined()
    expect(warning!.text).toContain('剩余 2 回合')
    expect(warning!.text).toContain('50%')
  })
})

describe('区间裁剪与快捷档位', () => {
  it('受单次上限、城市剩余点位、银粮三者约束', () => {
    expect(
      domesticRange('developIndustry', makeCity({ industry: CITY_CAP_INDUSTRY - 2 }), makeResources())
        .max,
    ).toBe(2)
    expect(domesticRange('fortify', makeCity({ fort: CITY_CAP_FORT }), makeResources()).max).toBe(1)
    // 银 10 万 / 每点 2 万 → 最多 5k 兵
    expect(domesticRange('recruit', makeCity(), makeResources({ treasury: 10, granary: 100 })).max).toBe(5)
    // 粮 3 万石 / 每千 1 万石 → 最多 3k 兵
    expect(domesticRange('recruit', makeCity(), makeResources({ treasury: 1000, granary: 3 })).max).toBe(3)
    expect(domesticRange('recruit', makeCity(), makeResources({ treasury: 99999 })).max).toBe(
      DOMESTIC_MAX_AMOUNT,
    )
  })

  it('快捷档位裁剪到合法区间且去重', () => {
    expect(domesticRange('recruit', makeCity(), makeResources({ treasury: 99999 })).presets).toEqual([
      1, 5, 10, 20,
    ])
    expect(domesticRange('recruit', makeCity(), makeResources({ treasury: 10 })).presets).toEqual([1, 5])
    expect(
      domesticRange('developIndustry', makeCity({ industry: CITY_CAP_INDUSTRY - 2 }), makeResources())
        .presets,
    ).toEqual([1, 2])
  })

  it('clampDomesticAmount 夹紧过低 / 过高 / 非有限输入', () => {
    const city = makeCity()
    const resources = makeResources({ treasury: 10, granary: 100 })
    expect(clampDomesticAmount('recruit', 0, city, resources)).toBe(1)
    expect(clampDomesticAmount('recruit', -4, city, resources)).toBe(1)
    expect(clampDomesticAmount('recruit', 99, city, resources)).toBe(5)
    expect(clampDomesticAmount('recruit', Number.NaN, city, resources)).toBe(1)
    expect(clampDomesticAmount('recruit', Number.POSITIVE_INFINITY, city, resources)).toBe(5)
    expect(clampDomesticAmount('recruit', 2.4, city, resources)).toBe(2)
  })

  it('preview 使用裁剪后的数量建单，保证提交值一定在合法区间', () => {
    const p = preview('recruit', 99, { resources: { treasury: 10, granary: 100 } })
    expect(p.amount).toBe(5)
    expect(p.order.amount).toBe(5)
  })
})
