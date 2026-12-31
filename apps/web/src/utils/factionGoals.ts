/**
 * 全势力中期战略目标的只读实时评估器。
 *
 * 纯函数：只读传入的城市表（与可选国库），不写回 store、不追加 eventLog、
 * 不修改任何城市对象。进度随当前世界态派生，读档/战斗/外交移交后自动变化，
 * 与 SCC 的 `SOUTHWEST_SCENARIO`（连续守城记录）无关、互不影响。
 *
 * 国库（treasury）不在城市表里，因此以可选第四参传入：数值、含 `treasury`
 * 的对象、或势力→数值的记录均可；不传时国库类步骤按 0 计（不达成），
 * 其余步骤照常评估。UI 层用 `store.getTreasury(faction)` 传入实时银库。
 */
import type { CityState, GoalResolutionRecord } from '@/stores/game'
import { Owner } from '@/data/owners'
import {
  factionGoalId,
  getFactionGoalDef,
  goalDeadlineOf,
  goalResolutionKey,
  type FactionGoalDef,
  type FactionGoalStep,
} from '@/data/factionGoals'
import { getSupplyStatus } from '@/utils/supply'

export interface EvaluatedFactionGoalStep {
  id: string
  label: string
  description: string
  done: boolean
  /** 实时进度文案，如「总兵力 40k / 65k」「已保有 赣州市」 */
  progressText: string
}

export interface FactionGoalEvaluation {
  def: FactionGoalDef
  /** 已完成步骤占比（completedCount / totalSteps * 100，四舍五入） */
  progressPct: number
  completedCount: number
  totalSteps: number
  completed: boolean
  /** 目标期限（自开局起算的回合数，缺省取 gameConfig.GOAL_DEADLINE_TURNS） */
  deadlineTurn: number
  /** 距期限剩余回合数 = deadlineTurn - turnCount（可为负，负值即已超期） */
  remainingTurns: number
  /** 已过期：当前回合 > deadlineTurn 且尚未完成 */
  expired: boolean
  /** 已结算（传入的 resolutions 中存在本势力目标记录；未传或未记录则为 false） */
  resolved: boolean
  /** 结算记录明细（未结算为 undefined） */
  resolution?: GoalResolutionRecord
  steps: EvaluatedFactionGoalStep[]
}

/** 国库入参：银库数值、{ treasury } 对象、或势力→银库记录。 */
export type FactionGoalTreasuryInput =
  | number
  | { treasury?: number }
  | Partial<Record<Owner, number>>

function resolveTreasury(
  faction: Owner,
  input: FactionGoalTreasuryInput | undefined,
): number | undefined {
  if (typeof input === 'number') return Number.isFinite(input) ? input : undefined
  if (input && typeof input === 'object') {
    const direct = (input as { treasury?: unknown }).treasury
    if (typeof direct === 'number' && Number.isFinite(direct)) return direct
    const byFaction = (input as Partial<Record<Owner, number>>)[faction]
    if (typeof byFaction === 'number' && Number.isFinite(byFaction)) return byFaction
  }
  return undefined
}

function cityName(cities: Record<string, CityState>, gb: string): string {
  return cities[gb]?.name ?? gb
}

function round1(value: number): number {
  return Math.round(value * 10) / 10
}

/**
 * 评估某势力当前的中期战略目标进度。
 *
 * @param faction 势力（NEUTRAL 或无目标表返回 null）
 * @param cities 城市表（空表返回 null）
 * @param turnCount 当前回合序号（补给判定 + 期限判定用）
 * @param treasury 实时银库（可选，仅 treasury 类步骤需要）
 * @param resolutions 已结算记录（可选；key = `${faction}:${goalId}`，用于标记 resolved）
 */
export function evaluateFactionGoals(
  faction: Owner,
  cities: Record<string, CityState>,
  turnCount = 0,
  treasury?: FactionGoalTreasuryInput,
  resolutions?: Record<string, GoalResolutionRecord>,
): FactionGoalEvaluation | null {
  if (faction === Owner.NEUTRAL || !cities || Object.keys(cities).length === 0) return null
  const def = getFactionGoalDef(faction)
  if (!def) return null

  const owned = Object.values(cities).filter((city) => city.owner === faction)
  const treasuryValue = resolveTreasury(faction, treasury)

  // 补给通畅城数仅在有 suppliedCities 步骤时计算一次（复用既有补给判定）。
  let suppliedCount: number | null = null
  const suppliedCities = (): number => {
    if (suppliedCount === null) {
      suppliedCount = owned.filter(
        (city) => getSupplyStatus(city.gb, faction, cities, turnCount).supplied,
      ).length
    }
    return suppliedCount
  }

  const numericValue = (step: FactionGoalStep): { current: number; done: boolean; text: string } => {
    const target = step.target ?? 0
    switch (step.kind) {
      case 'totalTroops': {
        const current = owned.reduce((sum, c) => sum + (c.troops ?? 0) + (c.fieldForce ?? 0), 0)
        return { current, done: current >= target, text: `总兵力 ${current}k / ${target}k` }
      }
      case 'avgMorale': {
        const current = owned.length
          ? Math.round(owned.reduce((sum, c) => sum + (c.morale ?? 0), 0) / owned.length)
          : 0
        return { current, done: current >= target, text: `平均士气 ${current} / ${target}` }
      }
      case 'cityCount':
        return {
          current: owned.length,
          done: owned.length >= target,
          text: `城池 ${owned.length} / ${target}`,
        }
      case 'totalIndustry': {
        const current = owned.reduce((sum, c) => sum + (c.industry ?? 0), 0)
        return { current, done: current >= target, text: `工业 ${current} / ${target}` }
      }
      case 'treasury': {
        if (treasuryValue === undefined) {
          return { current: 0, done: false, text: `银库未计入 / ${target}` }
        }
        const current = round1(treasuryValue)
        return { current, done: current >= target, text: `银库 ${current} / ${target}` }
      }
      case 'suppliedCities': {
        const current = suppliedCities()
        return {
          current,
          done: current >= target,
          text: `补给通畅 ${current} / ${target} 城`,
        }
      }
      default:
        return { current: 0, done: false, text: '' }
    }
  }

  const steps: EvaluatedFactionGoalStep[] = def.steps.map((step) => {
    let done = false
    let progressText = ''
    if (step.kind === 'holdCity') {
      const gb = step.gb ?? ''
      done = gb !== '' && cities[gb]?.owner === faction
      const name = cityName(cities, gb)
      progressText = done ? `已保有 ${name}` : `未保有 ${name}`
    } else if (step.kind === 'holdAnyCity') {
      const gbs = step.gbs ?? []
      const held = gbs.find((gb) => cities[gb]?.owner === faction)
      done = held !== undefined
      progressText =
        held !== undefined
          ? `已保有 ${cityName(cities, held)}`
          : `未保有任一：${gbs.map((gb) => cityName(cities, gb)).join(' / ')}`
    } else {
      const result = numericValue(step)
      done = result.done
      progressText = result.text
    }
    return { id: step.id, label: step.label, description: step.description, done, progressText }
  })

  const completedCount = steps.filter((step) => step.done).length
  const totalSteps = steps.length
  const deadlineTurn = goalDeadlineOf(def)
  const remainingTurns = deadlineTurn - turnCount
  const completed = totalSteps > 0 && completedCount === totalSteps
  const expired = !completed && turnCount > deadlineTurn
  const resolution =
    resolutions?.[goalResolutionKey(faction, factionGoalId(faction))] ?? resolutions?.[faction]
  return {
    def,
    progressPct: totalSteps ? Math.round((completedCount / totalSteps) * 100) : 0,
    completedCount,
    totalSteps,
    completed,
    deadlineTurn,
    remainingTurns,
    expired,
    resolved: resolution !== undefined,
    ...(resolution ? { resolution: { ...resolution } } : {}),
    steps,
  }
}
