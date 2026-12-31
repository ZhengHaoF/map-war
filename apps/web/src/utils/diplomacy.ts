/**
 * 外交关系基建 —— 三态（war/peace/alliance）+ 对称存储 + 停战冷却期。
 *
 * 纯函数、零依赖（仅引 Owner 类型），供 store / AI 契约 / 分类器 / 面板共用。
 * 设计定稿：docs/外交系统落地方案.md（2026-07-29 grill-me 锁定）。
 *
 * 关键约定：
 * - 关系对称：A-B === B-A，用 relationKey 字母序归一化，发起方只记 actor 做叙事。
 * - 停战不独立成态：= peace + truceUntil 字段，冷却期内禁止再次宣战。
 * - 未出现的键默认 peace（不初始化 45 对）。
 */

import type { Owner } from '@/data/owners'
import { TRUCE_DAYS } from '@/data/gameConfig'

/** 外交关系三态 */
export type RelationStatus = 'war' | 'peace' | 'alliance'

export interface Relation {
  status: RelationStatus
  /** 停战冷却期截止日（ISO）；仅从 war→peace 时设置；此日期前禁止再次宣战 */
  truceUntil?: string
  /** 叙事备注（如"九一八事变，日军悍然宣战"），仅展示用 */
  note?: string
}

/** 对称键：两 Owner 按字母序拼接，保证 A-B === B-A */
export function relationKey(a: Owner, b: Owner): string {
  return [a, b].sort().join('-')
}

/** 读取关系（未出现的键默认 peace） */
export function readRelation(
  relations: Record<string, Relation>,
  a: Owner,
  b: Owner,
): Relation {
  return relations[relationKey(a, b)] ?? { status: 'peace' }
}

/** 判断是否处于战争 */
export function isAtWar(relations: Record<string, Relation>, a: Owner, b: Owner): boolean {
  return readRelation(relations, a, b).status === 'war'
}

/** 判断是否同盟 */
export function isAllied(relations: Record<string, Relation>, a: Owner, b: Owner): boolean {
  return readRelation(relations, a, b).status === 'alliance'
}

/**
 * 判断是否处于停战冷却期（当前日期 < truceUntil）。
 * date 缺省时视为"始终在冷却中"（保守拒绝，避免漏校验）。
 */
export function isInTruce(
  relations: Record<string, Relation>,
  a: Owner,
  b: Owner,
  currentDate?: string,
): boolean {
  const rel = readRelation(relations, a, b)
  if (!rel.truceUntil) return false
  if (!currentDate) return true
  return currentDate < rel.truceUntil
}

/**
 * 停战冷却截止日 = 签署日 + TRUCE_DAYS（ISO yyyy-mm-dd）。
 * 非法日期（非 ISO 格式 / 不存在的日子）返回空串，不抛错。
 */
export function truceUntilFrom(currentDate: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(currentDate)) return ''
  const start = Date.parse(`${currentDate}T00:00:00Z`)
  if (!Number.isFinite(start)) return ''
  // 回写校验：「1931-02-30」这类日期 Date.parse 会顺延，必须丢弃而非悄悄改成 3 月 2 日
  if (new Date(start).toISOString().slice(0, 10) !== currentDate) return ''
  return new Date(start + TRUCE_DAYS * 86_400_000).toISOString().slice(0, 10)
}

/** 战场议和（城下之盟）产出的世界事件；与 stores/game 的 GameEvent 结构兼容，纯函数层不反向依赖 store */
export type FieldPeaceEvent =
  | { type: 'treasuryChange'; faction: Owner; delta: number; reason: string }
  | {
      type: 'relationChange'
      a: Owner
      b: Owner
      status: RelationStatus
      truceUntil?: string
      note?: string
    }

export interface FieldPeacePlan {
  /** 按序落地的事件（赔款双向转移 + 城下之盟关系），应由调用方在单个事务里提交 */
  events: FieldPeaceEvent[]
  /** 停战截止日（ISO；日期非法时为空串） */
  truceUntil: string
}

/**
 * 战场「议和」核心逻辑：赔款双向转移 + war→peace（带停战期）。
 * 纯函数，只描述事件；调用方负责事务提交——任一事件被拒则整批作废，关系维持 war。
 */
export function planFieldPeace(
  player: Owner,
  foe: Owner,
  indemnity: number,
  currentDate: string,
): FieldPeacePlan {
  const events: FieldPeaceEvent[] = []
  const amount = Number.isFinite(indemnity) ? indemnity : 0
  if (amount !== 0) {
    events.push({ type: 'treasuryChange', faction: player, delta: -amount, reason: '议和赔款' })
    events.push({ type: 'treasuryChange', faction: foe, delta: amount, reason: '议和受款' })
  }
  const truceUntil = truceUntilFrom(currentDate)
  events.push({
    type: 'relationChange',
    a: player,
    b: foe,
    status: 'peace',
    ...(truceUntil ? { truceUntil } : {}),
    note: '城下之盟',
  })
  return { events, truceUntil }
}

// ─── 三段式协商（Phase2）───

/**
 * 外交意图分类（第一段世界AI路由识别）。
 * v1 仅军事外交：结盟/停战/宣战/解除结盟/借道；custom 兜底。
 * v2（2026-08-08）新增 aid（向列强国家求援）——不改关系矩阵。
 */
export type DiplomacyIntent =
  | 'alliance' // 结盟
  | 'peace' // 停战/和谈
  | 'war' // 宣战
  | 'breakAlliance' // 解除结盟
  | 'passage' // 请求借道/通行
  | 'aid' // 向列强国家求援（军援/财援/粮援/建设）
  | 'custom' // 其他自定义请求

/**
 * 目标阵营回应立场（第二段）。
 * stall 已砍（改"婉言谢绝"= reject 的文言皮肤），故仅三态。
 */
export type DiplomacyStance = 'accept' | 'reject' | 'counter'

/** 意图 → 中文描述（注入 prompt / 展示用） */
export const INTENT_LABELS: Record<DiplomacyIntent, string> = {
  alliance: '结盟',
  peace: '停战议和',
  war: '宣战',
  breakAlliance: '解除结盟',
  passage: '借道通行',
  aid: '求援',
  custom: '交涉',
}

/**
 * 意图 → 收口 accept 时对应的关系态。
 * peace/war/alliance 直接映射；breakAlliance → peace；passage/aid/custom 不改关系（null）。
 */
export function intentToRelationStatus(intent: DiplomacyIntent): RelationStatus | null {
  if (intent === 'alliance') return 'alliance'
  if (intent === 'peace') return 'peace'
  if (intent === 'war') return 'war'
  if (intent === 'breakAlliance') return 'peace'
  return null // passage / aid / custom 不改关系矩阵
}

/** 外交谈判中的可执行条件 */
export interface Condition {
  type: 'cedeCity' | 'transferSilver' | 'transferFood' | 'verbal'
  city?: string    // cedeCity：城市中文名
  amount?: number  // transferSilver / transferFood：数额（万银 / 万石）
  text?: string    // verbal：口头声明文本（不执行）
}

/**
 * 国家援助清单（国家 → 玩家方向，收口 accept 后系统自动执行）。
 * 仅列强国家遣使（intent='aid'）时出现；amount 单位纪律与 Condition 一致：
 * military=千人（k）、silver=万银、food=万石。
 */
export interface AidOffer {
  type: 'military' | 'silver' | 'food'
  amount: number    // 军援=千人；财援=万银；粮援=万石
  targetCity?: string // military 时必填：增兵城市中文名（须属玩家势力）
  note?: string     // 风味叙事（如"苏方援建川陕公路"），仅展示用
}

/** 判断外交记录是否以国家为目标（targetCountry 存在即为国家，否则为势力） */
export function isCountryTarget(r: { targetFaction?: Owner; targetCountry?: string }): boolean {
  return Boolean(r.targetCountry)
}

/** 协商单轮记录（玩家发言 + 对方回应） */
export interface DiplomacyRound {
  round: number // 从 1 开始
  playerMessage: string // 玩家本轮发言（第一轮为原始意图）
  stance: DiplomacyStance
  reply: string // 对方领袖回复文本
  counterOffer?: string // stance='counter' 时的反提议
  conditions?: Condition[] // 接受/反提议附带的条件（可执行 + 口头声明）
  aidOffer?: AidOffer[] // 国家回应附带的援助清单（仅 targetCountry 会话）
}

/**
 * 协商会话/历史记录 —— 持久化的第二公民（电报孪生，不进 eventLog、不改世界态）。
 *
 * 生命周期：negotiating（进行中，唯一）→ settled（达成/被拒收口）/ abandoned（玩家放弃）。
 * 进行中 session 存 useDiplomacyBus 模块级 ref；存档时连进行中一并写入，
 * 读档时 status==='negotiating' 的捞回 currentSession 续谈。
 *
 * 目标二选一：targetFaction（中国势力）或 targetCountry（列强国家 iso_a3）。
 */
export interface DiplomacyRecord {
  id: string // 'diplo_' + 时间戳
  playerFaction: Owner
  targetFaction?: Owner // 势力目标（与 targetCountry 二选一）
  targetCountry?: string // 国家目标（iso_a3，与 targetFaction 二选一）
  initiator?: Owner // 外交发起方（缺省为 playerFaction）
  intent: DiplomacyIntent
  rounds: DiplomacyRound[] // 全程对话
  finalStance?: DiplomacyStance // 收口时的最终立场
  settleNarrative?: string // 第三段世界AI收口叙事
  status: 'negotiating' | 'settled' | 'abandoned'
  createdAt: string // 游戏日期（发起时）
}
