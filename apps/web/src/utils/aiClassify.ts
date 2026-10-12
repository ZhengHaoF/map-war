/**
 * 政权分类器（算法 B：近期互动）。
 *
 * 纯函数 —— P2 起点调用，零 AI 成本，确定 + replay 安全。
 * 输入：store（useGameStore），输出：{ related, unrelated }。
 */

import { Owner } from '@/data/owners'
import type { GameEvent } from '@/stores/game'
import { readRelation, type Relation } from './diplomacy'

/** 从事件中提取涉及的势力（actor / target 的城主） */
function extractFactionsFromEvent(
  e: GameEvent,
  getOwner: (gb: string) => Owner | undefined,
): Owner[] {
  const factions: Owner[] = []
  if ('actor' in e && typeof e.actor === 'string') {
    factions.push(e.actor as Owner)
  }
  // capture / attack / moveTroops / battleStart / moraleChange / produce
  if ('targetGb' in e && typeof e.targetGb === 'string') {
    const o = getOwner(e.targetGb as string)
    if (o && o !== Owner.NEUTRAL) factions.push(o)
  }
  if ('fromGb' in e && typeof e.fromGb === 'string') {
    const o = getOwner(e.fromGb as string)
    if (o && o !== Owner.NEUTRAL) factions.push(o)
  }
  return factions
}

export interface FactionClassification {
  /** 与玩家直接相关（近期互动）—— 应唤起专属 AI 实例 */
  related: Owner[]
  /** 与玩家无关 —— 由世界 AI 一次性批量代打 */
  unrelated: Owner[]
}

/**
 * 按近期互动分类存活非玩家势力。
 *
 * 从 eventLog 自上次 dateAdvance 截片（无 dateAdvance 则取全部）。
 * 提取每条事件中涉及的 actor / target / fromGb 城主。
 * 若 ≠ 玩家 / NEUTRAL → 纳入 related。
 *
 * related = 近期互动涉及到的势力（仅保留存活、≠ 玩家的势力）。
 * unrelated = 存活 ∩ (¬related) \ {玩家}。
 */
export function classifyFactions(opts: {
  /** 玩家势力 identity */
  playerFaction: Owner | null
  /** 当前存活势力列表 */
  activeFactions: Owner[]
  /** 归属表：gb → owner */
  ownership: Record<string, Owner>
  /** 事件日志（用于提取近期互动） */
  eventLog: GameEvent[]
  /** 外交关系表（可选）：处于 war/alliance 的势力无论近期互动都算 related */
  relations?: Record<string, Relation>
  /**
   * 仅玩家中心升格（默认 false 保持原行为）。
   * true 时：只有「事件涉及玩家」的互动才会把势力升格 related；
   * 纯 AI-AI 事件（次要势力互相开战/占领，如规则 AI 驱动的局部战争）不升格，
   * 留在 unrelated 由规则 AI 管理——否则规则战争会把无关势力逐个拉进专属 LLM 池，
   * 与「次要势力零 LLM 成本」的目标相悖。
   */
  playerCentricEvents?: boolean
}): FactionClassification {
  const { playerFaction, activeFactions, ownership, eventLog, relations = {}, playerCentricEvents = false } = opts

  // 如未选势力，全部视为 unrelated
  if (!playerFaction) {
    return { related: [], unrelated: [...activeFactions] }
  }

  const getOwner = (gb: string): Owner | undefined => ownership[gb]
  const related = new Set<Owner>()

  // 近期互动（自上次 dateAdvance 截片；若从未推进日期，取全部 eventLog）
  let lastAdvIdx = -1
  for (let i = eventLog.length - 1; i >= 0; i--) {
    if (eventLog[i].type === 'dateAdvance') { lastAdvIdx = i; break }
  }
  const recent = lastAdvIdx >= 0 ? eventLog.slice(lastAdvIdx + 1) : eventLog

  for (const e of recent) {
    const involved = extractFactionsFromEvent(e, getOwner)
    // 玩家中心模式：纯 AI-AI 事件不升格（见 playerCentricEvents 注释）
    if (playerCentricEvents && !involved.includes(playerFaction)) continue
    for (const f of involved) {
      if (f !== playerFaction && f !== Owner.NEUTRAL && activeFactions.includes(f)) {
        related.add(f)
      }
    }
  }

  // 外交关系感知：与玩家处于战争/同盟的势力，无论近期有无互动都算 related
  // （宣战/结盟是强关联，即使本回合没交战也要唤起专属 AI 而非世界 AI 代打）
  for (const f of activeFactions) {
    if (f === playerFaction || f === Owner.NEUTRAL) continue
    const status = readRelation(relations, playerFaction, f).status
    if (status === 'war' || status === 'alliance') related.add(f)
  }

  const relatedList = [...related]
  const unrelatedList = activeFactions.filter((f) => f !== playerFaction && !relatedList.includes(f))

  return { related: relatedList, unrelated: unrelatedList }
}
