/**
 * 规则 AI —— 次要势力零 LLM 决策兜底（设计文档 §5.5 attackScore 启发式的落地）。
 *
 * 目标：让"无关且体量小"的势力（规则池）确定性活动，世界不再因保守 prompt + 缺邻接
 * 而整局静止。纯函数 + 读 store 当前态，输出与事件日志一一对应 → replay 安全。
 *
 * 行为（每势力每回合至多 1 条指令，由调度层再按全局预算收敛）：
 * 1. 求战：邻接他方/中立城，attackScore = cityLevel×3 + industry×2 + food − fort 排序，
 *    兵力优势满足「野心系数」门槛 → battle（试探进攻，走既有 executeOrder 管线）；
 * 2. 守势：己方边界城受邻接敌城威胁 → 调后方富余城增援 / 征兵 / 筑防；
 * 3. 成长：无战事且国库富余 → 征兵补弱城 / 发展工业（养兵蓄势）；
 * 4. 野心扰动：每势力确定性野心系数（0 守成 ~ 1 扩张），好战势力进攻门槛更低。
 *
 * 合法性边界（可达性用邻接表自证，所有权由 validateFactionOrder 战略校验兜底）：
 * - battle 的 from/to 必须邻接；
 * - 不打同盟 / 停战冷却中 / 己方城市 / 无人空城；
 * - 已在 active 战斗中的势力不重复下令（战斗由 P4a 公式结算自然演进）。
 */
import { useGameStore } from '@/stores/game'
import type { CityState } from '@/stores/game'
import { Owner, OWNER_LABELS } from '@/data/owners'
import { adjacentOf } from '@/data/cityAdjacency'
import { isAllied, isInTruce, type Relation } from './diplomacy'
import { detectHegemon } from './hegemonBalance'
import type { GameOrder } from './gameOrders'
import {
  RULE_AI_RECRUIT_CAP_K,
  RULE_AI_DEVELOP_AMOUNT,
  RULE_AI_FORTIFY_AMOUNT,
  RULE_AI_TREASURY_RESERVE,
  RULE_AI_GRANARY_RESERVE,
  RULE_AI_MAX_NEW_BATTLES_PER_TURN,
  RULE_AI_MAX_ACTIVE_BATTLES,
  RULE_AI_MAX_ORDERS_PER_TURN,
  RECRUIT_SILVER_PER_K,
  RECRUIT_FOOD_PER_K,
  DEVELOP_SILVER_PER_POINT,
  FORTIFY_SILVER_PER_POINT,
  RALLY_SILVER_FLAT,
  RALLY_SILVER_PER_POINT,
} from '@/data/gameConfig'

/** 势力代码 → 中文名（决策摘要用） */
const labelOf = (f: Owner): string => OWNER_LABELS[f] ?? f

/**
 * 野心系数（0 守成 ~ 1 扩张）——按势力确定性写死，参考 owners.ts OWNER_DETAILS.personality：
 * 日本关东军/马家军/桂系好战扩张；西藏凭险自守最保守；晋系/黔系/滇系守成持重。
 */
const AGGRESSION: Record<Owner, number> = {
  [Owner.KMT]: 0.5,
  [Owner.CCP]: 0.55,
  [Owner.JPN]: 0.9,
  [Owner.NEA]: 0.5,
  [Owner.SHX]: 0.35,
  [Owner.GXC]: 0.8,
  [Owner.SCC]: 0.45,
  [Owner.MA]: 0.85,
  [Owner.XJ]: 0.4,
  [Owner.TIB]: 0.2,
  [Owner.YUN]: 0.4,
  [Owner.GUI]: 0.3,
  [Owner.NEUTRAL]: 0,
}

/** 读取势力野心系数（未知势力取 0.5 中值）。 */
export function aggressionOf(f: Owner): number {
  return AGGRESSION[f] ?? 0.5
}

/** 战略价值（设计文档 §5.5）。数值越高越值得进攻。 */
export function attackScoreOf(c: { cityLevel?: number; industry?: number; food?: number; fort?: number }): number {
  return (c.cityLevel ?? 0) * 3 + (c.industry ?? 0) * 2 + (c.food ?? 0) - (c.fort ?? 0)
}

/** 规则 AI 单势力单条决策结果。 */
export interface RuleDecision {
  faction: Owner
  order: GameOrder
  /** 决策权重：battle 最高（冲突优先），其次增援/征兵等。同权重按势力顺序稳定。 */
  priority: number
  /** battle 决策的目标战略价值（跨势力 battle 预算用；非 battle 决策缺省） */
  score?: number
  /** 决策摘要（调试 / 日志用） */
  reason: string
}

const PRIORITY_BATTLE = 100
const PRIORITY_REINFORCE = 60
const PRIORITY_GROW = 20

/** 是否在 active 战斗中（规则 AI 对交战势力不重复下令，交给 P4a 结算自然演进）。 */
function isInActiveBattle(faction: Owner): boolean {
  return useGameStore().battles.some(
    (b) => b.active && (b.attacker === faction || b.defender === faction),
  )
}

/** 该城是否面临邻接敌城威胁；返回威胁最大的敌情（敌非中立/非同盟、不在停战期、兵力明显占优）。 */
function threatOnCity(faction: Owner, c: CityState): { enemyOwner: Owner; enemyTroops: number } | null {
  const store = useGameStore()
  const relations = store.relations as Record<string, Relation>
  let worst: { enemyOwner: Owner; enemyTroops: number } | null = null
  for (const adjGb of adjacentOf(c.gb)) {
    const t = store.cities[adjGb]
    if (!t || t.owner === faction || t.owner === Owner.NEUTRAL) continue
    if (isAllied(relations, faction, t.owner)) continue
    if (isInTruce(relations, faction, t.owner, store.currentDate)) continue
    const enemy = t.troops + t.fieldForce
    if (!worst || enemy > worst.enemyTroops) worst = { enemyOwner: t.owner, enemyTroops: enemy }
  }
  if (worst && worst.enemyTroops >= c.troops * 1.1) return worst
  return null
}

/**
 * 决定某势力的本回合动作（至多一条）。faction 应为存活的非玩家势力。
 * 内部只读 store 当前态；调用方负责规则池筛选与全局预算。
 */
export function ruleDecideFaction(faction: Owner): RuleDecision | null {
  const store = useGameStore()
  const cities = store.cities as unknown as Record<string, CityState>
  const relations = store.relations as Record<string, Relation>
  const myCities = Object.values(cities).filter((c) => c.owner === faction)
  if (!myCities.length) return null

  const aggression = aggressionOf(faction)
  const totalTroops = myCities.reduce((s, c) => s + c.troops + c.fieldForce, 0)
  const avgTroops = totalTroops / myCities.length
  const treasury = store.getTreasury(faction)
  const granary = store.getGranary(faction)
  const inBattle = isInActiveBattle(faction)
  // 欠饷破产时停止开战与烧银内政，避免僵尸势力不断提交注定被拒的指令；
  // 但若本方正在进攻（attacker），先止损撤退：持续战斗会继续烧行军/战斗
  // 士气，不撤退则 0 士气反复流血（E2 uncapped 审计 SHX/JPN）。守方不在此
  // 下退令——checkLiveOrder 只允许 attacker 撤回本方战斗、且 reason 必须为
  // 'retreat'，故无进攻战线时仍返回 null（不发无力支付的 battle/内政指令）。
  if (treasury < 0) {
    const front = store.battles.find((b) => b.active && b.attacker === faction)
    if (!front) return null
    return {
      faction,
      priority: PRIORITY_REINFORCE,
      // GameOrder 字段为 id（非 battleId）；reason 必须是 'retreat' 才通过
      // checkLiveOrder，中文说明放在 RuleDecision.reason 与 order.text。
      order: { order: 'stopBattle', id: front.id, reason: 'retreat', text: '国库欠饷，止损撤退' },
      reason: `${labelOf(faction)} 国库欠饷（${treasury}），止损撤退 ${front.id}`,
    }
  }

  // ── ① 求战：交战中不再另开新战线（但仍可走 ② 增援/整军/筑防）──
  if (!inBattle) {
    // 他方城进攻门槛：我方出发城兵力 ≥ 敌城（含外出）× needRatio（野心越高门槛越低）
    const needRatio = Math.max(1.15, 2.4 - aggression * 1.4) // aggression 0.9→1.14→1.15, 0.2→2.12
    // 反滚雪球：每回合只检一次霸主；对 dominant 霸主的城市进攻门槛略降（围堵压力）
    const hegemon = detectHegemon(cities)
    let best: { fromGb: string; toGb: string; score: number } | null = null

    for (const c of myCities) {
      for (const adjGb of adjacentOf(c.gb)) {
        const t = cities[adjGb]
        if (!t || t.owner === faction) continue
        // 无人空城（无守军且低等级）不作为目标：避免规则 AI 极速扫平无主区
        if (t.troops <= 0 && t.cityLevel <= 2) continue

        if (t.owner === Owner.NEUTRAL) {
          // 中立城：低风险蚕食，门槛 = 有兵且略高于守军即可
          if (c.troops < 4 || c.troops < t.troops + 2) continue
          const score = attackScoreOf(t)
          if (!best || score > best.score) best = { fromGb: c.gb, toGb: t.gb, score }
          continue
        }

        // 他方城：同盟 / 停战冷却中不打
        if (isAllied(relations, faction, t.owner)) continue
        if (isInTruce(relations, faction, t.owner, store.currentDate)) continue
        const enemy = t.troops + t.fieldForce
        const effectiveNeedRatio =
          hegemon?.level === 'dominant' && t.owner === hegemon.faction
            ? Math.max(1.05, needRatio - 0.2)
            : needRatio
        if (c.troops < 4 || c.troops < enemy * effectiveNeedRatio) continue
        const score = attackScoreOf(t)
        if (!best || score > best.score) best = { fromGb: c.gb, toGb: t.gb, score }
      }
    }

    if (best) {
      return {
        faction,
        priority: PRIORITY_BATTLE,
        order: { order: 'battle', from: best.fromGb, to: best.toGb },
        score: best.score,
        reason: `${labelOf(faction)} 试探进攻 ${best.toGb}（score=${best.score}，野心 ${aggression.toFixed(2)}）`,
      }
    }
  }

  // ── ② 守势：边界城受威胁 → 后方增援 / 征兵 / 筑防 ──
  const threatened = myCities
    .map((c) => ({ c, threat: threatOnCity(faction, c) }))
    .find((x) => x.threat)

  if (threatened) {
    const { c } = threatened
    const enemyTroops = threatened.threat!.enemyTroops

    // 首选：从其它富余城调兵增援（搬兵比筑防更有活性）
    const donor = myCities
      .filter((x) => x.gb !== c.gb && x.troops >= c.troops + 2)
      .sort((a, b) => b.troops - a.troops)[0]
    if (donor) {
      const want = Math.max(2, Math.ceil(enemyTroops - c.troops))
      const amount = Math.min(donor.troops - 1, want)
      if (amount >= 2) {
        return {
          faction,
          priority: PRIORITY_REINFORCE,
          order: { order: 'moveTroops', from: donor.gb, to: c.gb, amount },
          reason: `${labelOf(faction)} 调兵增援受威胁的 ${c.gb}`,
        }
      }
    }
    // 无可用增援且士气濒临崩溃时先整军稳士气（士气 ≤35 防崩溃），再落入征兵/筑防兜底
    if (
      c.morale <= 35 &&
      treasury - RULE_AI_TREASURY_RESERVE >= RALLY_SILVER_FLAT + 15 * RALLY_SILVER_PER_POINT
    ) {
      return {
        faction,
        priority: PRIORITY_GROW,
        order: { order: 'rally', gb: c.gb, amount: 15 },
        reason: `${labelOf(faction)} 于 ${c.gb} 整军稳士气（士气 ${c.morale}）御敌`,
      }
    }
    // 次选：直接征兵（需国库/粮仓富余）
    const recruitCap = Math.max(0, Math.floor((treasury - RULE_AI_TREASURY_RESERVE) / RECRUIT_SILVER_PER_K))
    const amount = Math.min(RULE_AI_RECRUIT_CAP_K, recruitCap)
    if (amount >= 3 && granary - RULE_AI_GRANARY_RESERVE >= amount * RECRUIT_FOOD_PER_K) {
      return {
        faction,
        priority: PRIORITY_GROW,
        order: { order: 'recruit', gb: c.gb, amount },
        reason: `${labelOf(faction)} 于 ${c.gb} 征兵御敌`,
      }
    }
    // 末选：筑防（只耗银，量小）
    if (treasury - RULE_AI_TREASURY_RESERVE >= RULE_AI_FORTIFY_AMOUNT * FORTIFY_SILVER_PER_POINT) {
      return {
        faction,
        priority: PRIORITY_GROW,
        order: { order: 'fortify', gb: c.gb, amount: RULE_AI_FORTIFY_AMOUNT },
        reason: `${labelOf(faction)} 于 ${c.gb} 筑防御敌`,
      }
    }
    return null
  }

  // ── ③ 成长：仅和平态执行，避免交战势力分散资源 ──
  if (inBattle) return null
  if (treasury - RULE_AI_TREASURY_RESERVE >= 3 * RECRUIT_SILVER_PER_K) {
    const weakest = myCities
      .filter((c) => c.troops < avgTroops * 0.7 && c.troops < RULE_AI_RECRUIT_CAP_K)
      .sort((a, b) => a.troops - b.troops)[0]
    if (weakest && granary - RULE_AI_GRANARY_RESERVE >= 3 * RECRUIT_FOOD_PER_K) {
      const recruitCap = Math.floor((treasury - RULE_AI_TREASURY_RESERVE) / RECRUIT_SILVER_PER_K)
      const amount = Math.min(RULE_AI_RECRUIT_CAP_K, recruitCap)
      if (amount >= 3) {
        return {
          faction,
          priority: PRIORITY_GROW,
          order: { order: 'recruit', gb: weakest.gb, amount },
          reason: `${labelOf(faction)} 于 ${weakest.gb} 征兵养势`,
        }
      }
    }
    // 弱城已补足或粮缺时：发展工业最低城
    const lowestIndustry = myCities.slice().sort((a, b) => a.industry - b.industry)[0]
    if (
      lowestIndustry &&
      lowestIndustry.industry < 60 &&
      treasury - RULE_AI_TREASURY_RESERVE >= RULE_AI_DEVELOP_AMOUNT * DEVELOP_SILVER_PER_POINT
    ) {
      return {
        faction,
        priority: PRIORITY_GROW,
        order: { order: 'develop', gb: lowestIndustry.gb, field: 'industry', amount: RULE_AI_DEVELOP_AMOUNT },
        reason: `${labelOf(faction)} 于 ${lowestIndustry.gb} 发展工业`,
      }
    }
  }

  return null
}

/**
 * 规则池批量决策（调度层入口）：逐势力决策 → 全局预算收敛。
 *
 * 返回 RuleDecision[]（而非裸 GameOrder[]）：新调度架构要求每条指令带
 * ExecutionContext.actor（checkLiveOrder 按 actor 校验「只能指挥己方城市」），
 * 调用方需知道每条指令出自哪个势力。
 *
 * 预算（与 gameConfig RULE_AI_* 对齐）：
 * - 新 battle 全局每回合至多 RULE_AI_MAX_NEW_BATTLES_PER_TURN 场，
 *   且活跃战斗数未达 RULE_AI_MAX_ACTIVE_BATTLES 上限；
 * - 指令总量 ≤ RULE_AI_MAX_ORDERS_PER_TURN（battle 占 1 条）。
 *
 * @param unrelated 分类器给出的非玩家、非 related 势力（调用方已保证排除玩家与灭亡势力）
 */
export function decideRuleMinorFactions(unrelated: Owner[]): RuleDecision[] {
  if (!unrelated.length) return []

  const decisions: RuleDecision[] = []
  for (const f of unrelated) {
    const d = ruleDecideFaction(f)
    if (d) decisions.push(d)
  }
  if (!decisions.length) return []

  const store = useGameStore()
  const activeBattleCount = store.battles.filter((b) => b.active).length
  const picked: RuleDecision[] = []

  // battle 预算：按战略价值取最高的一场，仅当活跃战斗未饱和
  const battles = decisions
    .filter((d) => d.order.order === 'battle')
    .sort((a, b) => (b.score ?? 0) - (a.score ?? 0))
  const canOpenBattle = activeBattleCount < RULE_AI_MAX_ACTIVE_BATTLES
  const battleSlots = Math.max(0, Math.min(RULE_AI_MAX_NEW_BATTLES_PER_TURN, RULE_AI_MAX_ORDERS_PER_TURN))
  if (canOpenBattle && battleSlots > 0) {
    for (const d of battles.slice(0, battleSlots)) picked.push(d)
  }

  // 其余决策按势力顺序填充剩余预算
  let remaining = RULE_AI_MAX_ORDERS_PER_TURN - picked.length
  for (const d of decisions) {
    if (remaining <= 0) break
    if (d.order.order === 'battle') continue
    picked.push(d)
    remaining--
  }

  return picked
}
