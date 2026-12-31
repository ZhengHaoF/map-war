/**
 * 战斗基础公式 + AI 调味钳制 + 士气崩溃判定。
 *
 * 纯函数模块，无 Vue / Pinia 依赖，可单测。
 *
 * 架构（用户拍板 2026-07-28）：
 * - 本地公式 = 减员主干（确定性，士气是参数）
 * - AI 调味 = 突发减员 + 士气事件（低频率，戏剧性）
 * - AI 失败 → 纯 base 走人，不阻塞
 */

// ─── 配置 ───

import { BATTLE as BATTLE_RULES, BATTLE_MIN_ATTRITION_PER_ROUND } from '@/data/gameConfig'
import { FORT_CURVE_SEED } from '@/data/gameConfig'

// 向后兼容：保留 BATTLE_RULES 导出（供给测试/调试脚本）
export { BATTLE_RULES }

// ─── 类型 ───

export interface BattleInput {
  atkForce: number
  defTroops: number
  atkMorale: number
  defMorale: number
  fort: number
  terrain?: string
  /** 远征战力衰减系数 [0.4, 1.0]，默认 1.0（无衰减） */
  distanceFactor?: number
}

export interface BaseResult {
  attackerLoss: number
  defenderLoss: number
  atkMoraleDelta: number
  defMoraleDelta: number
}

export interface FlavorEvent {
  type: 'shock' | 'morale'
  side: 'attacker' | 'defender'
  magnitude?: number
  delta?: number
  narrative?: string
}

export interface FlavorResult {
  events: FlavorEvent[]
  narrative?: string
}

export type CollapseSide = 'attacker' | 'defender' | null

// ─── 基础公式 ───

function moraleFactor(morale: number): number {
  const r = BATTLE_RULES
  const raw = 1 + (r.moraleRef - morale) / 100
  return Math.min(r.moraleFactorCeil, Math.max(r.moraleFactorFloor, raw))
}

/**
 * 0.1k 减员粒度（见 docs/battle-rounding-experiment.md）。
 * 1k 取整会把小守军的损失量化成必死一轮、并让 fort 20→60 在守军 ≤10k 时完全不可分辨；
 * 0.1k 取整既保留可分性，又同时抹掉 1.2000000000000002 这类二进制噪声。
 */
const roundLoss = (x: number) => Math.round(x * 10) / 10

function moraleDeltaFromLoss(lossRate: number): number {
  const steps = (Math.max(0, lossRate) * 100) / 10
  return -Math.round(steps * BATTLE_RULES.moraleDamagePer10pct)
}

export function computeBaseBattle(input: BattleInput): BaseResult {
  const r = BATTLE_RULES
  const df = input.distanceFactor ?? 1.0
  const effectiveAtk = input.atkForce * df
  const ratio = Math.min(
    r.ratioClamp[1],
    Math.max(r.ratioClamp[0], effectiveAtk / Math.max(input.defTroops, 1)),
  )
  // 工事收益曲线（防“刷数字”）：种子基准（FORT_CURVE_SEED=20）以下保持线性（与旧公式一致），
  // 之上改 sqrt 凹曲线——堆高边际收益递减（fort 25 线性 1.25 → 曲线 1.5；fort 100 仍 2.0）。
  const rawF =
    input.fort <= FORT_CURVE_SEED
      ? input.fort / 100
      : FORT_CURVE_SEED / 100 +
        (1 - FORT_CURVE_SEED / 100) * Math.sqrt((input.fort - FORT_CURVE_SEED) / (100 - FORT_CURVE_SEED))
  const fortF = 1 + rawF * (r.fortMaxFactor - 1)
  // terrain 键大小写归一：store/seed 存大写（MOUNTAIN/HILL/PLAIN/FOREST），config 键为小写
  const terrainF = r.terrainFactor[(input.terrain ?? 'plain').toLowerCase()] ?? 1.0

  // 守方压力项（Option B，见 docs/battle-attacker-pressure.md）：攻方损耗也要付“对面多强”的代价，
  // 否则“以卵击石”零成本，“别去硬啃重兵坚城”这条决策根本不存在。
  // 压力比 = 守方有效战力 / 攻方有效战力 = (守军 × fortF) / (出兵 × 远征衰减)，钳到 [0, cap]。
  // 直觉（α=0.15、cap=3）：打兵力相当、工事 20 的城 ≈ ×1.18（1+0.15×1.2）；
  // 攻 3 倍守军时触顶 ×1.45（1+0.15×3，已到 cap，再堆守军不再加码）；
  // 打 1k 小守军（60k 攻 1k 守）比值 ≈0.02 → ×1.003，几乎无影响，扫尾与旧手感一致。
  // α=0 时 pressureF 恒为 1（乘 1 逐位不变），即旧公式；攻方士气仍由攻方损耗率推导，守方公式不动。
  const pressureRatio = Math.min(
    r.attackerPressureCap,
    (input.defTroops * fortF) / Math.max(effectiveAtk, 1),
  )
  const pressureF = 1 + r.attackerPressureFactor * pressureRatio

  const atkLossRate = r.baseRate * terrainF * moraleFactor(input.atkMorale) * pressureF
  const defLossRate = r.baseRate * ratio / fortF * moraleFactor(input.defMorale)

  const attackerLoss = Math.max(
    BATTLE_MIN_ATTRITION_PER_ROUND,
    roundLoss(input.atkForce * atkLossRate),
  )
  const defenderLoss = Math.max(
    BATTLE_MIN_ATTRITION_PER_ROUND,
    roundLoss(input.defTroops * defLossRate),
  )

  return {
    attackerLoss,
    defenderLoss,
    atkMoraleDelta: moraleDeltaFromLoss(attackerLoss / Math.max(input.atkForce, 1)),
    // 工事同样庇护守方士气：以同一 fortF 缩放守方士气损失（fort=0 时 1.0 严格不变，
    // fort=20 减伤约 17%、fort=100 约 50%），不改减员与攻方士气公式。
    defMoraleDelta: moraleDeltaFromLoss(
      (defenderLoss / Math.max(input.defTroops, 1)) / fortF,
    ),
  }
}

// ─── 士气崩溃判定（确定性伪随机，replay 安全）───

function seededChance(seed: string): number {
  let h = 2166136261
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return ((h >>> 0) % 1000) / 1000
}

function collapseRate(morale: number): number {
  const c = BATTLE_RULES.collapse
  if (morale > c.threshold) return 0
  const t = 1 - morale / c.threshold
  return Math.min(1, c.baseRate + t * (1 - c.baseRate))
}

export function checkMoraleCollapse(args: {
  battleId: string
  turns: number
  atkMorale: number
  defMorale: number
}): CollapseSide {
  const c = BATTLE_RULES.collapse
  if (!c.enabled) return null

  // 守方优先判定（攻城方天然吃亏）
  for (const [side, morale, salt] of [
    ['defender', args.defMorale, 'def'],
    ['attacker', args.atkMorale, 'atk'],
  ] as const) {
    const rate = collapseRate(morale)
    if (rate > 0 && seededChance(`${args.battleId}|${args.turns}|${salt}`) < rate) {
      return side
    }
  }
  return null
}

// ─── AI 调味钳制（无配额，只封顶单条 magnitude / delta）───

export function clampFlavor(flavor: FlavorResult, base: BaseResult): FlavorResult {
  const cap = BATTLE_RULES.flavor
  // 封顶同样走 0.1k 粒度：基础减员是 0.1k 小数，整数封顶会把 shock 上限抬到 base 之上。
  const remaining = {
    attacker: { shock: roundLoss(base.attackerLoss * cap.shockCap), morale: cap.moraleCap },
    defender: { shock: roundLoss(base.defenderLoss * cap.shockCap), morale: cap.moraleCap },
  }
  const events = (flavor.events ?? [])
    .filter((e) => (e.type === 'shock' || e.type === 'morale') && (e.side === 'attacker' || e.side === 'defender'))
    .map((e) => {
      if (e.type === 'shock') {
        const baseLoss = e.side === 'attacker' ? base.attackerLoss : base.defenderLoss
        const clamped = Math.min(
          Number.isFinite(e.magnitude) ? Math.max(0, roundLoss(e.magnitude!)) : 0,
          roundLoss(baseLoss * cap.shockCap), remaining[e.side].shock,
        )
        remaining[e.side].shock = roundLoss(remaining[e.side].shock - clamped)
        return { ...e, magnitude: clamped }
      }
      const magnitude = Number.isFinite(e.delta) ? Math.min(Math.abs(Math.round(e.delta!)), remaining[e.side].morale) : 0
      const clamped = Math.sign(e.delta ?? 0) * magnitude
      remaining[e.side].morale -= magnitude
      return { ...e, delta: clamped }
    })
    .filter((e) =>
      e.type === 'shock' ? (e.magnitude ?? 0) > 0 : (e.delta ?? 0) !== 0,
    )

  return { events, narrative: flavor.narrative }
}
