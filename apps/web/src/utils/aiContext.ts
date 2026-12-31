/**
 * AI 上下文构建 —— 统一三个 build 函数（faction / minor / settle）。
 *
 * 取代 useAgentKernel 内 3 个 build 函数（buildFactionContext / buildMinorContext /
 * buildRoundEventSummary）的重复代码，#5.3 改动。
 *
 * 关键增强（相对原版）：
 * 1. buildFactionContext：注入【byActor 历史】（原版只有本势力城市）
 * 2. buildMinorContext：注入【sinceDateAdvance 历史】（原版只给清单）
 * 3. buildSettleContext：直接复用 buildEventHistory（不再手写简化版时间线）
 */
import { useGameStore } from '@/stores/game'
import { Owner, OWNER_LABELS } from '@/data/owners'
import { buildEventHistory } from './aiHistory'
import { buildBattleContext } from './aiPromptBuilder'
import { readRelation, isInTruce } from './diplomacy'
import { buildCampaignContext } from './campaignPreview'
import { occupationRemaining, OCCUPATION_YIELD_LABEL } from './supply'
import { buildStrategyContext } from './strategyContext'
import { buildInitiativeContext } from './factionInitiative'
import { evaluateFactionGoals } from './factionGoals'
import { adjacentOf } from '@/data/cityAdjacency'

import {
  FACTION_AI_HISTORY_MAX,
  FACTION_AI_TELEGRAM_WINDOW,
  MINOR_AI_HISTORY_MAX,
  SETTLE_CONTEXT_MAX_EVENTS,
  SETTLE_WORLD_TELEGRAM_WINDOW,
} from '@/data/gameConfig'

/** terrain 英文 → 中文 */
export const TERRAIN_LABEL: Record<string, string> = {
  MOUNTAIN: '山地',
  HILL: '丘陵',
  PLAIN: '平原',
  FOREST: '林地',
}

/**
 * 紧凑城市行格式，给 AI：
 *   城名 驻军Xk 士气X 地形 L城级 工事X
 */
function formatCityCompact(
  gb: string,
  troops: number,
  morale: number,
  terrain?: string,
  cityLevel?: number,
  fort?: number,
  fieldForce?: number,
): string {
  const store = useGameStore()
  const name = store.cities[gb]?.name ?? gb
  const parts: string[] = [name]
  if (fieldForce != null && fieldForce > 0) {
    parts.push(`驻${troops}k/外${fieldForce}k`)
  } else {
    parts.push(`驻军${troops}k`)
  }
  parts.push(`士气${morale}`)
  if (terrain) parts.push(TERRAIN_LABEL[terrain] ?? terrain)
  if (cityLevel != null) parts.push(`L${cityLevel}`)
  if (fort != null) parts.push(`工事${fort}`)
  const city = store.cities[gb]
  const remaining = city ? occupationRemaining(city, store.turnCount) : 0
  if (remaining > 0) parts.push(`待整合${remaining}回合/${OCCUPATION_YIELD_LABEL}`)
  return parts.join(' ')
}

/**
 * 压缩为一行「中期目标」上下文（供势力 AI 看见自己的期限与未达成步骤）。
 * 无目标定义（NEUTRAL / 空城市表）返回 null。
 */
export function formatFactionGoalLine(faction: Owner): string | null {
  const store = useGameStore()
  const evaluation = evaluateFactionGoals(
    faction,
    store.cities,
    store.turnCount,
    store.getTreasury(faction),
    store.goalResolutions,
  )
  if (!evaluation) return null
  const { def, completedCount, totalSteps, remainingTurns, expired, resolved, resolution } = evaluation
  const unmet = evaluation.steps.filter((step) => !step.done).map((step) => step.label)
  const state = resolved
    ? `（已结算：${resolution?.outcome === 'completed' ? '达成' : '错失'}）`
    : expired
      ? `（已过期 ${Math.max(0, -remainingTurns)} 回合）`
      : ''
  return `中期目标：${def.title} 进度 ${completedCount}/${totalSteps}，剩余 ${remainingTurns} 回合${state}，未达成步骤：${unmet.length ? unmet.join('、') : '无'}`
}

/**
 * 势力决策上下文（给 faction AI 的 user message）
 *
 * 内容：
 * 1. 当前日期 + 势力中文名 + 总兵力
 * 2. 本势力城市详情（驻军 / 士气）
 * 3. 【新增】byActor 历史（你最近 30 条动作）
 * 4. 引导"无动作合法"
 */
export function buildFactionContext(faction: Owner): string {
  const store = useGameStore()
  const snap = store.getSnapshot()
  const myCities = Object.entries(snap.cities).filter(([, c]) => c.owner === faction)

  const lines: string[] = []
  lines.push(`当前日期：${snap.currentDate}`)
  lines.push('')
  lines.push(`你的势力：${OWNER_LABELS[faction] ?? faction}`)
  lines.push(`你控制 ${myCities.length} 座城市，总兵力 ${snap.factionTroops[faction] ?? 0}k`)
  lines.push(
    `银库 ${snap.factionTreasury[faction] ?? 0} 万银，粮仓 ${snap.factionGranary[faction] ?? 0} 万石（征兵/建设/筑防/整军均需耗银，征兵另耗粮）`,
  )
  const goalLine = formatFactionGoalLine(faction)
  if (goalLine) lines.push(goalLine)
  // 外交关系：只列非常态（war/alliance/停战冷却中），默认和平不占篇幅
  const relTable = snap.relations ?? {}
  const relLines: string[] = []
  for (const other of snap.activeFactions) {
    if (other === faction || other === Owner.NEUTRAL) continue
    const rel = readRelation(relTable, faction, other)
    if (rel.status === 'war') {
      relLines.push(
        `  与${OWNER_LABELS[other] ?? other}：交战中${rel.note ? `（${rel.note}）` : ''}`,
      )
    } else if (rel.status === 'alliance') {
      relLines.push(`  与${OWNER_LABELS[other] ?? other}：同盟${rel.note ? `（${rel.note}）` : ''}`)
    } else if (isInTruce(relTable, faction, other, snap.currentDate)) {
      relLines.push(
        `  与${OWNER_LABELS[other] ?? other}：停战中（冷却至 ${rel.truceUntil}，期内不可再战）`,
      )
    }
  }
  if (relLines.length) {
    lines.push('')
    lines.push('外交关系：')
    for (const l of relLines) lines.push(l)
  }
  lines.push('')
  lines.push('城市详情：')
  for (const [gb] of myCities) {
    const full = store.cities[gb]
    if (!full) continue
    lines.push(
      `  ${formatCityCompact(gb, full.troops, full.morale, full.terrain, full.cityLevel, full.fort, full.fieldForce)}`,
    )
  }

  // byActor 历史
  lines.push('')
  lines.push(buildCampaignContext(faction))
  lines.push(buildStrategyContext(faction))
  lines.push(buildInitiativeContext(faction))
  const history = buildEventHistory({
    mode: 'byActor',
    actor: faction,
    maxEvents: FACTION_AI_HISTORY_MAX,
  })
  if (history) {
    lines.push('')
    lines.push('近期世界动态：')
    lines.push(history)
  }

  // 电报往来（该势力 vs 玩家，最近 6 条）
  // 过滤逻辑：该势力发的（from === faction）或发给该势力的（to === faction）
  const telegrams = store.telegrams.filter(
    (t) => t.channel === 'direct' && (t.from === faction || t.to === faction),
  )
  if (telegrams.length) {
    const recent = telegrams.slice(-FACTION_AI_TELEGRAM_WINDOW)
    lines.push('')
    lines.push('你与玩家的近期电报往来（记住这些对话，它们影响你的态度）：')
    for (const t of recent) {
      const speaker = t.from === 'PLAYER' ? '玩家' : '你'
      lines.push(`  ${speaker}："${t.content}"`)
    }
  }

  // 战斗上下文（本势力参与的 active 战斗，决定增援/撤退策略）
  const battles = buildBattleContext(faction)
  if (battles) {
    lines.push('')
    lines.push(battles)
  }

  lines.push('')
  lines.push('请决定本回合行动，围绕本回合主动目标安排；若等待，在msg中说明兵力、预算、路线或外交方面的具体原因。空 orders 仍合法，目标建议不能绕过执行规则。')
  return lines.join('\n')
}

/**
 * Minor 政权批量上下文（给世界 AI 批量代打）
 *
 * 内容：
 * 1. 当前日期
 * 2. 每个次要势力清单（城数 + 兵力）
 * 3. 【新增】sinceDateAdvance 历史（本轮其他势力发生的事——避免世界AI 完全不知道剧情）
 * 4. 引导保守
 */
export function buildMinorContext(factions: Owner[]): string {
  const store = useGameStore()
  const snap = store.getSnapshot()

  const lines: string[] = []
  lines.push(`当前日期：${snap.currentDate}`)
  lines.push('')
  lines.push(`以下 ${factions.length} 个次要势力需要你替它们决定本回合行动：`)
  lines.push('')
  for (const f of factions) {
    const troops = snap.factionTroops[f] ?? 0
    const factionCities = Object.entries(snap.cities).filter(([, c]) => c.owner === f)
    const cityCount = factionCities.length
    const label = OWNER_LABELS[f] ?? f
    lines.push(
      `- ${label}：${cityCount} 座城，${troops}k 兵力，银库 ${snap.factionTreasury[f] ?? 0} 万银，粮仓 ${snap.factionGranary[f] ?? 0} 万石`,
    )
    const goalLine = formatFactionGoalLine(f)
    if (goalLine) lines.push(`    ${goalLine}`)
    for (const [gb] of factionCities) {
      const full = store.cities[gb]
      if (!full) continue
      lines.push(
        `    ${formatCityCompact(gb, full.troops, full.morale, full.terrain, full.cityLevel, full.fort)} 归属${label}`,
      )
    }
    // 注入高信号一阶接壤边界（仅边界城，上限 10 条，避免次要势力盲目跨图下令白烧 token）
    const borderContacts: string[] = []
    for (const [gb] of factionCities) {
      const from = store.cities[gb]
      if (!from) continue
      for (const adjGb of adjacentOf(gb)) {
        const target = store.cities[adjGb]
        if (!target || target.owner === f) continue
        const targetOwnerLabel = OWNER_LABELS[target.owner] ?? target.owner
        borderContacts.push(
          `${from.name}→${target.name}(${targetOwnerLabel}, 驻${target.troops}k, 士气${target.morale})`,
        )
        if (borderContacts.length >= 10) break
      }
      if (borderContacts.length >= 10) break
    }
    if (borderContacts.length > 0) {
      lines.push(`    边界可达（邻接他方）：${borderContacts.join('；')}`)
    }
    lines.push(buildCampaignContext(f))
    lines.push(buildStrategyContext(f))
    lines.push('')
  }

  // sinceDateAdvance 历史
  const history = buildEventHistory({ mode: 'recent', maxEvents: MINOR_AI_HISTORY_MAX })
  if (history) {
    lines.push('')
    lines.push('近期世界动态（本轮已发生的事）：')
    lines.push(history)
  }

  lines.push('')
  lines.push('每个势力的行动用 actor 字段标明。保守为上，无大事可按兵不动。')
  return lines.join('\n')
}

/**
 * 世界全景（给玩家 AI 操作台）。
 * 列出所有存活势力及其全部城市（紧凑格式），让玩家 AI 知道全局局势。
 */
export function buildWorldOverview(): string {
  const store = useGameStore()
  const snap = store.getSnapshot()

  const lines: string[] = []
  lines.push(`当前日期：${snap.currentDate}`)
  lines.push('')

  for (const f of snap.activeFactions.sort()) {
    const factionCities = Object.entries(snap.cities).filter(([, c]) => c.owner === f)
    if (!factionCities.length) continue
    const troops = snap.factionTroops[f] ?? 0
    const label = OWNER_LABELS[f] ?? f
    lines.push(
      `${label}：${factionCities.length} 座城，${troops}k 兵力，银库 ${snap.factionTreasury[f] ?? 0} 万银，粮仓 ${snap.factionGranary[f] ?? 0} 万石`,
    )
    for (const [gb] of factionCities) {
      const full = store.cities[gb]
      if (!full) continue
      lines.push(
        `    ${formatCityCompact(gb, full.troops, full.morale, full.terrain, full.cityLevel, full.fort)} 归属${label}`,
      )
    }
    lines.push('')
  }

  return lines.join('\n')
}

/**
 * P4 结算上下文（给世界 AI 做总结）
 *
 * 内容：
 * 1. 当前日期
 * 2. 本轮事件（sinceDateAdvance 全量）
 * 3. 引导"输出 narrative + newDate"
 */
export function buildSettleContext(currentDate: string): string {
  const store = useGameStore()
  const lines: string[] = []
  lines.push(`当前日期：${currentDate}`)
  lines.push('')
  lines.push('本回合各势力的行动已经执行完毕。请基于以下事件生成总结：')
  const history = buildEventHistory({ mode: 'recent', maxEvents: SETTLE_CONTEXT_MAX_EVENTS })
  lines.push(history || '（本回合无事件）')

  // 世界公屏电报（近期舆论，让叙事者知道各势力说了什么）
  const worldTelegrams = store.telegrams
    .filter((t) => t.channel === 'world')
    .slice(-SETTLE_WORLD_TELEGRAM_WINDOW)
  if (worldTelegrams.length) {
    lines.push('')
    lines.push('近期各势力公屏发言（参考语气和立场）：')
    for (const t of worldTelegrams) {
      const name = t.from === 'PLAYER' ? '玩家' : (OWNER_LABELS[t.from as Owner] ?? t.from)
      lines.push(`  ${name}："${t.content}"`)
    }
  }

  return lines.join('\n')
}
