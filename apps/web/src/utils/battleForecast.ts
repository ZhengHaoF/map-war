/**
 * 战前试算 —— simulateSiege 纯函数（P2 战前试算）
 *
 * 与真实结算（useGameScheduler.settleActiveBattles 的公式主干）同构：
 * 每回合调用 computeBaseBattle，损耗各自 clamp 下限 BATTLE_MIN_ATTRITION_PER_ROUND、
 * 上限不超过现存兵力；士气按公式 deltas 更新（下限 0）；重复至破城 / 攻方力竭 / 超回合截断。
 *
 * 明确不纳入（确定性之外的部分，试算不做伪精确）：
 * - AI 调味 shock/morale（随机突发）→ 免责标注说明实际 ±30% 属正常；
 * - 士气崩溃判定 checkMoraleCollapse（概率事件）→ 仅当某方士气在推演中跌破阈值时生成 riskNote；
 * - 守方被增援 / 攻方补兵 / 围攻多路共享野战池 → 试算假设封闭战场；
 * - 战斗结束时的单胜奖励/威慑扩散士气事件、回合间经济 tick 士气变化 → 只影响士气终点读数。
 *
 * 无 Vue / Pinia 依赖，可单测。
 */

import { computeBaseBattle } from '@/utils/battleFormula'
import { BATTLE_MIN_ATTRITION_PER_ROUND, BATTLE as BATTLE_RULES } from '@/data/gameConfig'

export type ForecastOutcome = 'capture' | 'rout' | 'stale'

export interface ForecastInput {
  /** 拟投入的攻方野战兵力（k，= 出征的 deployAmount 等） */
  atkForce: number
  /** 守方当前驻军（k） */
  defTroops: number
  atkMorale: number
  defMorale: number
  fort: number
  terrain?: string
  /** 远征衰减系数 [0.4,1.0]，由 expeditionFactor(distanceBetween) 预计算后传入 */
  distanceFactor?: number
}

export interface ForecastResult {
  outcome: ForecastOutcome
  /** 预计结算回合数（每次「结束回合」结算一次） */
  turns: number
  attackerLeft: number
  defenderLeft: number
  atkMoraleEnd: number
  defMoraleEnd: number
  attackerLossTotal: number
  defenderLossTotal: number
  /** 风险提示：士气逼近崩溃线 / 参数异常等；无风险则空串 */
  riskNote: string
}

const COLLAPSE_THRESHOLD = (BATTLE_RULES.collapse?.threshold ?? 20)

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v))
}

/**
 * 逐回合推演一场封闭攻防。
 * @param maxTurns 推演回合上限（防御性截断，防永不破城死循环）
 */
export function simulateSiege(input: ForecastInput, maxTurns = 30): ForecastResult {
  const r: ForecastResult = {
    outcome: 'stale',
    turns: 0,
    attackerLeft: input.atkForce,
    defenderLeft: input.defTroops,
    atkMoraleEnd: input.atkMorale,
    defMoraleEnd: input.defMorale,
    attackerLossTotal: 0,
    defenderLossTotal: 0,
    riskNote: '',
  }

  if (!(input.atkForce > 0) || !(input.defTroops > 0)) {
    if (input.atkForce > 0 && input.defTroops <= 0) {
      // 守方无驻军 → 直接占领（引擎下回合即 capture，无需推演）
      r.outcome = 'capture'
      r.riskNote = '守方无驻军，将直接占领'
    } else {
      r.riskNote = input.atkForce <= 0 ? '攻方无兵，无法开战' : '守方无驻军'
    }
    return r
  }

  let atk = input.atkForce
  let def = input.defTroops
  let aMor = clamp(input.atkMorale, 0, 100)
  let dMor = clamp(input.defMorale, 0, 100)
  let aLossTotal = 0
  let dLossTotal = 0
  let lowMoraleRisk = ''

  for (let t = 1; t <= maxTurns; t++) {
    // 与 settleActiveBattles 同一入口：攻方野战 vs 守方驻军
    const base = computeBaseBattle({
      atkForce: atk,
      defTroops: def,
      atkMorale: aMor,
      defMorale: dMor,
      fort: input.fort,
      terrain: input.terrain,
      distanceFactor: input.distanceFactor ?? 1.0,
    })

    // 损耗 clamp：下限保底 1，上限不超现存兵力（与结算器一致）
    const aLoss = clamp(base.attackerLoss, BATTLE_MIN_ATTRITION_PER_ROUND, atk)
    const dLoss = clamp(base.defenderLoss, BATTLE_MIN_ATTRITION_PER_ROUND, def)

    atk -= aLoss
    def -= dLoss
    aLossTotal += aLoss
    dLossTotal += dLoss

    // 士气按公式 delta（下限 0），并记录是否触及崩溃线（供 riskNote）
    aMor = clamp(aMor + base.atkMoraleDelta, 0, 100)
    dMor = clamp(dMor + base.defMoraleDelta, 0, 100)
    if (!lowMoraleRisk) {
      if (aMor <= COLLAPSE_THRESHOLD) lowMoraleRisk = `攻方士气跌至 ${Math.round(aMor)}（≤${COLLAPSE_THRESHOLD}），有崩溃溃败风险`
      else if (dMor <= COLLAPSE_THRESHOLD) lowMoraleRisk = `守方士气跌至 ${Math.round(dMor)}（≤${COLLAPSE_THRESHOLD}），有提前破城风险`
    }

    if (def <= 0) {
      r.outcome = 'capture'
      r.turns = t
      break
    }
    if (atk <= 0) {
      r.outcome = 'rout'
      r.turns = t
      break
    }
    if (t === maxTurns) {
      r.outcome = 'stale'
      r.turns = t
    }
  }

  r.attackerLeft = Math.max(0, atk)
  r.defenderLeft = Math.max(0, def)
  r.atkMoraleEnd = Math.round(aMor)
  r.defMoraleEnd = Math.round(dMor)
  r.attackerLossTotal = Math.round(aLossTotal)
  r.defenderLossTotal = Math.round(dLossTotal)

  if (r.outcome === 'stale') {
    r.riskNote = `超过 ${maxTurns} 回合未见分晓（僵持）。若双方持续增援可能更久`
  } else if (lowMoraleRisk) {
    r.riskNote = lowMoraleRisk
  }

  return r
}

/** 由试算结果生成一段简洁的中文结论（供面板直接展示） */
export function forecastSummary(f: ForecastResult): string {
  switch (f.outcome) {
    case 'capture':
      return `预计第 ${f.turns} 回合破城，攻方余 ${f.attackerLeft}k 进驻；攻损 ${f.attackerLossTotal}k、守损 ${f.defenderLossTotal}k。`
    case 'rout':
      return `预计第 ${f.turns} 回合攻方力竭溃败（守方余 ${f.defenderLeft}k），不宜强攻。`
    case 'stale':
      return `预计 ${f.turns} 回合内无法分出胜负，将陷入僵持消耗。`
  }
}
