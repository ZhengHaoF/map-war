/** Read-only, one-settlement comparison. Never a win probability or executor. */
import { useGameStore, type BattleInfo } from '@/stores/game'
import { Owner } from '@/data/owners'
import { BATTLE, BATTLE_MIN_ATTRITION_PER_ROUND } from '@/data/gameConfig'
import { computeBaseBattle, type BattleInput } from './battleFormula'
import { expeditionFactor } from './economy'
import { distanceBetween } from './locationResolver'
import { getSupplyStatus } from './supply'
import { previewCampaign, type CampaignPreview } from './campaignPreview'

/** 多轮静态推演结果：只描述基础公式的时间线条，不含任何随机结果。 */
export interface BattleProjection {
  /** 实际推演的轮数（空城为 0） */
  rounds: number
  defenderCollapseRound: number | null
  attackerCollapseRound: number | null
  defenderZeroRound: number | null
  attackerZeroRound: number | null
  finalAtkForce: number
  finalDefTroops: number
  finalAtkMorale: number
  finalDefMorale: number
  /** 达到 maxRounds 时双方都未归零 */
  capped: boolean
}

export interface TacticalAssessment {
  risk: 'high' | 'consider' | 'favorable'
  label: string
  attackerLoss: number
  defenderLoss: number
  attackerMoraleBefore: number
  defenderMoraleBefore: number
  attackerMoraleAfter: number
  defenderMoraleAfter: number
  remainingGarrison: number
  silver: number
  food: number
  reasons: string[]
  /** 多轮基础推演（无条件填充；不改变上一轮数值语义） */
  projection?: BattleProjection
}

function clampMorale(morale: number): number {
  return Math.max(0, Math.min(100, morale))
}

/** 0.1k 粒度取整：兵力池的加减也走 0.1k 网格，不让 4.300000000000001 这类浮点噪声进入展示。 */
function snap01(value: number): number {
  return Math.round(value * 10) / 10
}

/**
 * 纯函数：逐轮重放 computeBaseBattle，得到士气崩溃区 / 兵力耗尽的时间线。
 * 规则与调度器保持一致：减员取 max(BATTLE_MIN_ATTRITION_PER_ROUND, 基础值) 且不超过当前兵力，
 * 士气钳制 [0,100]，崩溃判定发生在该轮士气结算之后（因此最早记为第 1 轮）。
 * 这不含增援、整军、AI 调味减员与随机崩溃判定，只是基础公式的确定性外推。
 */
export function projectBattleTimeline(input: BattleInput, maxRounds = 20): BattleProjection {
  if (input.defTroops <= 0)
    // 空城由正常结算直接占领：第 0 轮即视为守军为零，绝不虚构后续消耗。
    return {
      rounds: 0,
      defenderCollapseRound: null,
      attackerCollapseRound: null,
      defenderZeroRound: 0,
      attackerZeroRound: null,
      finalAtkForce: input.atkForce,
      finalDefTroops: 0,
      finalAtkMorale: clampMorale(input.atkMorale),
      finalDefMorale: clampMorale(input.defMorale),
      capped: false,
    }
  let atkForce = input.atkForce,
    defTroops = input.defTroops,
    atkMorale = clampMorale(input.atkMorale),
    defMorale = clampMorale(input.defMorale)
  let rounds = 0
  let defenderCollapseRound: number | null = null
  let attackerCollapseRound: number | null = null
  let defenderZeroRound: number | null = null
  let attackerZeroRound: number | null = null
  const collapseEnabled = BATTLE.collapse.enabled
  while (rounds < maxRounds && atkForce > 0 && defTroops > 0) {
    rounds++
    const base = computeBaseBattle({ ...input, atkForce, defTroops, atkMorale, defMorale })
    const atkLoss = Math.min(
      atkForce,
      snap01(Math.max(BATTLE_MIN_ATTRITION_PER_ROUND, base.attackerLoss)),
    )
    const defLoss = Math.min(
      defTroops,
      snap01(Math.max(BATTLE_MIN_ATTRITION_PER_ROUND, base.defenderLoss)),
    )
    atkForce = Math.max(0, snap01(atkForce - atkLoss))
    defTroops = Math.max(0, snap01(defTroops - defLoss))
    atkMorale = clampMorale(atkMorale + base.atkMoraleDelta)
    defMorale = clampMorale(defMorale + base.defMoraleDelta)
    if (collapseEnabled && attackerCollapseRound === null && atkMorale <= BATTLE.collapse.threshold)
      attackerCollapseRound = rounds
    if (collapseEnabled && defenderCollapseRound === null && defMorale <= BATTLE.collapse.threshold)
      defenderCollapseRound = rounds
    if (attackerZeroRound === null && atkForce <= 0) attackerZeroRound = rounds
    if (defenderZeroRound === null && defTroops <= 0) defenderZeroRound = rounds
  }
  return {
    rounds,
    defenderCollapseRound,
    attackerCollapseRound,
    defenderZeroRound,
    attackerZeroRound,
    finalAtkForce: Math.max(0, snap01(atkForce)),
    finalDefTroops: Math.max(0, snap01(defTroops)),
    finalAtkMorale: atkMorale,
    finalDefMorale: defMorale,
    capped: attackerZeroRound === null && defenderZeroRound === null && rounds >= maxRounds,
  }
}
export function compareBattle(
  input: BattleInput & {
    remainingGarrison: number
    supplied: boolean
    silver: number
    food: number
  },
): TacticalAssessment {
  const base = computeBaseBattle(input)
  const empty = input.defTroops <= 0 // Scheduler captures empty targets before applying losses.
  const attackerLoss = empty
    ? 0
    : Math.min(
        input.atkForce,
        snap01(Math.max(BATTLE_MIN_ATTRITION_PER_ROUND, base.attackerLoss)),
      )
  const defenderLoss = empty
    ? 0
    : Math.min(
        input.defTroops,
        snap01(Math.max(BATTLE_MIN_ATTRITION_PER_ROUND, base.defenderLoss)),
      )
  const attackerMoraleAfter = Math.max(
    0,
    Math.min(100, input.atkMorale + (empty ? 0 : base.atkMoraleDelta)),
  )
  const defenderMoraleAfter = Math.max(
    0,
    Math.min(100, input.defMorale + (empty ? 0 : base.defMoraleDelta)),
  )
  const attackerRate = attackerLoss / Math.max(0.1, input.atkForce)
  const defenderRate = defenderLoss / Math.max(0.1, input.defTroops)
  const reasons: string[] = []
  const collapse = BATTLE.collapse.enabled && attackerMoraleAfter <= BATTLE.collapse.threshold
  if (collapse) reasons.push('攻方士气已进入或预计进入崩溃判定区间，不代表必然崩溃')
  if (!empty && BATTLE.collapse.enabled && defenderMoraleAfter <= BATTLE.collapse.threshold)
    reasons.push('守方士气已进入或预计进入崩溃判定区间，驻军未耗尽也可能失守，但不代表必然攻占')
  if (attackerRate >= 0.25) reasons.push('单轮基础攻损达到参战兵力的四分之一或更多')
  if (input.remainingGarrison < 2) reasons.push('来源留守不足2k，后方防守较薄弱')
  if (!input.supplied) reasons.push('断供削弱进攻战力，应比较恢复连接与继续进攻')
  if (!empty && defenderRate <= attackerRate)
    reasons.push('基础比例消耗并未明显有利于攻方，城防与地形可能拖长战线')
  if (empty) reasons.push('目标当前无驻军，占领仍由正常系统结算')
  const projection = projectBattleTimeline(input)
  const attackerCollapsesFirst =
    !empty &&
    projection.attackerCollapseRound !== null &&
    (projection.defenderCollapseRound === null ||
      projection.attackerCollapseRound < projection.defenderCollapseRound) &&
    (projection.defenderZeroRound === null ||
      projection.attackerCollapseRound <= projection.defenderZeroRound)
  if (attackerCollapsesFirst) {
    reasons.push(
      `静态推演：攻方预计第${projection.attackerCollapseRound}轮先于守方进入崩溃区间，易遭反制溃败`,
    )
  }
  const risk =
    collapse || attackerRate >= 0.25 || attackerCollapsesFirst
      ? 'high'
      : input.remainingGarrison < 2 ||
          !input.supplied ||
          (!empty && defenderRate < attackerRate * 1.2)
        ? 'consider'
        : 'favorable'
  if (!reasons.length)
    reasons.push(
      risk === 'consider'
        ? '双方基础比例消耗差距较小，尚不足以判为相对有利'
        : '当前基础比例消耗相对有利，但敌方增援或士气变化可能逆转局面',
    )
  return {
    risk,
    label: risk === 'high' ? '风险较高' : risk === 'consider' ? '需要权衡' : '相对有利',
    projection,
    attackerLoss,
    defenderLoss,
    attackerMoraleBefore: input.atkMorale,
    defenderMoraleBefore: input.defMorale,
    attackerMoraleAfter,
    defenderMoraleAfter,
    remainingGarrison: snap01(input.remainingGarrison),
    silver: input.silver,
    food: input.food,
    reasons,
  }
}
export function assessCampaign(preview: CampaignPreview): TacticalAssessment | null {
  if (!preview.ok || preview.order.order !== 'battle' || !preview.route) return null
  const store = useGameStore()
  const from = store.cities[preview.order.from!],
    to = store.cities[preview.targetGb]
  if (!from || !to || !Number.isFinite(preview.fightingTroops) || preview.fightingTroops! <= 0)
    return null
  return compareBattle({
    atkForce: preview.fightingTroops!,
    defTroops: to.troops,
    atkMorale: from.morale,
    defMorale: to.morale,
    fort: to.fort,
    terrain: to.terrain,
    distanceFactor:
      expeditionFactor(preview.route.costDistanceKm) * (preview.supply?.battleFactor ?? 1),
    remainingGarrison: from.troops - (preview.order.deployAmount ?? 0),
    supplied: preview.supply?.supplied ?? true,
    silver: preview.silver ?? 0,
    food: preview.food ?? 0,
  })
}
export function assessActiveBattle(battle: BattleInfo): TacticalAssessment | null {
  const store = useGameStore(),
    from = store.cities[battle.from],
    to = store.cities[battle.to]
  if (
    !battle.active ||
    !from ||
    !to ||
    from.owner !== battle.attacker ||
    to.owner !== battle.defender ||
    from.fieldForce <= 0
  )
    return null
  const supply =
    battle.supplyRulesVersion === 1
      ? getSupplyStatus(battle.from, battle.attacker, store.cities, store.turnCount)
      : undefined
  const distance = battle.marchDistanceKm ?? distanceBetween(battle.from, battle.to)
  return compareBattle({
    atkForce: from.fieldForce,
    defTroops: to.troops,
    atkMorale: from.morale,
    defMorale: to.morale,
    fort: to.fort,
    terrain: to.terrain,
    distanceFactor:
      (distance === null ? 1 : expeditionFactor(distance)) * (supply?.battleFactor ?? 1),
    remainingGarrison: from.troops,
    supplied: supply?.supplied ?? true,
    silver: 0,
    food: 0,
  }) // Existing march fee is sunk, not charged again per round.
}
/** 多轮推演的中文短句（只描述基础公式时间线，不断言结果）。 */
export function projectionText(projection: BattleProjection): string {
  if (projection.rounds === 0) return '静态推演：目标当前无驻军，无需多轮推演。'
  const parts: string[] = []
  if (projection.defenderCollapseRound !== null)
    parts.push(
      `守方士气预计第${projection.defenderCollapseRound}轮进入崩溃判定区（≤${BATTLE.collapse.threshold}，仍是概率判定）`,
    )
  if (projection.attackerCollapseRound !== null)
    parts.push(
      `攻方士气预计第${projection.attackerCollapseRound}轮进入崩溃判定区（仍是概率判定）`,
    )
  if (projection.defenderZeroRound !== null && projection.defenderZeroRound > 0)
    parts.push(`守军兵力预计第${projection.defenderZeroRound}轮耗尽`)
  if (projection.attackerZeroRound !== null && projection.attackerZeroRound > 0)
    parts.push(`攻方兵力预计第${projection.attackerZeroRound}轮耗尽`)
  if (projection.capped && projection.defenderCollapseRound === null && projection.attackerCollapseRound === null)
    parts.push(`推演${projection.rounds}轮内双方均未崩溃或耗尽，战线可能长期僵持`)
  return parts.length ? `静态推演：${parts.join('；')}。` : ''
}
export function tacticalText(value: TacticalAssessment): string {
  const projection = value.projection ? projectionText(value.projection) : ''
  return `${value.label}：下一次结算基础估计攻损${value.attackerLoss}k/守损${value.defenderLoss}k，攻方士气${value.attackerMoraleBefore}→${value.attackerMoraleAfter}/守方士气${value.defenderMoraleBefore}→${value.defenderMoraleAfter}，来源留守${value.remainingGarrison}k；本次行军银${value.silver}/粮${value.food}。${value.reasons.join('；')}。${moraleRuleText()}${projection}这是静态基础比较，不含后续增援、整军、AI 调味突发减员与随机崩溃判定，不是胜率或胜利保证。`
}
export function moraleRuleText(): string {
  return BATTLE.collapse.enabled
    ? `双方士气≤${BATTLE.collapse.threshold}进入崩溃判定区间；攻方崩溃可能撤退，守方崩溃可能失城，并非必然结果。`
    : '当前未启用士气崩溃判定。'
}
export function affordableCampaign(
  from: string,
  to: string,
  maximum: number,
  kind: 'battle' | 'moveTroops',
  actor: Owner,
): CampaignPreview {
  const full = previewCampaign(from, to, maximum, kind, actor)
  if (full.ok || !Number.isFinite(maximum) || maximum <= 0 || !full.reason?.includes('银粮不足'))
    return full
  let low = kind === 'battle' && (useGameStore().cities[from]?.fieldForce ?? 0) > 0 ? 0 : 1
  let high = Math.floor(maximum * 10),
    best: CampaignPreview | undefined
  while (low <= high) {
    const mid = Math.floor((low + high) / 2)
    const candidate = previewCampaign(from, to, mid / 10, kind, actor)
    if (candidate.ok) {
      best = candidate
      low = mid + 1
    } else high = mid - 1
  }
  return best ?? full
}
export function setbackAdvice(reason: string): string {
  if (/gb|拼写|结构预检/.test(reason))
    return '修正指令名和必填字段；内政目标使用gb，不以缩量替代结构修正。'
  if (/银粮|预算|资金/.test(reason))
    return '用当前银粮重算整批费用，可减少兵力或行动数量；缩量仍须正常路线与外交检查。'
  if (/行动点/.test(reason)) return '减少付费动作或等待行动点恢复；自己的活动战线仍可合法撤退。'
  if (/停战|同盟|宣战/.test(reason)) return '改为合法内政或等待，不为制造反击绕过外交限制。'
  if (/路线|连接|己方城市|第三方/.test(reason))
    return '重新选择合法来源与目标；减少兵力不能修复无连接或穿越第三方。'
  return '依据当前世界状态调整计划，不把历史失败当作系统已执行。'
}
