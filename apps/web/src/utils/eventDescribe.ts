/**
 * 事件日志 → 中文展示文案（纯函数，EventLogPanel 与 TurnSummaryModal 共享）。
 *
 * 约定：
 * - describeEvent 接受 `cities` 查询方法而非 store 引用，保持无副作用、可测试。
 * - round1 仅供 treasuryChange/granaryChange/economicTick 三种含浮点 delta 的事件使用，
 *   其余事件类型均为整数类型（兵力/士气/工事等），不需要。
 */

import type { GameEvent, CityStatField, BattleEndReason } from '@/stores/game'
import { Owner, OWNER_LABELS } from '@/data/owners'
import { round1 } from '@/utils/format'
import { receiptText } from './commandFeedback'
import { aiStatusText, isAiDegraded } from './aiStatus'
import { getFactionGoalTitleByGoalId } from '@/data/factionGoals'
import {
  GOAL_REWARD_TREASURY,
  GOAL_REWARD_CAPITAL_MORALE,
  GOAL_PENALTY_TREASURY,
} from '@/data/gameConfig'

// ─── 势力 / 城市查询 ───

/** 势力名（中文），OWNER_LABELS 仅含游戏中的势力，故做安全 fallback */
export function factionName(o: Owner): string {
  return (OWNER_LABELS as Record<string, string>)[o] ?? o
}

/** 城市名（中文），从外部传入的城市映射表中查询 */
export function cityName(gb: string, cities: Record<string, { name: string }>): string {
  return cities[gb]?.name ?? gb
}

// ─── 徽章 ───

/** 事件类型 → 两字徽章标签 */
export function eventBadge(e: GameEvent): string {
  const map: Record<GameEvent['type'], string> = {
    actionSpent: '行动消耗',
    actionRefunded: '行动退还',
    capture: '占领',
    attack: '进攻',
    deploy: '出兵',
    moraleChange: '士气',
    cityStatChange: '建设',
    produce: '征兵',
    moveTroops: '调兵',
    dateAdvance: '日期',
    setFactionAlive: '存亡',
    battleStart: '开战',
    battleEnd: '停战',
    selectFaction: '择势',
    narrative: '叙事',
    aiStatus: 'AI状态',
    scenarioStarted: '战役',
    commandReceipt: '回执',
    treasuryChange: '银库',
    granaryChange: '粮仓',
    economicTick: '经济',
    relationChange: '外交',
    pauseForPlayer: '定夺',
    goalResolved: '目标',
  }
  // battleEnd 徽章按 reason 细分，避免统一"停战"对撤退/崩溃/溃散表述不准
  if (e.type === 'battleEnd') {
    const reasonBadge: Record<string, string> = {
      capture: '占领',
      attackerRouted: '溃散',
      retreat: '撤退',
      defenderCollapse: '崩溃',
      attackerCollapse: '崩溃',
      peace: '议和',
    }
    return (e.reason && reasonBadge[e.reason]) || '停战'
  }
  return map[e.type]
}

// ─── 事件 → 一行中文文本 ───

const FIELD_LABELS: Record<CityStatField, string> = {
  industry: '工业',
  food: '粮食',
  fort: '工事',
  cityLevel: '城市等级',
}

/**
 * 将单条 GameEvent 转为一行可读中文。
 *
 * @param e       事件对象
 * @param cities  城市映射（gb → { name }），从 store.cities 构建或直接传递
 * @returns       一行文本，不含徽章前缀
 */
export function describeEvent(e: GameEvent, cities: Record<string, { name: string }>): string {
  const cn = (gb: string) => cityName(gb, cities)
  const fn = factionName

  switch (e.type) {
    case 'aiStatus':
      return aiStatusText(e)
    case 'scenarioStarted':
      return '川军开始西南支点示范战役：夺取昭通、完成整合并连续守住三个完整回合'
    case 'commandReceipt': {
      const ORDER_VERB: Record<string, string> = {
        recruit: '募兵',
        battle: '进攻',
        moveTroops: '调兵',
        deploy: '出兵',
        develop: '兴业',
        fortify: '筑防',
        rally: '整军',
        stopBattle: '停战',
      }
      const humanLabel = e.label
        .replace(/^(recruit|battle|moveTroops|deploy|develop|fortify|rally|stopBattle)\b/, (m) => ORDER_VERB[m] ?? m)
        .replace(/\b\d{9}\b/g, (gb) => cn(gb))
      return `${fn(e.faction)} ${receiptText({ ...e, label: humanLabel })}`
    }
    case 'actionSpent':
      return `${fn(e.faction)} 消耗回合行动点 ${e.amount} 点`
    case 'actionRefunded':
      return `${fn(e.faction)} 退还回合行动点 ${e.amount} 点`
    case 'capture':
      return `${cn(e.targetGb)} → ${fn(e.actor)}${e.resultTroops != null ? ` (驻军 ${e.resultTroops}k)` : ''}${e.occupationTurns != null && Number.isInteger(e.occupationTurns) && e.occupationTurns > 0 && e.occupationTurns <= 10 ? ` · 整合期${e.occupationTurns}回合` : ''}`
    case 'attack': {
      const base = `${cn(e.fromGb)} ⇢ ${cn(e.targetGb)} 攻损 ${e.attackerLoss}k / 守损 ${e.defenderLoss}k`
      return e.narrative ? `${base} ${e.narrative}` : base
    }
    case 'deploy':
      return `${cn(e.fromGb)} 出兵 ${e.amount}k`
    case 'moraleChange':
      return `${cn(e.targetGb)} 士气 ${e.delta > 0 ? '+' : ''}${e.delta}`
    case 'cityStatChange':
      return `${cn(e.targetGb)} ${FIELD_LABELS[e.field]} ${e.delta > 0 ? '+' : ''}${e.delta}`
    case 'produce':
      return `${cn(e.targetGb)} 征兵 +${e.amount}k`
    case 'moveTroops':
      return `${cn(e.fromGb)} ⇢ ${cn(e.toGb)} 调兵 ${e.amount}k`
    case 'dateAdvance':
      return `📅 日期推进至 ${e.date}`
    case 'setFactionAlive':
      return e.alive ? `${fn(e.faction)} 参战` : `${fn(e.faction)} 覆灭`
    case 'battleStart':
      return `${e.fromName} ⚔ ${e.toName}`
    case 'battleEnd': {
      const reasonLabels: Record<BattleEndReason, string> = {
        capture: '守方被占领',
        attackerRouted: '攻方溃散',
        retreat: '攻方撤退',
        defenderCollapse: '守方崩溃',
        attackerCollapse: '攻方崩溃',
        peace: '议和停战',
      }
      const label = e.reason ? reasonLabels[e.reason] : '战斗结束'
      const who = e.fromName && e.toName ? `${e.fromName} ⚔ ${e.toName} — ` : ''
      const loss =
        e.reason === 'retreat' && e.retreatLoss != null ? `（追击 ${e.retreatLoss}k）` : ''
      return `${who}${label}${loss}`
    }
    case 'selectFaction':
      return `${e.playerName || '主公'} 择 ${fn(e.faction)}`
    case 'narrative':
      if (e.kind === 'settlement') {
        // 世界 AI 结算叙事通常较长，摘要时截断，日志面板保留全文
        return e.playerInput ? `${e.playerInput} ← ${e.aiMessage}` : e.aiMessage
      }
      return `${e.playerInput} ← ${e.aiMessage}`
    case 'treasuryChange':
      return `${fn(e.faction)} 银库 ${e.delta > 0 ? '+' : ''}${round1(e.delta)} 万银${e.reason ? `（${e.reason}）` : ''}`
    case 'granaryChange':
      return `${fn(e.faction)} 粮仓 ${e.delta > 0 ? '+' : ''}${round1(e.delta)} 万石${e.reason ? `（${e.reason}）` : ''}`
    case 'economicTick': {
      const parts = e.entries.map((it) => `${fn(it.faction)} 银${it.silverDelta >= 0 ? '+' : ''}${round1(it.silverDelta)}/粮${it.foodDelta >= 0 ? '+' : ''}${round1(it.foodDelta)}${it.arrear ? '（欠饷）' : ''}${it.famine ? e.attritionVersion === 2 ? '（缺粮：驻军及外出部队减员）' : '（缺粮）' : ''}`)
      return `经济结算：${parts.join('，')}`
    }
    case 'pauseForPlayer':
      return '控制权交还玩家，等待定夺'
    case 'goalResolved': {
      const title = getFactionGoalTitleByGoalId(e.goalId) ?? e.goalId
      const detail =
        e.rewardText ??
        (e.outcome === 'completed'
          ? `获银 ${GOAL_REWARD_TREASURY} 万、首都士气 +${GOAL_REWARD_CAPITAL_MORALE}`
          : `银库 -${GOAL_PENALTY_TREASURY}、士气受损`)
      return e.outcome === 'completed'
        ? `${fn(e.faction)} 达成中期目标「${title}」，${detail}`
        : `${fn(e.faction)} 错失中期目标「${title}」，${detail}`
    }
    case 'relationChange': {
      const verb = e.status === 'war' ? '宣战' : e.status === 'alliance' ? '结盟' : '停战'
      return `${fn(e.a)} ⇄ ${fn(e.b)} ${verb}${e.note ? `（${e.note}）` : ''}`
    }
  }
  return ''
}

// ─── 摘要辅助 ───

/** 事件是否属于"回合例行事务"（不构成值得展示的摘要内容） */
export function isRoutineEvent(e: GameEvent): boolean {
  return e.type === 'narrative' || e.type === 'dateAdvance' || e.type === 'commandReceipt'
    || (e.type === 'aiStatus' && !isAiDegraded(e))
}

/** 事件是否属于"重要"事件（应在摘要中高亮） */
export function isImportantEvent(e: GameEvent): boolean {
  return (
    (e.type === 'aiStatus' && isAiDegraded(e)) ||
    e.type === 'setFactionAlive' ||
    e.type === 'capture' ||
    (e.type === 'relationChange' && e.status === 'war') ||
    e.type === 'battleStart' ||
    (e.type === 'battleEnd' && e.reason === 'capture') ||
    e.type === 'goalResolved'
  )
}

/** 摘要用的事件分类键（用于分组展示） */
export type SummaryGroup = '军事' | '外交' | '经济' | '内政' | '大势'

export function eventSummaryGroup(e: GameEvent): SummaryGroup {
  switch (e.type) {
    case 'capture':
    case 'attack':
    case 'deploy':
    case 'battleStart':
    case 'battleEnd':
      return '军事'
    case 'relationChange':
      return '外交'
    case 'treasuryChange':
    case 'granaryChange':
    case 'economicTick':
      return '经济'
    case 'produce':
    case 'moveTroops':
    case 'moraleChange':
    case 'cityStatChange':
      return '内政'
    default:
      return '大势'
  }
}

/** 分组顺序 */
export const SUMMARY_GROUP_ORDER: SummaryGroup[] = ['军事', '外交', '经济', '内政', '大势']
