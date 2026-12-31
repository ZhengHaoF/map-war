/**
 * 结构化内政指令台 —— 纯预览 / 建单 helper（零副作用、零 LLM）。
 *
 * 设计原则：
 * - 不 import store，不写 store；输入全部显式传入（城市快照 + 势力资源 + 回合），
 *   因此可在组件里用 computed 反复调用，也能直接被单测覆盖。
 * - 唯一真相源复用既有管线：成本走 economy.computeActionCost，
 *   曲线阈值走 gameConfig（TAX_INDUSTRY_LINEAR_CAP / FORT_CURVE_SEED），
 *   整合期走 supply.occupationRemaining —— 不在 UI 里另写一套规则。
 * - 合法性仍由 gameplayRules.checkLiveOrder 判定（组件调用），本模块只算数字与提示。
 */

import { computeActionCost, type ActionCost } from '@/utils/economy'
import {
  CITY_CAP_FOOD,
  CITY_CAP_FORT,
  CITY_CAP_INDUSTRY,
  DEVELOP_SILVER_PER_POINT,
  FORTIFY_SILVER_PER_POINT,
  FORT_CURVE_SEED,
  MORALE_MAX,
  OCCUPATION_YIELD_FACTOR,
  RECRUIT_FOOD_PER_K,
  RECRUIT_SILVER_PER_K,
  RALLY_SILVER_FLAT,
  RALLY_SILVER_PER_POINT,
  TAX_INDUSTRY_LINEAR_CAP,
  TAX_PER_INDUSTRY,
} from '@/data/gameConfig'
import { occupationRemaining } from '@/utils/supply'
import type { GameOrder } from './gameOrders'

// ═══════════════════════════════════════
//  类型
// ═══════════════════════════════════════

/** 指令台暴露的 5 个动作（develop 拆成工业 / 粮产两个入口）。 */
export type DomesticActionKind =
  | 'recruit'
  | 'developIndustry'
  | 'developFood'
  | 'fortify'
  | 'rally'

/** 预览涉及的城市数值字段。 */
export type DomesticStatField = 'troops' | 'morale' | 'industry' | 'food' | 'fort'

/** 预览所需的最小城市快照（CityState 满足该结构）。 */
export interface DomesticCitySnapshot {
  gb: string
  name?: string
  troops: number
  morale: number
  industry: number
  food: number
  fort: number
  occupationUntilTurn?: number
}

/** 势力级资源快照。 */
export interface DomesticResources {
  /** 银库（万银） */
  treasury: number
  /** 粮仓（万石） */
  granary: number
  /** 本回合剩余行动点 */
  actionPoints: number
}

/** 滑杆 / 输入框 / 快捷档位。 */
export interface DomesticRange {
  min: number
  max: number
  step: number
  /** 已按 [min, max] 裁剪的常用档位（1 / 5 / 10 / 20）。 */
  presets: number[]
}

/** 预览提示（递减 / 整合等），code 便于测试与样式区分。 */
export interface DomesticWarning {
  code: 'industryTaxCap' | 'fortCurve' | 'integration'
  text: string
}

/** 单个动作的前后对比预览。 */
export interface DomesticPreview {
  kind: DomesticActionKind
  /** 与 checkLiveOrder / scheduler.submit 完全一致的指令 */
  order: GameOrder
  /** 已按合法区间裁剪后的实际数量 */
  amount: number
  cost: ActionCost
  /** 内政指令固定消耗 1 行动点（checkLiveOrder 的 PAID_ORDERS 规则） */
  apCost: number
  treasuryBefore: number
  treasuryAfter: number
  granaryBefore: number
  granaryAfter: number
  apBefore: number
  apAfter: number
  /** 目标字段前后值（recruit=troops / develop=industry|food / fortify=fort / rally=morale） */
  stat: { field: DomesticStatField; before: number; after: number; delta: number; cap: number }
  /** 整合期剩余回合（0 = 已整合） */
  integrationRemaining: number
  warnings: DomesticWarning[]
  range: DomesticRange
}

// ═══════════════════════════════════════
//  常量
// ═══════════════════════════════════════

/** 单次内政增量硬上限，对齐 gameplayRules.checkLiveOrder（“单次内政增量不能超过100”）。 */
export const DOMESTIC_MAX_AMOUNT = 100

/** 快捷档位（超出合法区间时自动裁剪）。 */
const PRESET_AMOUNTS = [1, 5, 10, 20] as const

/** 5 个动作的展示元数据（面板标签页的唯一真相源）。 */
export const DOMESTIC_ACTIONS: readonly {
  kind: DomesticActionKind
  label: string
  /** 数量单位（输入框后缀 / 预览文案） */
  unit: string
  /** 指令台 → GameOrder.order */
  order: 'recruit' | 'develop' | 'fortify' | 'rally'
}[] = [
  { kind: 'recruit', label: '征兵', unit: 'k', order: 'recruit' },
  { kind: 'developIndustry', label: '工业', unit: '点', order: 'develop' },
  { kind: 'developFood', label: '粮产', unit: '点', order: 'develop' },
  { kind: 'fortify', label: '筑防', unit: '点', order: 'fortify' },
  { kind: 'rally', label: '整军', unit: '点士气', order: 'rally' },
]

const ORDER_OF: Record<DomesticActionKind, 'recruit' | 'develop' | 'fortify' | 'rally'> = {
  recruit: 'recruit',
  developIndustry: 'develop',
  developFood: 'develop',
  fortify: 'fortify',
  rally: 'rally',
}

/** 每点数量的成本权重（银 / 粮 / 起步固定银）。 */
const UNIT_COST: Record<
  DomesticActionKind,
  { silverPerUnit: number; foodPerUnit: number; flatSilver: number }
> = {
  recruit: { silverPerUnit: RECRUIT_SILVER_PER_K, foodPerUnit: RECRUIT_FOOD_PER_K, flatSilver: 0 },
  developIndustry: {
    silverPerUnit: DEVELOP_SILVER_PER_POINT,
    foodPerUnit: 0,
    flatSilver: 0,
  },
  developFood: { silverPerUnit: DEVELOP_SILVER_PER_POINT, foodPerUnit: 0, flatSilver: 0 },
  fortify: { silverPerUnit: FORTIFY_SILVER_PER_POINT, foodPerUnit: 0, flatSilver: 0 },
  rally: {
    silverPerUnit: RALLY_SILVER_PER_POINT,
    foodPerUnit: 0,
    flatSilver: RALLY_SILVER_FLAT,
  },
}

// ═══════════════════════════════════════
//  内部 helper
// ═══════════════════════════════════════

/** 保留 1 位小数（与 economy / reducer 的取整口径一致）。 */
function round1(value: number): number {
  return Math.round(value * 10) / 10
}

function statFieldOf(kind: DomesticActionKind): DomesticStatField {
  switch (kind) {
    case 'recruit':
      return 'troops'
    case 'developIndustry':
      return 'industry'
    case 'developFood':
      return 'food'
    case 'fortify':
      return 'fort'
    case 'rally':
      return 'morale'
  }
}

function statCapOf(field: DomesticStatField): number {
  switch (field) {
    case 'industry':
      return CITY_CAP_INDUSTRY
    case 'food':
      return CITY_CAP_FOOD
    case 'fort':
      return CITY_CAP_FORT
    case 'morale':
      return MORALE_MAX
    case 'troops':
      return Number.POSITIVE_INFINITY
  }
}

function statValueOf(city: DomesticCitySnapshot, field: DomesticStatField): number {
  switch (field) {
    case 'industry':
      return city.industry
    case 'food':
      return city.food
    case 'fort':
      return city.fort
    case 'morale':
      return city.morale
    case 'troops':
      return city.troops
  }
}

/** 城市还剩多少“点位”可加（已到上限 → 0）。 */
function headroom(city: DomesticCitySnapshot, field: DomesticStatField): number {
  const cap = statCapOf(field)
  if (!Number.isFinite(cap)) return DOMESTIC_MAX_AMOUNT
  return Math.max(0, Math.floor(cap - statValueOf(city, field)))
}

/** 按当前银粮能买得起的最大数量（向下取整；rally 先扣固定费）。 */
function affordableAmount(kind: DomesticActionKind, resources: DomesticResources): number {
  const unit = UNIT_COST[kind]
  let bySilver = DOMESTIC_MAX_AMOUNT
  if (unit.silverPerUnit > 0) {
    bySilver = Math.floor(
      Math.max(0, resources.treasury - unit.flatSilver) / unit.silverPerUnit,
    )
  }
  let byFood = DOMESTIC_MAX_AMOUNT
  if (unit.foodPerUnit > 0) byFood = Math.floor(Math.max(0, resources.granary) / unit.foodPerUnit)
  return Math.min(bySilver, byFood)
}

// ═══════════════════════════════════════
//  公开 API
// ═══════════════════════════════════════

/** 取动作对应的 GameOrder.order 字面量（预览文案 / 成本计算共用）。 */
export function domesticOrderType(
  kind: DomesticActionKind,
): 'recruit' | 'develop' | 'fortify' | 'rally' {
  return ORDER_OF[kind]
}

/** 动作作用的城市字段。 */
export function domesticStatField(kind: DomesticActionKind): DomesticStatField {
  return statFieldOf(kind)
}

/** 动作对应的 GameOrder（面板提交与预览共用同一份构造，绝不手拼）。 */
export function buildDomesticOrder(
  kind: DomesticActionKind,
  gb: string,
  amount: number,
): GameOrder {
  const value = round1(Math.max(0, amount))
  if (kind === 'recruit') return { order: 'recruit', gb, amount: value }
  if (kind === 'developIndustry')
    return { order: 'develop', gb, amount: value, field: 'industry' }
  if (kind === 'developFood') return { order: 'develop', gb, amount: value, field: 'food' }
  if (kind === 'fortify') return { order: 'fortify', gb, amount: value }
  return { order: 'rally', gb, amount: value }
}

/** 一次性银粮成本（委托 economy.computeActionCost，避免第二套公式）。 */
export function domesticCost(kind: DomesticActionKind, amount: number): ActionCost {
  return computeActionCost(ORDER_OF[kind], round1(Math.abs(amount)))
}

/** 合法数量区间：受单次上限、城市剩余点位、当前银粮三者约束。 */
export function domesticRange(
  kind: DomesticActionKind,
  city: DomesticCitySnapshot,
  resources: DomesticResources,
): DomesticRange {
  const min = 1
  const byCap = headroom(city, statFieldOf(kind))
  const byAffordable = affordableAmount(kind, resources)
  const rawMax = Math.min(DOMESTIC_MAX_AMOUNT, byCap, byAffordable)
  // 银粮不足时仍保留 1 点区间：合法性由 checkLiveOrder 明确拒绝并给出原因，
  // 滑杆也不会退化成长度 0 的非法控件。
  const max = Math.max(min, rawMax)
  const presets = [...new Set(PRESET_AMOUNTS.map((p) => Math.min(p, max)).filter((p) => p >= min))]
  return { min, max, step: 1, presets }
}

/** 把任意输入裁剪到合法区间（整数步进），供输入框 / 滑杆 / 快捷档位共用。 */
export function clampDomesticAmount(
  kind: DomesticActionKind,
  amount: number,
  city: DomesticCitySnapshot,
  resources: DomesticResources,
): number {
  const range = domesticRange(kind, city, resources)
  if (amount === Number.POSITIVE_INFINITY) return range.max
  if (!Number.isFinite(amount)) return range.min
  const stepped = Math.round(amount / range.step) * range.step
  return Math.min(range.max, Math.max(range.min, stepped))
}

/** 递减 / 整合提示（纯字符串，供预览与测试共用）。 */
function buildWarnings(
  kind: DomesticActionKind,
  city: DomesticCitySnapshot,
  amount: number,
  turn: number,
): DomesticWarning[] {
  const warnings: DomesticWarning[] = []
  const field = statFieldOf(kind)
  const before = statValueOf(city, field)
  const after = before + amount

  if (field === 'industry' && after > TAX_INDUSTRY_LINEAR_CAP) {
    warnings.push({
      code: 'industryTaxCap',
      text: `工业 ${after} 点已超 ${TAX_INDUSTRY_LINEAR_CAP} 点税基线：超出部分每点税饷减半（每点仅 ${round1(TAX_PER_INDUSTRY * 0.5)} 万银）`,
    })
  }
  if (field === 'fort' && after > FORT_CURVE_SEED) {
    warnings.push({
      code: 'fortCurve',
      text: `工事 ${after} 点已超 ${FORT_CURVE_SEED} 点基准：超出部分转平方根曲线，防御加成边际递减`,
    })
  }
  const remaining = occupationRemaining(city, turn)
  if (remaining > 0) {
    warnings.push({
      code: 'integration',
      text: `本城整合中 · 剩余 ${remaining} 回合：税粮产出仅 ${Math.round(OCCUPATION_YIELD_FACTOR * 100)}%`,
    })
  }
  return warnings
}

/**
 * 计算一条内政指令的完整预览（成本 / 前后资源 / 前后属性 / 提示）。
 * 纯函数：同样的输入永远得到同样的输出，不读也不写 store。
 */
export function previewDomestic(input: {
  kind: DomesticActionKind
  city: DomesticCitySnapshot
  resources: DomesticResources
  turn: number
  amount: number
}): DomesticPreview {
  const { kind, city, resources, turn } = input
  const range = domesticRange(kind, city, resources)
  const amount = clampDomesticAmount(kind, input.amount, city, resources)
  const cost = domesticCost(kind, amount)
  const field = statFieldOf(kind)
  const before = statValueOf(city, field)

  return {
    kind,
    order: buildDomesticOrder(kind, city.gb, amount),
    amount,
    cost,
    apCost: 1,
    treasuryBefore: resources.treasury,
    treasuryAfter: round1(resources.treasury - cost.silver),
    granaryBefore: resources.granary,
    granaryAfter: round1(resources.granary - cost.food),
    apBefore: resources.actionPoints,
    apAfter: resources.actionPoints - 1,
    stat: {
      field,
      before,
      after: before + amount,
      delta: amount,
      cap: statCapOf(field),
    },
    integrationRemaining: occupationRemaining(city, turn),
    warnings: buildWarnings(kind, city, amount, turn),
    range,
  }
}
