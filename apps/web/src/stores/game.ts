import { defineStore } from 'pinia'
import { ref, shallowRef, computed, type Ref } from 'vue'
import { chinaCities } from '@/data/chinaCities'
import { Owner, OWNER_LABELS, buildInitialRelations } from '@/data/owners'
import { resetBattleRuntime } from '@/utils/gameOrders'
import { resolveLocationId } from '@/utils/locationResolver'
import { useToast, type ToastInput } from '@/composables/useToast'
import { relationKey, readRelation, type Relation, type RelationStatus } from '@/utils/diplomacy'
import type { DiplomacyRecord } from '@/utils/diplomacy'
import {
  computeInitialFunds,
  famineTroops,
  ARREAR_MORALE_PENALTY,
  FAMINE_TROOP_LOSS_RATE,
} from '@/utils/economy'
import {
  DEFAULT_MORALE,
  MORALE_MIN,
  MORALE_MAX,
  CITY_CAP_INDUSTRY,
  CITY_CAP_FOOD,
  CITY_CAP_FORT,
  CITY_CAP_LEVEL,
  CAPTURE_MORALE_BONUS,
  BATTLE_ROUT_SURVIVOR_RATE,
  ACTION_POINTS_PER_TURN,
} from '@/data/gameConfig'
import { round1 } from '@/utils/format'
import { clampEventMagnitude } from '@/utils/eventClamp'
import { isSavedEvent, isSaveEnvelope } from '@/utils/saveValidation'
import type { PendingTurnSnapshot } from '@/composables/useAgentKernel'
import { GAME_START_DATE, countOwnedByProvince } from '@/utils/chronicle'
import { evaluateMilestones, MILESTONES, type MilestoneContext } from '@/data/milestones'
import { goalResolutionKey } from '@/data/factionGoals'
import { SOUTHWEST_SCENARIO, bridgeheadConditions, updateScenarioProgress, scenarioStatus as getScenarioStatus, type ScenarioProgress } from '@/utils/scenarioObjective'

// 战斗元数据（PixiJS 句柄不进 store，由 gameOrders 模块本地持有）
export interface BattleInfo {
  id: string
  from: string
  to: string
  fromName: string
  toName: string
  active: boolean
  attacker: Owner
  defender: Owner
  turns: number
  totalAttackerLoss: number
  totalDefenderLoss: number
  lastAttackerLoss: number
  lastDefenderLoss: number
  /** AI 战斗裁决官最近一次战报叙事（每回合结算时更新；开局为空） */
  lastNarrative?: string
  /** Optional for older saves: route recorded at battle start. */
  route?: string[]
  marchDistanceKm?: number
  routeHasSea?: boolean
  supplyRulesVersion?: 1
}

/** 游戏结束状态 */
export interface GameOverState {
  /** 游戏是否已结束 */
  ended: boolean
  /** 胜利势力（null = 玩家灭亡） */
  winner: Owner | null
  /** 结束时的游戏日期 */
  endedAt: string
  /** 结束原因 */
  reason: 'playerDefeated' | 'allEnemiesDefeated'
}

/** 电报（AI 自主生成，非世界态事件，不进 eventLog） */
export interface Telegram {
  id: string
  /** 游戏内日期 */
  gameDate: string
  /** 发报势力（世界公屏可非 Owner，用 'WORLD' 占位） */
  from: string
  /** AI 返回的发报人名称（优先用于显示，不一定是最高领导） */
  leaderName?: string
  /** 收报势力（direct 频道必填，如 'SHX'、'KMT'） */
  to?: string
  /** 正文 */
  content: string
  /** direct = 往来势力私信；world = 天下公屏 */
  channel: 'direct' | 'world'
  /** 回合序号 */
  turn: number
  read: boolean
}

/**
 * 世界态快照 —— 供 AI 读取的「只读、脱离响应式」视图。
 * getSnapshot() 返回的是普通对象拷贝，序列化给 LLM 安全，
 * 且不会在调用方建立任何 Pinia 响应式依赖。
 */
/** 单座城市的完整可变态。seed 仅在 initWorld() 单向灌溉一次，之后只经 applyEvent 改写。 */
export interface CityState {
  gb: string
  name: string
  owner: Owner
  terrain?: string
  cityLevel: number
  industry: number
  food: number
  fort: number
  troops: number // 驻军，单位：千（k）
  fieldForce: number // 外出兵力，单位：千（k）。出兵时从 troops 转入，战斗损耗从此扣（攻方）
  morale: number // 城市士气 0-100
  /** Optional for old saves; derived from the capture event and turn counter. */
  occupationUntilTurn?: number
}

/** 城市态中可通过 cityStatChange 增减的数值字段 */
export type CityStatField = 'industry' | 'food' | 'fort' | 'cityLevel'

/** 各字段的上限（下限统一为 0），cityLevel 不设上限 */
export const CITY_STAT_CAPS: Record<CityStatField, number> = {
  industry: CITY_CAP_INDUSTRY,
  food: CITY_CAP_FOOD,
  fort: CITY_CAP_FORT,
  cityLevel: CITY_CAP_LEVEL,
}

/** develop（建设）指令可调整的字段——仅经济与产出两项；fort 归 fortify，cityLevel 不开放给指令 */
export const DEVELOP_FIELDS: CityStatField[] = ['industry', 'food']

/**
 * 世界态事件（Kernel 的 reducer 输入）。
 * 所有世界态变更（城市态 owner/troops/morale、日期推进、势力存亡）
 * 都必须封装成 GameEvent，经 applyEvent 落地——这是唯一写者（initWorld 播种除外）。
 */
/** 战斗终止原因 */
export type BattleEndReason =
  | 'capture'
  | 'attackerRouted'
  | 'retreat'
  | 'defenderCollapse'
  | 'attackerCollapse'
  | 'peace'

/** 单势力经济结算明细（进 eventLog 供 replay 重建国库/粮仓） */
export interface EconomyTickEntry {
  faction: Owner
  /** 银库变化 = 税饷 - 养兵银 */
  silverDelta: number
  /** 粮仓变化 = 粮产 - 养兵粮 */
  foodDelta: number
  // ── 收支拆分（供 HUD T-1 展示；落库仍用 delta，replay 确定性不受影响）──
  /** 税饷收入（万银） */
  silverTax: number
  /** 养兵银支出（万银） */
  silverUpkeep: number
  /** 粮秣产出（万石） */
  foodProduce: number
  /** 养兵粮支出（万石） */
  foodUpkeep: number
  /** 是否欠饷（银库 < 0） */
  arrear: boolean
  /** 是否缺粮（粮仓 < 0） */
  famine: boolean
}

/** 单势力上一回合经济收支拆分（供 HUD T-1 展示，不进 eventLog） */
export interface FactionEconomyBreakdown {
  silverTax: number
  silverUpkeep: number
  foodProduce: number
  foodUpkeep: number
  silverNet: number
  foodNet: number
}

/**
 * 回合末快照（战纪·势力沉浮的数据源）。
 * 派生态：不落存档，由 dateAdvance 分支逐回合采样，读档重放自动重建。
 */
export interface TurnSnapshot {
  turn: number
  /** 推进后的日期 */
  date: string
  cityCount: number
  /** 玩家总兵力（k） */
  troops: number
  /** 玩家加权士气 0-100 */
  morale: number
  /** 银库（万银） */
  treasury: number
  /** 粮仓（万石） */
  granary: number
}

/** 已解锁里程碑记录：id → 首次达成时的日期与回合 */
export interface MilestoneRecord {
  date: string
  turn: number
}

/** 中期目标结算结果：completed = 期限内达成；expired = 过期未达成 */
export type GoalResolutionOutcome = 'completed' | 'expired'

/** 已结算的中期目标记录（key = `${faction}:${goalId}`；随 goalResolved 事件重放重建） */
export interface GoalResolutionRecord {
  outcome: GoalResolutionOutcome
  turn: number
  date: string
}

export type GameEvent =
  | { type: 'scenarioStarted'; id: typeof SOUTHWEST_SCENARIO; faction: Owner }
  | {
      type: 'capture'
      targetGb: string
      actor: Owner
      resultTroops?: number
      occupationTurns?: number
    }
  | { type: 'moveTroops'; fromGb: string; toGb: string; amount: number }
  | { type: 'deploy'; fromGb: string; amount: number }
  | {
      type: 'attack'
      fromGb: string
      targetGb: string
      attackerLoss: number
      defenderLoss: number
      narrative?: string
    }
  | { type: 'moraleChange'; targetGb: string; delta: number }
  | { type: 'cityStatChange'; targetGb: string; field: CityStatField; delta: number }
  | { type: 'produce'; targetGb: string; amount: number }
  | { type: 'dateAdvance'; date: string }
  | { type: 'setFactionAlive'; faction: Owner; alive: boolean }
  | {
      type: 'battleStart'
      battleId: string
      fromGb: string
      targetGb: string
      fromName: string
      toName: string
      attacker: Owner
      defender: Owner
      route?: string[]
      marchDistanceKm?: number
      routeHasSea?: boolean
      supplyRulesVersion?: 1
    }
  | {
      type: 'battleEnd'
      battleId: string
      reason?: BattleEndReason
      retreatLoss?: number
      fromName?: string
      toName?: string
    }
  | { type: 'selectFaction'; faction: Owner; playerName: string }
  | import('@/utils/aiStatus').AiStatus
  | { type: 'narrative'; playerInput: string; aiMessage: string; kind?: 'player' | 'settlement'; scope?: 'world-turn' }
  | {
      type: 'commandReceipt'; faction: Owner; label: string; ok: boolean; reason?: string
      spentPoints: number; spentSilver: number; spentFood: number
      remainingPoints: number; remainingSilver: number; remainingFood: number
    }
  // ── 经济系统 ──
  | { type: 'treasuryChange'; faction: Owner; delta: number; reason?: string }
  | { type: 'granaryChange'; faction: Owner; delta: number; reason?: string }
  | { type: 'economicTick'; entries: EconomyTickEntry[]; attritionVersion?: 2 }
  // ── 外交系统 ──
  | {
      type: 'relationChange'
      a: Owner
      b: Owner
      status: RelationStatus
      truceUntil?: string
      note?: string
      recordId?: string
    }
  // ── 调度停点：不改世界态，仅标记「此处需玩家决策」，供读档还原暂停位置 ──
  | { type: 'pauseForPlayer' }
  // ── 势力中期目标（W2a）：只记录结算结果，不发钱（奖惩由 kernel 另发 treasuryChange / moraleChange）──
  | {
      type: 'goalResolved'
      faction: Owner
      goalId: string
      outcome: GoalResolutionOutcome
      turn: number
      date: string
      rewardText?: string
    }
  | { type: 'actionSpent'; faction: Owner; amount: number; key?: string }
  | { type: 'actionRefunded'; faction: Owner; amount: number; key?: string }

// ── 存档 / 持久化 ──

const SAVE_PREFIX = 'mapwar_save_'
const AUTO_SLOT = 'auto'
const META_KEY = `${SAVE_PREFIX}meta`

/** localStorage 持久化的存档结构 */
interface SaveData {
  version: number
  label: string
  savedAt: number
  playerName: string
  currentFaction: Owner | null
  eventLog: GameEvent[]
  /** 电报历史（v1 新增，老存档兼容缺省 []） */
  telegrams?: Telegram[]
  /** 回合计数（v1 新增，老存档兼容缺省 0） */
  turnCount?: number
  /** 外交协商记录（Phase2 新增，电报孪生；老存档兼容缺省 []。不进 eventLog、不改世界态） */
  diplomacyRecords?: DiplomacyRecord[]
  /** View-only preference; old saves default to fast AI domestic presentation. */
  fastWorldDomestic?: boolean
  /** Resumable world-turn checkpoint; absent in legacy saves. */
  pendingTurn?: PendingTurnSnapshot | null
}

/** 存档摘要（供选择界面用，不入存档文件） */
export interface SaveMeta {
  slot: string
  label: string
  savedAt: number
  playerName: string
  currentDate: string
  eventCount: number
}

export interface WorldStateSnapshot {
  /** 当前推演日期 */
  currentDate: string
  /** 玩家所选势力（未选为 null） */
  currentFaction: Owner | null
  /** 当前存活的势力列表 */
  activeFactions: Owner[]
  /** 城市归属表：gb 编码 -> 控制政权（派生自 cities） */
  ownership: Record<string, Owner>
  /** 每城动态态，供 AI 据局势决策 */
  cities: Record<
    string,
    {
      owner: Owner
      troops: number
      fieldForce: number
      morale: number
      industry: number
      food: number
      fort: number
    }
  >
  /** 势力派生聚合（不存）：总兵力，单位 k */
  factionTroops: Record<string, number>
  /** 势力派生聚合（不存）：按兵力加权的平均士气 */
  factionMorale: Record<string, number>
  /** 势力银库（万银） */
  factionTreasury: Record<string, number>
  /** 势力粮仓（万石） */
  factionGranary: Record<string, number>
  /** 进行中的战斗元数据列表 */
  battles: BattleInfo[]
  /** 外交关系表（对称键 → 关系），供 AI 决策与战略校验 */
  relations: Record<string, Relation>
  /** 已结算的中期目标记录（key = `${faction}:${goalId}`）；可选，缺字段视为空记录 */
  goalResolutions?: Record<string, GoalResolutionRecord>
}

/** 同步事务结果：成功时带本批事件与延后提示；失败时世界与日志保持调用前原样。 */
export type TransactionResult<T> =
  | { ok: true; value: T; events: GameEvent[]; notices: ToastInput[] }
  | { ok: false; reason: string; error?: unknown }

export const useGameStore = defineStore('game', () => {
  // ── 城市态：唯一真相源 ──
  // seed 仅在 initWorld() 单向灌溉一次；之后任何城市态变更只经 applyEvent（Kernel 唯一写者）。
  const cities = shallowRef<Record<string, CityState>>({})

  // ── 事件日志（存档 / replay 的核心数据）──
  const eventLog = ref<GameEvent[]>([])
  const isReplaying = ref(false) // replay 期间抑制日志重复追加 + 自动存档 + watcher 重绘
  const loadedPendingTurn = ref<PendingTurnSnapshot | null>(null)
  // Runtime injection keeps store independent of the kernel at runtime.
  let pendingTurnProvider: (() => PendingTurnSnapshot | null) | undefined
  function setPendingTurnProvider(provider: () => PendingTurnSnapshot | null): void {
    pendingTurnProvider = provider
  }
  // 读档后请求地图重绘的信号：load() 自行完成重放；地图重绘/动画重建
  // 在 LeafletMap（loadLayer/restoreActiveAnimations）里。store 不反向依赖组件，
  // 改用计数器信号：requestMapReload() ++token → LeafletMap watch(token) 收尾。
  const reloadToken = ref(0)

  /**
   * 是否停在「需玩家决策」的停点上。
   * 判据：eventLog 末尾是 pauseForPlayer。后面还有事件 = 玩家已决策过，不再打断（天然幂等）。
   * 连续停点（pause1 → 决策 → pause2）也只对末尾的 pause2 生效。
   */
  const pausedForPlayer = computed(
    () =>
      eventLog.value.length > 0 &&
      eventLog.value[eventLog.value.length - 1].type === 'pauseForPlayer',
  )

  // 派生投影：owner 视图（保持旧接口，读自 cities）
  const ownership = computed<Record<string, Owner>>(() =>
    Object.fromEntries(Object.entries(cities.value).map(([gb, c]) => [gb, c.owner])),
  )
  const currentDate = ref('1931-01-01')
  const currentFaction = ref<Owner | null>(null)
  const playerName = ref('')
  const activeFactions = ref<Owner[]>([
    Owner.KMT,
    Owner.CCP,
    Owner.JPN,
    Owner.NEA,
    Owner.SHX,
    Owner.GXC,
    Owner.SCC,
    Owner.MA,
    Owner.XJ,
    Owner.TIB,
    Owner.YUN,
    Owner.GUI,
  ])
  const battles = ref<BattleInfo[]>([])

  // ── 外交关系（对称键 → 关系；initWorld 种子 + eventLog 重放重建，存档无需单独字段）──
  const relations = ref<Record<string, Relation>>({})

  // ── 势力级经济状态（银库 / 粮仓，唯一经 applyEvent 改写，initWorld 灌溉除外）──
  const treasury = ref<Record<string, number>>({})
  const granary = ref<Record<string, number>>({})
  /** 上一回合各势力经济结算明细（供 HUD 展示 T-1 收支拆分，不进 eventLog） */
  const lastEconomy = ref<Record<string, FactionEconomyBreakdown>>({})

  // ── 电报（AI 自主生成，不进 eventLog，单独持久化）──
  const telegrams = ref<Telegram[]>([])
  const turnCount = ref(0) // 当前回合序号（dateAdvance 时 +1）
  const scenarioProgress = ref<ScenarioProgress | null>(null)
  const fastWorldDomestic = ref(true)
  const scenarioStatus = computed(() => scenarioProgress.value
    ? getScenarioStatus(scenarioProgress.value, cities.value, turnCount.value) : null)
  const actionSpent = ref<Record<string, number>>({})
  const actionKeys = ref<Record<string, string[]>>({})

  function getActionPoints(faction: Owner): number {
    return Math.max(0, ACTION_POINTS_PER_TURN - (actionSpent.value[faction] ?? 0))
  }

  function checkAction(faction: Owner, amount = 1, key?: string): { ok: boolean; reason?: string } {
    if (!activeFactions.value.includes(faction)) return { ok: false, reason: '势力不存在或已覆灭' }
    if (!Number.isInteger(amount) || amount <= 0)
      return { ok: false, reason: '回合行动点必须为正整数' }
    if (getActionPoints(faction) < amount)
      return { ok: false, reason: '回合行动点不足，请结束回合恢复' }
    if (key && actionKeys.value[faction]?.includes(key))
      return { ok: false, reason: '本回合已执行同类行动，请下回合再试' }
    return { ok: true }
  }

  // ── 外交协商记录（Phase2，电报孪生：不进 eventLog、不改世界态，单独持久化）──
  const diplomacyRecords = ref<DiplomacyRecord[]>([])
  let _tgSeq = 0 // 模块内自增 id，无需持久化（id 已含时间戳）

  // ── 战纪（成长轨迹）：全派生态，不落存档，读档重放自动重建 ──
  /** 每回合末采样（dateAdvance 分支追加） */
  const turnSnapshots = ref<TurnSnapshot[]>([])
  /** 已解锁里程碑（dateAdvance 分支判定） */
  const milestonesUnlocked = ref<Record<string, MilestoneRecord>>({})
  /** 已结算的中期目标（goalResolved 分支写入，重放自动重建） */
  const goalResolutions = ref<Record<string, GoalResolutionRecord>>({})
  /** 玩家累计占城数（capture 分支计数，重放自动重建） */
  const playerCaptures = ref(0)
  /** 玩家胜仗数 / 会战胜场数 / 鏖战胜场数（battleEnd 分支计数，重放自动重建） */
  const playerVictories = ref(0)
  const playerMajorVictories = ref(0)
  const playerBloodyVictories = ref(0)

  // ── 游戏结束状态 ──
  const gameOver = ref<GameOverState | null>(null)

  // ── 派生（不存）──
  const myCities = computed(() =>
    Object.entries(ownership.value)
      .filter(([, o]) => o === currentFaction.value)
      .map(([gb]) => gb),
  )
  const cityOwner = (gb: string): Owner | undefined => ownership.value[gb]
  const isAlive = (f: Owner): boolean => activeFactions.value.includes(f)
  const factionCities = (f: Owner): string[] =>
    Object.entries(ownership.value)
      .filter(([, o]) => o === f)
      .map(([gb]) => gb)

  // 势力级数字 = 所辖城市态的派生聚合（不存，永远是算出来的）
  function factionTroops(o: Owner): number {
    return Object.values(cities.value)
      .filter((c) => c.owner === o)
      .reduce((s, c) => s + c.troops + c.fieldForce, 0)
  }
  function factionMorale(o: Owner): number {
    const owned = Object.values(cities.value).filter((c) => c.owner === o)
    const total = owned.reduce((s, c) => s + c.troops, 0)
    if (!total) return 0
    return Math.round(owned.reduce((s, c) => s + c.morale * c.troops, 0) / total)
  }

  // 势力级经济读取（银库/粮仓；缺省 0）
  function getTreasury(o: Owner): number {
    return treasury.value[o] ?? 0
  }
  function getGranary(o: Owner): number {
    return granary.value[o] ?? 0
  }

  // ── 聚焦请求（面板 → 地图联动）──
  const focusTarget = ref<{ type: 'city' | 'battle'; id: string } | null>(null)
  function requestFocus(type: 'city' | 'battle', id: string): void {
    focusTarget.value = { type, id }
  }

  // ── 电报跳转请求（右键「电报」→ 面板打开并选频道）──
  const telegramRequest = ref<{ channel: string; seq: number } | null>(null)
  function openTelegramTo(channel: string): void {
    telegramRequest.value = { channel, seq: Date.now() }
  }

  // ── 我方聚合（派生，不存）──
  type MyCityStat = Pick<
    CityState,
    'gb' | 'name' | 'cityLevel' | 'industry' | 'food' | 'fort' | 'troops' | 'fieldForce' | 'morale'
  >
  interface MyStats {
    cityCount: number
    totalIndustry: number
    totalFood: number
    avgFort: number
    levelDistribution: Record<number, number>
    cities: MyCityStat[]
    // 经济（v1 新增）
    treasury: number
    granary: number
    /** 是否有上一回合结算数据（开局首回合无） */
    hasEconomy: boolean
    // T-1 收支拆分（上一回合结算）
    silverTax: number
    silverUpkeep: number
    foodProduce: number
    foodUpkeep: number
    silverNet: number
    foodNet: number
  }
  const myStats = computed<MyStats>(() => {
    const f = currentFaction.value
    const stats: MyCityStat[] = []
    if (f) {
      for (const c of Object.values(cities.value)) {
        if (c.owner !== f) continue
        stats.push({
          gb: c.gb,
          name: c.name,
          cityLevel: c.cityLevel,
          industry: c.industry,
          food: c.food,
          fort: c.fort,
          troops: c.troops,
          fieldForce: c.fieldForce,
          morale: c.morale,
        })
      }
      stats.sort((a, b) => b.cityLevel - a.cityLevel || a.name.localeCompare(b.name))
    }
    const totalIndustry = stats.reduce((s, c) => s + c.industry, 0)
    const totalFood = stats.reduce((s, c) => s + c.food, 0)
    const avgFort = stats.length
      ? Math.round((stats.reduce((s, c) => s + c.fort, 0) / stats.length) * 10) / 10
      : 0
    const levelDistribution: Record<number, number> = {}
    for (const c of stats) {
      levelDistribution[c.cityLevel] = (levelDistribution[c.cityLevel] ?? 0) + 1
    }
    return {
      cityCount: stats.length,
      totalIndustry,
      totalFood,
      avgFort,
      levelDistribution,
      cities: stats,
      treasury: f ? round1(getTreasury(f)) : 0,
      granary: f ? round1(getGranary(f)) : 0,
      hasEconomy: f ? !!lastEconomy.value[f] : false,
      silverTax: f ? (lastEconomy.value[f]?.silverTax ?? 0) : 0,
      silverUpkeep: f ? (lastEconomy.value[f]?.silverUpkeep ?? 0) : 0,
      foodProduce: f ? (lastEconomy.value[f]?.foodProduce ?? 0) : 0,
      foodUpkeep: f ? (lastEconomy.value[f]?.foodUpkeep ?? 0) : 0,
      silverNet: f ? (lastEconomy.value[f]?.silverNet ?? 0) : 0,
      foodNet: f ? (lastEconomy.value[f]?.foodNet ?? 0) : 0,
    }
  })

  function getFactionStats(f: Owner): MyStats {
    const stats: MyCityStat[] = []
    for (const c of Object.values(cities.value)) {
      if (c.owner !== f) continue
      stats.push({
        gb: c.gb,
        name: c.name,
        cityLevel: c.cityLevel,
        industry: c.industry,
        food: c.food,
        fort: c.fort,
        troops: c.troops,
        fieldForce: c.fieldForce,
        morale: c.morale,
      })
    }
    stats.sort((a, b) => b.cityLevel - a.cityLevel || a.name.localeCompare(b.name))
    const totalIndustry = stats.reduce((s, c) => s + c.industry, 0)
    const totalFood = stats.reduce((s, c) => s + c.food, 0)
    const avgFort = stats.length
      ? Math.round((stats.reduce((s, c) => s + c.fort, 0) / stats.length) * 10) / 10
      : 0
    const levelDistribution: Record<number, number> = {}
    for (const c of stats) {
      levelDistribution[c.cityLevel] = (levelDistribution[c.cityLevel] ?? 0) + 1
    }
    return {
      cityCount: stats.length,
      totalIndustry,
      totalFood,
      avgFort,
      levelDistribution,
      cities: stats,
      treasury: round1(getTreasury(f)),
      granary: round1(getGranary(f)),
      hasEconomy: !!lastEconomy.value[f],
      silverTax: lastEconomy.value[f]?.silverTax ?? 0,
      silverUpkeep: lastEconomy.value[f]?.silverUpkeep ?? 0,
      foodProduce: lastEconomy.value[f]?.foodProduce ?? 0,
      foodUpkeep: lastEconomy.value[f]?.foodUpkeep ?? 0,
      silverNet: lastEconomy.value[f]?.silverNet ?? 0,
      foodNet: lastEconomy.value[f]?.foodNet ?? 0,
    }
  }

  const myBattles = computed(() => {
    const f = currentFaction.value
    if (!f) return []
    return battles.value.filter((b) => b.attacker === f || b.defender === f)
  })

  // ── 我方军事聚合（派生，不存）──
  interface MyMilitary {
    /** 总兵力（驻军 + 野战），单位 k */
    totalTroops: number
    /** 驻军（守城），单位 k */
    garrisonTroops: number
    /** 野战（外出机动），单位 k */
    fieldForce: number
    /** 兵力加权平均士气 0-100 */
    morale: number
    /** 平均城防 */
    avgFort: number
    /** 城市兵力榜（按总兵力降序） */
    cities: MyCityStat[]
  }
  const myMilitary = computed<MyMilitary>(() => {
    const cs = [...myStats.value.cities]
    const totalTroops = cs.reduce((s, c) => s + c.troops + c.fieldForce, 0)
    const garrisonTroops = cs.reduce((s, c) => s + c.troops, 0)
    const fieldForce = cs.reduce((s, c) => s + c.fieldForce, 0)
    const weightedMorale = cs.reduce((s, c) => s + c.morale * (c.troops + c.fieldForce), 0)
    const morale = totalTroops ? Math.round(weightedMorale / totalTroops) : 0
    cs.sort((a, b) => b.troops + b.fieldForce - (a.troops + a.fieldForce))
    return {
      totalTroops,
      garrisonTroops,
      fieldForce,
      morale,
      avgFort: myStats.value.avgFort,
      cities: cs,
    }
  })

  // ── 我方外交聚合（派生，不存；遍历存活势力读对称关系表）──
  interface MyDiplomacyEntry {
    faction: Owner
    label: string
    status: RelationStatus
    truceUntil?: string
    note?: string
    /** 对方总兵力（衡量威胁） */
    troops: number
  }
  interface MyDiplomacy {
    atWar: number
    allied: number
    atPeace: number
    entries: MyDiplomacyEntry[]
  }
  const myDiplomacy = computed<MyDiplomacy>(() => {
    const me = currentFaction.value
    const entries: MyDiplomacyEntry[] = []
    if (me) {
      for (const f of activeFactions.value) {
        if (f === me || f === Owner.NEUTRAL) continue
        const rel = readRelation(relations.value, me, f)
        entries.push({
          faction: f,
          label: OWNER_LABELS[f],
          status: rel.status,
          truceUntil: rel.truceUntil,
          note: rel.note,
          troops: factionTroops(f),
        })
      }
      // 交战在前（威胁感优先），同盟次之，和平垫底
      const order: Record<RelationStatus, number> = { war: 0, alliance: 1, peace: 2 }
      entries.sort((a, b) => order[a.status] - order[b.status])
    }
    return {
      atWar: entries.filter((e) => e.status === 'war').length,
      allied: entries.filter((e) => e.status === 'alliance').length,
      atPeace: entries.filter((e) => e.status === 'peace').length,
      entries,
    }
  })

  /** 读取两势力间关系（未记录默认 peace）。供面板/校验层便捷调用。 */
  function relationBetween(a: Owner, b: Owner): Relation {
    return readRelation(relations.value, a, b)
  }

  // ── 战纪：回合末采样 / 里程碑判定（挂 dateAdvance 分支；重放期照常执行=重建，toast 由 isReplaying 守卫）──

  /** 采样当前玩家势力视角的回合末快照（未择势则跳过） */
  function takeTurnSnapshot(): void {
    const f = currentFaction.value
    if (!f) return
    turnSnapshots.value.push({
      turn: turnCount.value,
      date: currentDate.value,
      cityCount: factionCities(f).length,
      troops: round1(factionTroops(f)),
      morale: factionMorale(f),
      treasury: round1(getTreasury(f)),
      granary: round1(getGranary(f)),
    })
  }

  /** 判定里程碑：新达成的写入解锁记录 + 非重放期弹 toast */
  function evaluateMilestonesForPlayer(): void {
    const f = currentFaction.value
    if (!f) return
    const ctx: MilestoneContext = {
      faction: f,
      cityCount: factionCities(f).length,
      totalCities: Object.keys(cities.value).length,
      captures: playerCaptures.value,
      provinceOwned: countOwnedByProvince(ownership.value, f),
      troops: round1(factionTroops(f)),
      morale: factionMorale(f),
      treasury: round1(getTreasury(f)),
      granary: round1(getGranary(f)),
      victories: playerVictories.value,
      majorVictories: playerMajorVictories.value,
      bloodyVictories: playerBloodyVictories.value,
    }
    const fresh = evaluateMilestones(ctx, milestonesUnlocked.value)
    if (!fresh.length) return
    for (const id of fresh) {
      milestonesUnlocked.value[id] = { date: currentDate.value, turn: turnCount.value }
      {
        const m = MILESTONES.find((x) => x.id === id)
        if (m) {
          notice({
            icon: 'rosette',
            tone: 'amber',
            title: `功业 · ${m.title}`,
            text: m.flavor,
          })
        }
      }
    }
  }

  // ── 初始化 / 设置 ──
  // seed 单向灌溉：仅在此处读取 chinaCities，之后世界态完全活在 cities 里。
  function initWorld(): void {
    loadedPendingTurn.value = null
    activeFactions.value = [
      Owner.KMT,
      Owner.CCP,
      Owner.JPN,
      Owner.NEA,
      Owner.SHX,
      Owner.GXC,
      Owner.SCC,
      Owner.MA,
      Owner.XJ,
      Owner.TIB,
      Owner.YUN,
      Owner.GUI,
    ]
    const seed: Record<string, CityState> = {}
    for (const c of chinaCities) {
      if (!c.gb) continue
      seed[c.gb] = {
        gb: c.gb,
        name: c.name,
        owner: (c.owner as Owner) ?? Owner.NEUTRAL,
        terrain: c.terrain,
        cityLevel: c.cityLevel ?? 0,
        industry: c.industry ?? 0,
        food: c.food ?? 0,
        fort: c.fort ?? 0,
        troops: c.troops ?? 0,
        fieldForce: ((c as unknown as Record<string, unknown>).fieldForce as number) ?? 0,
        morale: c.morale ?? DEFAULT_MORALE,
      }
    }
    cities.value = seed // 一次替换，一次触发
    // 经济灌溉：按各势力城市规模/兵力算初始银库粮仓（唯一直接写点，同 city 播种）
    const treas: Record<string, number> = {}
    const gran: Record<string, number> = {}
    for (const f of activeFactions.value) {
      const funds = computeInitialFunds(seed, f)
      treas[f] = funds.treasury
      gran[f] = funds.granary
    }
    treasury.value = treas
    granary.value = gran
    lastEconomy.value = {}
    currentDate.value = GAME_START_DATE
    playerName.value = ''
    currentFaction.value = null
    eventLog.value = [] // 重置事件日志
    battles.value = [] // 重置战斗列表（否则重复读档会叠加）
    telegrams.value = [] // 重置电报
    diplomacyRecords.value = [] // 重置外交协商记录（读档时由 load 覆盖）
    relations.value = buildInitialRelations() // 外交种子（蒋阎/蒋桂停战冷却、国共内战）；读档时由 eventLog 重放覆盖
    turnCount.value = 0
    scenarioProgress.value = null
    fastWorldDomestic.value = true
    actionSpent.value = {}
    actionKeys.value = {}
    gameOver.value = null // 重置游戏结束状态
    // 战纪派生态清零（读档重放时由 dateAdvance/capture/battleEnd 分支重建）
    turnSnapshots.value = []
    milestonesUnlocked.value = {}
    goalResolutions.value = {}
    playerCaptures.value = 0
    playerVictories.value = 0
    playerMajorVictories.value = 0
    playerBloodyVictories.value = 0
  }

  /**
   * 幂等播种：世界尚未播种时才 initWorld()，已播种（含玩家已择势）则保持原状。
   * 地图挂载与择势页“开战”都会调用，二者先后顺序不影响结果——
   * 地图初始化较慢时，用户先点“开战”的势力、玩家名与 selectFaction 事件不会被晚到的播种清掉。
   * 返回是否本次真正播种。
   */
  function ensureWorld(): boolean {
    if (Object.keys(cities.value).length > 0) return false
    initWorld()
    return true
  }

  function selectFaction(f: Owner): void {
    applyEvent({ type: 'selectFaction', faction: f, playerName: playerName.value })
    // 择势提示（开局 / god-mode 两条路径都经此；读档重放不触发）
    if (!isReplaying.value) {
      const label = (OWNER_LABELS as Record<string, string>)[f] ?? f
      useToast().push({ icon: 'crown', tone: 'cinnabar', title: '择势', text: `主公择 ${label}` })
    }
  }

  function setPlayer(name: string, faction: Owner): void {
    applyEvent({ type: 'selectFaction', faction, playerName: name })
  }

  /**
   * 读取世界态快照（非响应式副本）。
   * 用途：把当前局势一次性交给 AI 当只读上下文。
   * 所有字段均为拷贝，调用方对返回值的修改不会影响 store 本身。
   */
  function getSnapshot(): WorldStateSnapshot {
    const factionTroopsMap: Record<string, number> = {}
    const factionMoraleMap: Record<string, number> = {}
    const factionTreasuryMap: Record<string, number> = {}
    const factionGranaryMap: Record<string, number> = {}
    for (const f of activeFactions.value) {
      factionTroopsMap[f] = factionTroops(f)
      factionMoraleMap[f] = factionMorale(f)
      factionTreasuryMap[f] = getTreasury(f)
      factionGranaryMap[f] = getGranary(f)
    }
    return {
      currentDate: currentDate.value,
      currentFaction: currentFaction.value,
      activeFactions: [...activeFactions.value],
      ownership: { ...ownership.value },
      cities: Object.fromEntries(
        Object.entries(cities.value).map(([gb, c]) => [
          gb,
          {
            owner: c.owner,
            troops: c.troops,
            fieldForce: c.fieldForce,
            morale: c.morale,
            industry: c.industry,
            food: c.food,
            fort: c.fort,
          },
        ]),
      ),
      factionTroops: factionTroopsMap,
      factionMorale: factionMoraleMap,
      factionTreasury: factionTreasuryMap,
      factionGranary: factionGranaryMap,
      battles: battles.value.map((b) => ({ ...b, ...(b.route ? { route: [...b.route] } : {}) })),
      relations: Object.fromEntries(Object.entries(relations.value).map(([key, relation]) => [key, { ...relation }])),
      goalResolutions: Object.fromEntries(
        Object.entries(goalResolutions.value).map(([key, record]) => [key, { ...record }]),
      ),
    }
  }

  /**
   * Kernel = 唯一写者。任何世界态变更（城市态 / 日期 / 势力存亡）都必须走这里，
   * 确定性地 apply 事件。外部（gameOrders / AI）不得直接改世界态，只能 submit 事件。
   * 例外：initWorld() 开局播种可直接写（仅此一处）。
   */
  function clamp(v: number, lo: number, hi: number): number {
    return Math.max(lo, Math.min(hi, v))
  }

  /**
   * 前置校验：检测事件所需的 world 资源是否齐全（城市态事件 / moveTroops）。
   * 在 applyEvent 入口处统一拦截，避免静默 return。
   * 返回 {ok:true} 或 {ok:false, reason:string}。
   */
  function preCheck(e: GameEvent): { ok: true } | { ok: false; reason: string } {
    if (e.type === 'scenarioStarted') {
      if (e.id !== SOUTHWEST_SCENARIO || e.faction !== Owner.SCC || currentFaction.value !== Owner.SCC)
        return { ok: false, reason: '本示范战役仅支持川军' }
      if (scenarioProgress.value) return { ok: false, reason: '战役已经开始，不能重复重置进度' }
      if (gameOver.value?.ended) return { ok: false, reason: '本局已结束' }
      return { ok: true }
    }
    switch (e.type) {
      case 'actionSpent': {
        const r = checkAction(e.faction, e.amount, e.key)
        return r.ok ? { ok: true } : { ok: false, reason: r.reason! }
      }
      case 'actionRefunded':
        return Number.isInteger(e.amount) &&
          e.amount > 0 &&
          e.amount <= (actionSpent.value[e.faction] ?? 0)
          ? { ok: true }
          : { ok: false, reason: '无可退还的回合行动点' }
      case 'moveTroops': {
        const fromGb = resolveLocationId(e.fromGb) ?? e.fromGb
        const toGb = resolveLocationId(e.toGb) ?? e.toGb
        const from = cities.value[fromGb]
        const to = cities.value[toGb]
        if (!from) return { ok: false, reason: `调兵源城不存在: ${e.fromGb}` }
        if (!to) return { ok: false, reason: `调兵目标城不存在: ${e.toGb}` }
        if (!Number.isFinite(e.amount) || e.amount <= 0) return { ok: false, reason: `调兵量必须为正且有限: ${e.amount}` }
        if (fromGb === toGb) return { ok: false, reason: '调兵源城与目标不能相同' }
        if (e.amount > from.troops) return { ok: false, reason: '调兵量超过驻军' }
        return { ok: true }
      }
      case 'deploy': {
        const fromGb = resolveLocationId(e.fromGb) ?? e.fromGb
        const from = cities.value[fromGb]
        if (!from) return { ok: false, reason: `出兵源城不存在: ${e.fromGb}` }
        if (!Number.isFinite(e.amount) || e.amount <= 0) return { ok: false, reason: `出兵量必须为正且有限: ${e.amount}` }
        if (e.amount > from.troops)
          return { ok: false, reason: `出兵量 ${e.amount}k 超过驻军 ${from.troops}k` }
        return { ok: true }
      }
      case 'capture':
      case 'moraleChange':
      case 'cityStatChange':
      case 'produce': {
        if (e.type === 'capture' && e.resultTroops !== undefined &&
          (!Number.isFinite(e.resultTroops) || e.resultTroops < 0))
          return { ok: false, reason: '占领兵力必须为有限非负数' }
        const targetGb = resolveLocationId(e.targetGb) ?? e.targetGb
        if (!cities.value[targetGb]) {
          return { ok: false, reason: `城市不存在: ${e.targetGb}` }
        }
        return { ok: true }
      }
      case 'attack': {
        if (!Number.isFinite(e.attackerLoss) || !Number.isFinite(e.defenderLoss) ||
          e.attackerLoss < 0 || e.defenderLoss < 0)
          return { ok: false, reason: '战斗减员必须为有限非负数' }
        const targetGb = resolveLocationId(e.targetGb) ?? e.targetGb
        if (!cities.value[targetGb]) {
          return { ok: false, reason: `目标城不存在: ${e.targetGb}` }
        }
        if (e.fromGb) {
          const fromGb = resolveLocationId(e.fromGb) ?? e.fromGb
          if (!cities.value[fromGb]) {
            return { ok: false, reason: `源城不存在: ${e.fromGb}` }
          }
        }
        return { ok: true }
      }
      // 以下事件不依赖城市态，无需前置校验
      case 'dateAdvance':
        return isSavedEvent(e) ? { ok: true } : { ok: false, reason: '日期无效' }
      case 'setFactionAlive':
      case 'battleStart':
      case 'battleEnd':
      case 'selectFaction':
      case 'narrative':
      case 'aiStatus':
      case 'commandReceipt':
      case 'treasuryChange':
      case 'granaryChange':
      case 'economicTick':
      case 'pauseForPlayer':
      case 'goalResolved':
        return { ok: true }
      case 'relationChange': {
        if (!e.a || !e.b) return { ok: false, reason: 'relationChange 需要 a 和 b 两个势力' }
        if (e.a === e.b) return { ok: false, reason: '不能对自身设置外交关系' }
        if (e.a === Owner.NEUTRAL || e.b === Owner.NEUTRAL)
          return { ok: false, reason: '中立势力无外交关系' }
        return { ok: true }
      }
      default:
        return { ok: false, reason: '未知事件类型' }
    }
  }

  /**
   * Kernel = 唯一写者。任何世界态变更（城市态 / 日期 / 势力存亡）都必须走这里。
   *
   * 返回 {ok, reason?} 让调用方能区分"成功"与"apply 拒绝"，便于 toast 反馈。
   * 失败也 push eventLog（保持 replay 严格等价：replay 时同一事件再次拒绝，世界态再次未变）。
   *
   * 外部（gameOrders / AI）不得直接改世界态，只能 submit 事件。
   * 例外：initWorld() 开局播种可直接写（仅此一处）。
   */
  function applyEvent(e: GameEvent): { ok: boolean; reason?: string } {
    const result = applyEventChecked(e)
    // 事务内任何被拒事件（含 reducer 嵌套调用）都使整批作废，不允许被调用方忽略
    if (batchEvents && !result.ok) batchFailure ??= result.reason ?? '事件被拒'
    return result
  }

  function applyEventChecked(e: GameEvent): { ok: boolean; reason?: string } {
    if (!e || typeof e !== 'object' || typeof e.type !== 'string')
      return { ok: false, reason: '事件结构无效' }
    if (batchEvents && e.type === 'dateAdvance') return { ok: false, reason: '日期推进不能混入行动事务' }
    const checkpointReady = e.type === 'dateAdvance' && scenarioProgress.value
      ? bridgeheadConditions(cities.value, turnCount.value).ready : false
    const result = applyEventInternal(e)
    if (!result.ok || !scenarioProgress.value) return result
    if (e.type === 'selectFaction' && e.faction !== scenarioProgress.value.faction) {
      scenarioProgress.value = null
      return result
    }
    const relevant = e.type === 'dateAdvance' || e.type === 'capture' || e.type === 'scenarioStarted'
      || (e.type === 'cityStatChange' && e.field === 'cityLevel')
    if (relevant) {
      const old = scenarioProgress.value
      const ready = e.type === 'dateAdvance' ? checkpointReady : bridgeheadConditions(cities.value, turnCount.value).ready
      scenarioProgress.value = updateScenarioProgress(old, ready, e.type === 'dateAdvance' ? turnCount.value : undefined)
      if (old.completedTurn === undefined && scenarioProgress.value.completedTurn !== undefined ) {
        notice({ icon: 'flag', tone: 'green', title: '西南战役完成', text: '昭通已整合并连续守住三个完整回合，全国沙盘仍可继续' })
      }
    }
    return result
  }

  function applyEventInternal(e: GameEvent): { ok: boolean; reason?: string } {
    if (!e || typeof e !== 'object' || typeof e.type !== 'string')
      return { ok: false, reason: '事件结构无效' }
    // Own the event: normalizing names must never mutate caller data or an old log.
    e = JSON.parse(JSON.stringify(e)) as GameEvent
    // 入口统一反查：支持中文城市名（自由行动等路径传中文名时自动转 GB 编码）
    if ('targetGb' in e && typeof e.targetGb === 'string' && e.targetGb) {
      const r = resolveLocationId(e.targetGb)
      if (r) (e as Record<string, unknown>).targetGb = r
    }
    if ('fromGb' in e && typeof e.fromGb === 'string' && e.fromGb) {
      const r = resolveLocationId(e.fromGb)
      if (r) (e as Record<string, unknown>).fromGb = r
    }
    if ('toGb' in e && typeof e.toGb === 'string' && e.toGb) {
      const r = resolveLocationId(e.toGb)
      if (r) (e as Record<string, unknown>).toGb = r
    }
    if ('gb' in e && typeof e.gb === 'string' && e.gb) {
      const r = resolveLocationId(e.gb)
      if (r) (e as Record<string, unknown>).gb = r
    }
    // 入口统一钳制：超限数值收敛到安全区间（宽松兜底，确定性、replay 安全）。
    // 必须在 push 日志之前执行，保证日志与落地状态一致。
    e = clampEventMagnitude(e)
    // 1. 前置校验（拦截 4 个静默 return 点；先校验再 push 让坏事件也能进日志但不影响世界态）
    const check = preCheck(e)
    if (!check.ok) {
      // 仍 push 到日志（replay 严格等价）；世界态未变
      recordEvent(e)
      return { ok: false, reason: check.reason }
    }

    // 2. push 日志（replay 期间由 load 直接覆盖，不重复追加）
    recordEvent(e)

    // 3. 非城市态事件：无 targetGb，提前处理并 return
    if (e.type === 'scenarioStarted') {
      scenarioProgress.value = { id: e.id, faction: Owner.SCC, startedTurn: turnCount.value, holdTurns: 0 }
      return { ok: true }
    }
    if (e.type === 'pauseForPlayer') {
      // 停点标记：不触碰世界态，仅落日志。是否「当前暂停中」由 pausedForPlayer 判据决定
      return { ok: true }
    }
    if (e.type === 'goalResolved') {
      // 只记录结算结果（不发钱）：奖惩由 kernel 分别以 treasuryChange / moraleChange 落库。
      // 重放期间同样执行 → 读档后 goalResolutions 自动重建，无需存档字段。
      goalResolutions.value = {
        ...goalResolutions.value,
        [goalResolutionKey(e.faction, e.goalId)]: {
          outcome: e.outcome,
          turn: e.turn,
          date: e.date,
        },
      }
      return { ok: true }
    }
    if (e.type === 'actionSpent' || e.type === 'actionRefunded') {
      const sign = e.type === 'actionSpent' ? 1 : -1
      actionSpent.value = {
        ...actionSpent.value,
        [e.faction]: (actionSpent.value[e.faction] ?? 0) + sign * e.amount,
      }
      if (e.key) {
        const keys = actionKeys.value[e.faction] ?? []
        actionKeys.value = {
          ...actionKeys.value,
          [e.faction]: sign > 0 ? [...keys, e.key] : keys.filter((k) => k !== e.key),
        }
      }
      return { ok: true }
    }
    if (e.type === 'dateAdvance') {
      currentDate.value = e.date
      turnCount.value++
      actionSpent.value = {}
      actionKeys.value = {}
      // 战纪：回合末采样 + 里程碑判定（重放期照常执行 = 读档自动重建）
      takeTurnSnapshot()
      evaluateMilestonesForPlayer()
      if (!isReplaying.value) autoSave()
      return { ok: true }
    }
    if (e.type === 'setFactionAlive') {
      const has = activeFactions.value.includes(e.faction)
      if (e.alive && !has) activeFactions.value = [...activeFactions.value, e.faction]
      if (!e.alive && has)
        activeFactions.value = activeFactions.value.filter((x) => x !== e.faction)
      return { ok: true }
    }
    // 战斗生命周期事件（无 targetGb，管理 battles 数组）
    if (e.type === 'battleStart') {
      battles.value.push({
        id: e.battleId,
        from: e.fromGb,
        to: e.targetGb,
        fromName: e.fromName,
        toName: e.toName,
        active: true,
        attacker: e.attacker,
        defender: e.defender,
        turns: 0,
        totalAttackerLoss: 0,
        totalDefenderLoss: 0,
        lastAttackerLoss: 0,
        lastDefenderLoss: 0,
        ...(e.route
          ? {
              route: [...e.route],
              marchDistanceKm: e.marchDistanceKm,
              routeHasSea: e.routeHasSea,
              supplyRulesVersion: e.supplyRulesVersion,
            }
          : {}),
      })
      return { ok: true }
    }
    if (e.type === 'battleEnd') {
      // 战斗结束，根据终止原因处理 fieldForce（不可变更新：新建城对象 + 整体替换 cities.value）
      const bi = battles.value.find((b) => b.id === e.battleId)
      if (bi) {
        const from = cities.value[bi.from]
        if (from) {
          let nextFieldForce = from.fieldForce
          let nextTroops = from.troops
          if (e.reason === 'retreat') {
            // 撤退：AI 裁定追击减员后，剩余兵力转回驻军
            const loss = Math.min(e.retreatLoss ?? 0, from.fieldForce)
            nextFieldForce = Math.max(0, from.fieldForce - loss)
            nextTroops = from.troops + nextFieldForce
            nextFieldForce = 0
          } else if (e.reason === 'capture' || e.reason === 'defenderCollapse') {
            // 占领/防守方崩溃：兵力已进驻被占城
            nextFieldForce = 0
          } else if (e.reason === 'attackerRouted' || e.reason === 'attackerCollapse') {
            // 攻方溃败：若来源城依然归属攻方，保留残部逃回（按 40%），其余散失；若已易主则全散
            const isStillOwner = from.owner === bi.attacker
            const survivors = isStillOwner ? round1(from.fieldForce * BATTLE_ROUT_SURVIVOR_RATE) : 0
            nextTroops = from.troops + survivors
            nextFieldForce = 0
          } else {
            // peace（求和停战）/ 无 reason：各自收兵，攻方野战兵回城
            nextTroops = from.troops + from.fieldForce
            nextFieldForce = 0
          }
          cities.value = {
            ...cities.value,
            [bi.from]: { ...from, troops: round1(nextTroops), fieldForce: round1(nextFieldForce) },
          }
        }

        // 判定玩家战斗胜负与会战统计
        const pf = currentFaction.value
        if (pf && (bi.attacker === pf || bi.defender === pf)) {
          const isAtk = bi.attacker === pf
          const isDef = bi.defender === pf
          const winAtk = isAtk && (e.reason === 'capture' || e.reason === 'defenderCollapse')
          const winDef = isDef && (e.reason === 'attackerRouted' || e.reason === 'attackerCollapse')
          if (winAtk || winDef) {
            playerVictories.value++
            const enemyLoss = isAtk ? bi.totalDefenderLoss : bi.totalAttackerLoss
            if (bi.turns >= 3) {
              playerMajorVictories.value++
            }
            if (bi.turns >= 5 || enemyLoss >= 10) {
              playerBloodyVictories.value++
            }
            evaluateMilestonesForPlayer()
          }
        }
      }
      battles.value = battles.value.filter((b) => b.id !== e.battleId)
      return { ok: true }
    }
    // 玩家择势事件
    if (e.type === 'selectFaction') {
      playerName.value = e.playerName
      currentFaction.value = e.faction
      return { ok: true }
    }
    // 叙事事件：玩家输入 + AI 总结，仅记录不改变世界态
    if (e.type === 'narrative' || e.type === 'commandReceipt' || e.type === 'aiStatus') return { ok: true }

    // ── 经济事件 ──
    // 银库单次增减（征兵/建设扣款、AI 叙事经济事件等）
    if (e.type === 'treasuryChange') {
      treasury.value[e.faction] = round1((treasury.value[e.faction] ?? 0) + e.delta)
      return { ok: true }
    }
    // 粮仓单次增减
    if (e.type === 'granaryChange') {
      granary.value[e.faction] = round1((granary.value[e.faction] ?? 0) + e.delta)
      return { ok: true }
    }
    // 每回合经济结算：应用各势力银粮净收支 + 欠饷/缺粮惩罚
    // 明细（entries）随事件入日志，replay 重放时据当时余额重算惩罚，确定性一致
    if (e.type === 'economicTick') {
      const nextLast: Record<string, FactionEconomyBreakdown> = {}
      // 收集本批次需调整的城（gb → 增量），循环结束后一次性不可变替换 cities.value
      const cityPatches: Record<string, { morale?: number; troops?: number; fieldForce?: number }> = {}
      for (const ent of e.entries) {
        const f = ent.faction
        treasury.value[f] = round1((treasury.value[f] ?? 0) + ent.silverDelta)
        granary.value[f] = round1((granary.value[f] ?? 0) + ent.foodDelta)
        nextLast[f] = {
          silverTax: ent.silverTax,
          silverUpkeep: ent.silverUpkeep,
          foodProduce: ent.foodProduce,
          foodUpkeep: ent.foodUpkeep,
          silverNet: ent.silverDelta,
          foodNet: ent.foodDelta,
        }
        const owed = treasury.value[f] < 0
        const starved = granary.value[f] < 0
        if (!owed && !starved) continue
        for (const c of Object.values(cities.value)) {
          if (c.owner !== f) continue
          const patch = (cityPatches[c.gb] ??= {})
          if (owed) {
            const base = patch.morale ?? c.morale
            patch.morale = clamp(base + ARREAR_MORALE_PENALTY, MORALE_MIN, MORALE_MAX)
          }
          if (starved) {
            const base = patch.troops ?? c.troops
            if (e.attritionVersion === 2) {
              patch.troops = famineTroops(base)
              patch.fieldForce = famineTroops(patch.fieldForce ?? c.fieldForce)
            } else {
              // Legacy events preserve exact save/replay outcomes.
              patch.troops = Math.max(0, Math.round(base * (1 - FAMINE_TROOP_LOSS_RATE)))
            }
          }
        }
      }
      if (Object.keys(cityPatches).length) {
        const nextCities: Record<string, CityState> = { ...cities.value }
        for (const [gb, patch] of Object.entries(cityPatches)) {
          const cur = nextCities[gb]
          if (cur) nextCities[gb] = { ...cur, ...patch }
        }
        cities.value = nextCities
      }
      lastEconomy.value = nextLast
      return { ok: true }
    }

    // ── 外交事件 ──
    // 关系变更：无 targetGb，直接改写对称键关系表（war→peace 时若带 truceUntil 则记冷却期）。
    // 叙事 actor 不入关系（关系对称，发起方仅用于 toast/电报展示）。
    if (e.type === 'relationChange') {
      const key = relationKey(e.a, e.b)
      const next: Relation = { status: e.status }
      if (e.status === 'peace' && e.truceUntil) next.truceUntil = e.truceUntil
      if (e.note) next.note = e.note
      relations.value[key] = next
      return { ok: true }
    }
    // 调兵：己方两城间搬运驻军（from 扣、to 加，钳制 ≥0）
    // 必须用 fromGb/toGb，不能走下面的 targetGb 分支（本事件无 targetGb，会提前 return 丢失）
    if (e.type === 'moveTroops') {
      // preCheck 已保证 from/to 存在（不可变更新）
      const from = cities.value[e.fromGb]!
      const to = cities.value[e.toGb]!
      cities.value = {
        ...cities.value,
        [e.fromGb]: { ...from, troops: Math.max(0, round1(from.troops - e.amount)) },
        [e.toGb]: { ...to, troops: round1(to.troops + e.amount) },
      }
      return { ok: true }
    }
    // 出兵：驻军 → 外出兵力（人离��城市）
    if (e.type === 'deploy') {
      const from = cities.value[e.fromGb]!
      cities.value = {
        ...cities.value,
        [e.fromGb]: {
          ...from,
          troops: round1(from.troops - e.amount),
          fieldForce: round1(from.fieldForce + e.amount),
        },
      }
      return { ok: true }
    }
    // 以下均为城市态事件；preCheck 已保证 targetGb 存在（统一不可变更新 cities.value）
    const t = cities.value[e.targetGb]!
    switch (e.type) {
      case 'capture': {
        // Optional consolidation only for new, explicitly marked events.
        const captured: CityState = {
          ...t,
          owner: e.actor,
          ...(e.resultTroops != null ? { troops: Math.max(0, round1(e.resultTroops)) } : {}),
          morale: clamp(t.morale + CAPTURE_MORALE_BONUS, MORALE_MIN, MORALE_MAX),
        }
        if (t.owner !== e.actor) {
          delete captured.occupationUntilTurn
          if (
            Number.isInteger(e.occupationTurns) &&
            e.occupationTurns! > 0 &&
            e.occupationTurns! <= 10
          ) {
            captured.occupationUntilTurn = turnCount.value + e.occupationTurns!
          }
        }
        cities.value = {
          ...cities.value,
          [e.targetGb]: captured,
        }
        // 占领后自动检查势力存亡
        auditFactionSurvival()
        // 战纪：玩家累计占城计数（重放期照常累加 = 读档自动重建）
        if (e.actor === currentFaction.value) playerCaptures.value++
        break
      }
      case 'attack': {
        // 战斗损耗：攻方扣 fieldForce（从来源城），守方扣 troops（目标城）
        // 0.1k 减员粒度下必须收口浮点：否则 0.8 − 0.2 会向世界态写出 0.6000000000000001。
        const next: Record<string, CityState> = {
          ...cities.value,
          [e.targetGb]: { ...t, troops: Math.max(0, round1(t.troops - e.defenderLoss)) },
        }
        if (e.fromGb) {
          const from = cities.value[e.fromGb]!
          next[e.fromGb] = { ...from, fieldForce: Math.max(0, round1(from.fieldForce - e.attackerLoss)) }
          // 累计战斗统计（battles 为深响应式 ref，原地更新即可）
          const bi = battles.value.find(
            (b) => b.from === e.fromGb && b.to === e.targetGb && b.active,
          )
          if (bi) {
            bi.totalAttackerLoss = round1(bi.totalAttackerLoss + e.attackerLoss)
            bi.totalDefenderLoss = round1(bi.totalDefenderLoss + e.defenderLoss)
            bi.lastAttackerLoss = e.attackerLoss
            bi.lastDefenderLoss = e.defenderLoss
            bi.turns++
            // AI 裁决战报（每回合覆盖更新；无则保留上一次）
            if (e.narrative) bi.lastNarrative = e.narrative
          }
        }
        cities.value = next
        break
      }
      case 'moraleChange': // 士气增减（胜升/败降/被孤立）
        cities.value = {
          ...cities.value,
          [e.targetGb]: { ...t, morale: clamp(t.morale + e.delta, MORALE_MIN, MORALE_MAX) },
        }
        break
      case 'cityStatChange': {
        // 通用城市数值增减（工业/粮食/工事/规模）
        const cap = CITY_STAT_CAPS[e.field]
        cities.value = {
          ...cities.value,
          [e.targetGb]: { ...t, [e.field]: clamp(t[e.field] + e.delta, 0, cap) },
        }
        break
      }
      case 'produce': // 生产/征兵
        cities.value = {
          ...cities.value,
          [e.targetGb]: { ...t, troops: round1(t.troops + e.amount) },
        }
        break
    }
    return { ok: true }
  }

  // ── 存档 / 读档（事件日志持久化到 localStorage）──

  const worldRefs: Record<string, Ref<unknown>> = {
    cities, currentDate, currentFaction, playerName, activeFactions, battles, relations,
    treasury, granary, lastEconomy, telegrams, turnCount, scenarioProgress,
    fastWorldDomestic, actionSpent, actionKeys, diplomacyRecords, turnSnapshots,
    milestonesUnlocked, goalResolutions, playerCaptures, playerVictories, playerMajorVictories,
    playerBloodyVictories, gameOver, eventLog, loadedPendingTurn,
  }
  const copy = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T
  function checkpoint(): Record<string, unknown> {
    const state = Object.fromEntries(Object.entries(worldRefs)
      .filter(([key]) => key !== 'eventLog').map(([key, ref]) => [key, ref.value]))
    // The old log is never mutated by replay or by an uncommitted batch.
    return { ...copy(state), eventLog: eventLog.value }
  }
  function restoreCheckpoint(state: Record<string, unknown>): void {
    for (const [key, value] of Object.entries(state)) worldRefs[key]!.value = value
  }
  let batchEvents: GameEvent[] | null = null
  /** 事务内首个被拒事件（含 reducer 嵌套 applyEvent，如势力存亡审计）；非空即整批作废。 */
  let batchFailure: string | null = null
  /** 同步事务内的提示：仅在提交成功后交给调用方展示；回滚即丢弃。null 表示不收集。 */
  let deferredNotices: ToastInput[] | null = null
  function recordEvent(e: GameEvent): void {
    if (batchEvents) batchEvents.push(e)
    else if (!isReplaying.value) eventLog.value.push(e)
  }
  /** reducer 内的提示出口：事务收集模式下延后，重放/普通批次下静默，其余立即弹出。 */
  function notice(t: ToastInput): void {
    if (deferredNotices) deferredNotices.push(t)
    else if (!isReplaying.value) useToast().push(t)
  }
  class TransactionAbort extends Error {}

  /**
   * 同步事务核心：checkpoint → 在 batch/isReplaying 保护下同步执行 fn → 全部成功才一次性追加日志。
   * - fn 内任何 applyEvent 被拒（包括 reducer 嵌套产生的事件）、抛错、混入 dateAdvance，或返回
   *   thenable（企图跨 await 持有可变事务），都整体回滚世界与日志。
   * - commit=false 为纯推演：执行后无条件回滚，只返回 fn 的计算结果（不落任何世界/日志）。
   * - 事务期间 isReplaying=true：不自动存档、不弹提示；deferNotices 时提示随结果返回。
   */
  function runTransaction<T>(fn: () => T, opts: { commit: boolean; deferNotices?: boolean }):
    TransactionResult<T> {
    if (batchEvents || isReplaying.value) return { ok: false, reason: '世界正在恢复或提交' }
    const before = checkpoint()
    const log = eventLog.value
    batchEvents = []
    batchFailure = null
    deferredNotices = opts.deferNotices ? [] : null
    isReplaying.value = true
    let committed = false
    try {
      const value = fn()
      if (value && typeof (value as { then?: unknown }).then === 'function') {
        // 提前吞掉异步结果的拒绝，避免未处理的 promise；事务本身已作废
        Promise.resolve(value).catch(() => {})
        return { ok: false, reason: '事务不能跨 await，未提交' }
      }
      if (batchFailure) return { ok: false, reason: batchFailure }
      if (!opts.commit) return { ok: true, value, events: [...batchEvents], notices: [...(deferredNotices ?? [])] }
      const events = batchEvents
      const notices = deferredNotices ?? []
      eventLog.value = [...log, ...events]
      committed = true
      return { ok: true, value, events: [...events], notices: [...notices] }
    } catch (error) {
      return { ok: false, reason: error instanceof TransactionAbort ? error.message
        : batchFailure ?? '事务执行异常，未提交', error }
    } finally {
      if (!committed) restoreCheckpoint(before)
      batchEvents = null
      batchFailure = null
      deferredNotices = null
      isReplaying.value = false
    }
  }

  /** Synchronous transaction; no await, animation, toast or storage side effects. */
  function applyEvents(events: GameEvent[]): { ok: boolean; reason?: string } {
    if (batchEvents || isReplaying.value) return { ok: false, reason: '世界正在恢复或提交' }
    if (events.some(e => !e || e.type === 'dateAdvance'))
      return { ok: false, reason: '日期推进不能混入行动事务' }
    let rejected: string | undefined
    const result = runTransaction(() => {
      for (const e of events) {
        const r = applyEvent(e)
        if (!r.ok) { rejected = r.reason; throw new TransactionAbort(r.reason ?? '事件被拒') }
      }
    }, { commit: true })
    if (result.ok) return { ok: true }
    if (rejected !== undefined || result.error instanceof TransactionAbort) return { ok: false, reason: rejected }
    return { ok: false, reason: result.error ? '行动事务无效，未提交' : result.reason }
  }

  /**
   * 同步回调事务：fn 内用 apply(e) 落事件（被拒即抛错、整批回滚），可随时读取事务内最新世界态。
   * 提交成功返回本批事件与延后提示；失败时世界态与 eventLog 与调用前完全一致。
   * 不允许 dateAdvance，不允许嵌套，不允许异步（返回 thenable 视为失败）。
   */
  function transact<T>(fn: (apply: (e: GameEvent) => void) => T, opts: { deferNotices?: boolean } = {}):
    TransactionResult<T> {
    return runTransaction(() => fn(transactionEmitter()), { commit: true, deferNotices: opts.deferNotices ?? true })
  }
  /**
   * 预演：在 live store 上同步执行 fn（受 batch/isReplaying 保护）并取回计算结果，随后无条件回滚。
   * 注意：这不是独立 draft——执行期间 live ref 会被临时改写再恢复，flush:'sync' 观察者可能看到
   * 中间态；现有 sync 观察者只盯 reloadToken/currentFaction（战斗事件不改它们），默认 pre/post
   * flush 的 UI watcher 只会在回滚后看到与之前相等的值。期间不自动存档、不弹提示、不写日志。
   */
  function simulate<T>(fn: (apply: (e: GameEvent) => void) => T): TransactionResult<T> {
    return runTransaction(() => fn(transactionEmitter()), { commit: false })
  }
  /** 为当前事务发放专属落地器：只认发放它的那一批，旧/晚到的落地器即使遇上新事务也拒绝。 */
  function transactionEmitter(): (e: GameEvent) => void {
    const owner = batchEvents
    return (e: GameEvent) => {
      if (!owner || batchEvents !== owner) throw new Error('事务已结束，拒绝晚到的事件')
      const r = applyEvent(e)
      if (!r.ok) throw new TransactionAbort(r.reason ?? `事件被拒：${e?.type}`)
    }
  }

  /** 读取所有存档槽位的摘要（供选择 UI 用） */
  function _readAllMeta(): Record<string, SaveMeta> {
    try {
      return JSON.parse(localStorage.getItem(META_KEY) || '{}')
    } catch {
      return {}
    }
  }

  function _updateMeta(slot: string, meta: SaveMeta): void {
    const all = _readAllMeta()
    all[slot] = meta
    localStorage.setItem(META_KEY, JSON.stringify(all))
  }

  /** 存档：当前事件日志 + 玩家身份序列化到指定槽位。返回是否成功。 */
  function save(slot: string, opts?: { label?: string; pendingTurn?: PendingTurnSnapshot | null }): boolean {
    const label = opts?.label || `存档 ${currentDate.value}`
    const data: SaveData = {
      version: 1,
      label,
      savedAt: Date.now(),
      playerName: playerName.value,
      currentFaction: currentFaction.value,
      eventLog: eventLog.value,
      telegrams: telegrams.value,
      turnCount: turnCount.value,
      diplomacyRecords: diplomacyRecords.value,
      fastWorldDomestic: fastWorldDomestic.value,
      pendingTurn: opts && 'pendingTurn' in opts
        ? opts.pendingTurn ?? null : pendingTurnProvider?.() ?? null,
    }
    try {
      localStorage.setItem(`${SAVE_PREFIX}${slot}`, JSON.stringify(data))
      _updateMeta(slot, {
        slot,
        label,
        savedAt: data.savedAt,
        playerName: playerName.value,
        currentDate: currentDate.value,
        eventCount: eventLog.value.length,
      })
      return true
    } catch {
      return false
    }
  }

  /** 读档：initWorld 重置基线 → 逐事件重放 → 恢复玩家身份。返回是否成功。 */
  function load(slot: string): boolean {
    const raw = localStorage.getItem(`${SAVE_PREFIX}${slot}`)
    if (!raw) return false
    const before = checkpoint()
    const wasReplaying = isReplaying.value
    try {
      const data: SaveData = JSON.parse(raw)
      if (!isSaveEnvelope(data)) return false

      isReplaying.value = true
      initWorld()
      for (const e of data.eventLog) {
        const r = applyEvent(e)
        // 老存档可能含坏事件（结构合法但 world 资源缺失，如城市被删除）；
        // 不 throw（避免单条坏事件挂掉整次读档），仅 warn 保留可观测性
        if (!r.ok) {
          // eslint-disable-next-line no-console
          console.warn(`[load] 事件 ${e.type} apply 失败: ${r.reason ?? '未知原因'}`)
        }
      }
      eventLog.value = copy(data.eventLog)
      telegrams.value = data.telegrams ?? []
      turnCount.value = data.turnCount ?? 0
      diplomacyRecords.value = data.diplomacyRecords ?? []
      fastWorldDomestic.value = data.fastWorldDomestic ?? true
      loadedPendingTurn.value = data.pendingTurn ?? null

      resetBattleRuntime()
      return true
    } catch {
      restoreCheckpoint(before)
      return false
    } finally {
      isReplaying.value = wasReplaying
    }
  }

  /**
   * 请求地图重绘收尾（读档后调用）。
   * load() 已独立完成重放并复位 isReplaying；地图 watcher 只负责重绘和动画重建。
   */
  function requestMapReload(): void {
    reloadToken.value++
  }

  /** 删除指定槽位的存档 */
  function deleteSave(slot: string): void {
    localStorage.removeItem(`${SAVE_PREFIX}${slot}`)
    const all = _readAllMeta()
    delete all[slot]
    localStorage.setItem(META_KEY, JSON.stringify(all))
  }

  /** 列出所有存档摘要（slot → meta） */
  function listSaves(): Record<string, SaveMeta> {
    return _readAllMeta()
  }

  /** 自动存档（写入 "auto" 槽，每次 dateAdvance 后触发） */
  function autoSave(): void {
    save(AUTO_SLOT, { label: `自动存档 ${currentDate.value}` })
  }

  // ── 电报（不进 eventLog，非世界态）──

  function pushTelegram(t: Omit<Telegram, 'id' | 'read'>): void {
    telegrams.value.push({
      ...t,
      id: `tg_${Date.now()}_${_tgSeq++}`,
      read: false,
    })
  }

  /** 标记某频道（势力代号或 'world'）所有电报已读 */
  function markChannelRead(channel: string): void {
    for (const t of telegrams.value) {
      if (!t.read) {
        if (channel === 'world') {
          if (t.channel === 'world') t.read = true
        } else {
          // direct 频道：匹配该势力的所有往来电报（它发的 / 玩家发给它的）
          if (t.channel === 'direct' && (t.from === channel || t.to === channel)) t.read = true
        }
      }
    }
  }

  /** 未读电报总数（供按钮角标） */
  const unreadCount = computed(() => telegrams.value.filter((t) => !t.read).length)

  /** 未读电报按频道分组（供面板列表角标） */
  const unreadByChannel = computed(() => {
    const m: Record<string, number> = {}
    for (const t of telegrams.value) {
      if (!t.read) {
        // world 公屏电报归到 'world' 频道；direct 按会话对方分组（玩家发出→to，对方发来→from）
        const key =
          t.channel === 'world' ? 'world' : t.from === 'PLAYER' ? t.to || 'PLAYER' : t.from
        m[key] = (m[key] ?? 0) + 1
      }
    }
    return m
  })

  // ── 外交协商记录（Phase2，电报孪生：不进 eventLog、不改世界态）──

  /**
   * 写入/更新一条协商记录（按 id upsert）。
   * id 由 useDiplomacyBus 生成（'diplo_'+时间戳）；进行中 session 每轮更新、
   * 收口/放弃时改 status 后再次 upsert 归档。
   */
  function upsertDiplomacyRecord(record: DiplomacyRecord): void {
    const i = diplomacyRecords.value.findIndex((r) => r.id === record.id)
    if (i >= 0) diplomacyRecords.value[i] = record
    else diplomacyRecords.value.push(record)
  }

  // ── 势力存亡审计（capture 后自动判定）──

  /**
   * 检查所有势力是否还拥有城市，无城则自动判死。
   * 在 capture 事件处理后调用，确保"打光最后一座城"立即触发灭亡。
   * 同时检测玩家灭亡 / 全敌灭亡，设置 gameOver 状态。
   */
  function auditFactionSurvival(): void {
    if (gameOver.value?.ended) return // 已终局，不再审计

    const playerFaction = currentFaction.value

    for (const f of activeFactions.value) {
      if (f === Owner.NEUTRAL) continue
      if (gameOver.value?.ended) break // 终局后跳出

      const hasCity = Object.values(cities.value).some((c) => c.owner === f)
      if (hasCity) continue

      // 势力覆灭：从存活列表移除
      applyEvent({ type: 'setFactionAlive', faction: f, alive: false })

      // 非 replay 时弹 toast（同步事务内延后到提交成功后由调用方展示）
      {
        const label = (OWNER_LABELS as Record<string, string>)[f] ?? f
        notice({
          icon: 'skull',
          tone: 'error',
          title: '势力覆灭',
          text: `${label} 已无寸土，彻底灭亡`,
        })
      }

      // 玩家覆灭 → 游戏结束
      if (f === playerFaction) {
        gameOver.value = {
          ended: true,
          winner: null,
          endedAt: currentDate.value,
          reason: 'playerDefeated',
        }
      }
    }

    // 检查是否所有敌人都灭亡（玩家胜利）
    if (playerFaction && !gameOver.value?.ended) {
      const enemiesAlive = activeFactions.value.filter(
        (x) => x !== playerFaction && x !== Owner.NEUTRAL,
      )
      if (enemiesAlive.length === 0) {
        gameOver.value = {
          ended: true,
          winner: playerFaction,
          endedAt: currentDate.value,
          reason: 'allEnemiesDefeated',
        }
        {
          const label = (OWNER_LABELS as Record<string, string>)[playerFaction] ?? playerFaction
          notice({
            icon: 'crown',
            tone: 'cinnabar',
            title: '天下一统',
            text: `${label} 扫平群雄，一统江山！`,
          })
        }
      }
    }
  }

  /** 重置游戏结束状态（读档 / 重开时调用） */
  function resetGameOver(): void {
    gameOver.value = null
  }

  return {
    cities,
    ownership,
    currentDate,
    currentFaction,
    playerName,
    activeFactions,
    battles,
    eventLog,
    myStats,
    getFactionStats,
    myMilitary,
    myDiplomacy,
    isReplaying,
    loadedPendingTurn,
    setPendingTurnProvider,
    reloadToken,
    myCities,
    cityOwner,
    isAlive,
    factionCities,
    factionTroops,
    factionMorale,
    getTreasury,
    getGranary,
    lastEconomy,
    focusTarget,
    requestFocus,
    telegramRequest,
    openTelegramTo,
    myBattles,
    initWorld,
    ensureWorld,
    selectFaction,
    setPlayer,
    applyEvent,
    applyEvents,
    transact,
    simulate,
    getSnapshot,
    save,
    load,
    deleteSave,
    listSaves,
    requestMapReload,
    pausedForPlayer,
    // 电报
    telegrams,
    turnCount,
    scenarioProgress,
    scenarioStatus,
    fastWorldDomestic,
    getActionPoints,
    checkAction,
    pushTelegram,
    markChannelRead,
    unreadCount,
    unreadByChannel,
    // 外交
    relations,
    relationBetween,
    diplomacyRecords,
    upsertDiplomacyRecord,
    // 战纪（成长轨迹，读档重放自动重建）
    turnSnapshots,
    milestonesUnlocked,
    goalResolutions,
    playerCaptures,
    playerVictories,
    playerMajorVictories,
    playerBloodyVictories,
    // 游戏结束
    gameOver,
    auditFactionSurvival,
    resetGameOver,
  }
})
