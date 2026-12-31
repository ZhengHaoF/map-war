/**
 * 烽火舆图 —— 游戏平衡参数统一配置
 *
 * 所有可调参数集中在此文件，按功能分组、中文注释。
 * 各模块（economy / battleFormula / aiContext 等）从此导入，不再本地定义。
 *
 * 调参指南：
 *   - 改完数字 → pnpm typecheck → pnpm --filter warlords-1931-web run dev 看效果
 *   - 每个常量都有注释说明"调大/调小的后果"
 *   - 不在此文件的参数均属视觉/动画常数，不应在此调
 */

// ═══════════════════════════════════════════════════════════
//  一、经济系统
// ═══════════════════════════════════════════════════════════

// ── 收入公式 ──

/** 每级城市规模贡献税饷（万银/回合）。调大 → 大城市更富 */
export const TAX_PER_CITY_LEVEL = 2

/** 每点工业贡献税饷（万银/回合）。调大 → 工业城经济碾压 */
export const TAX_PER_INDUSTRY = 0.3

/** 每点粮食产能贡献粮秣（万石/回合）。调大 → 农业省粮食充足 */
export const FOOD_PER_FOOD_POINT = 0.4

// ── 内政收益曲线（防“刷数字”：收益线性 → 凹曲线，堆高边际递减）──

/** 工业税全额段上限（点）。≤ 此值每点按 TAX_PER_INDUSTRY 全额，> 此值每点减半。
 *  种子基础工业 10（345 城）不受影响；玩家从 10 刷到 15 仍全额，之后回本周期翻倍。 */
export const TAX_INDUSTRY_LINEAR_CAP = 15

/** 工事收益曲线锚点（种子基准工事值，点）。≤ 此值保持线性（与旧公式一致），
 *  > 此值改 sqrt 凹曲线——种子 fort=20 的 351 城开局防御完全不变，
 *  玩家 fortify 从 20 往上堆时边际收益递减（甜点区在 40 左右）。 */
export const FORT_CURVE_SEED = 20

// ── 养兵消耗 ──

/** 每千兵每回合银饷（万银/k/回合）。调大 → 养兵更贵，小势力更难维持 */
export const UPKEEP_SILVER_PER_K = 0.5

/** 每千兵每回合粮秣（万石/k/回合）。调大 → 大兵团需更多产粮省支撑 */
export const UPKEEP_FOOD_PER_K = 0.3

// ── 内政动作成本（一次性）──

/** 征兵：每千兵银两（万银/k）。调大 → 暴兵更贵 */
export const RECRUIT_SILVER_PER_K = 2

/** 征兵：每千兵粮秣（万石/k）。调大 → 征兵需更多存粮 */
export const RECRUIT_FOOD_PER_K = 1

/** 建设（develop）：每点工业/粮食的银两（万银/点） */
export const DEVELOP_SILVER_PER_POINT = 1.5

/** 筑防（fortify）：每点工事的银两（万银/点） */
export const FORTIFY_SILVER_PER_POINT = 1

/** 整军（rally）：基础银两（万银/次），另有每点增量费 RALLY_SILVER_PER_POINT。调大 → 提振士气更贵 */
export const RALLY_SILVER_FLAT = 0.5

// ── 行军成本（远征消耗）──

/** 行军每公里每千兵耗银（万银/km/k）。调大 → 远征更贵，鼓励邻接作战 */
export const MARCH_SILVER_PER_KM_PER_K = 0.02

/** 行军每公里每千兵耗粮（万石/km/k）。调大 → 远征需更多粮食储备 */
export const MARCH_FOOD_PER_KM_PER_K = 0.015

// ── 远征战力衰减 ──

/** 远征战力衰减参考距离（km）。调大 → 远征惩罚更宽容 */
export const EXPEDITION_DECAY_REF_KM = 2000

/** 远征战力衰减下限。调大 → 远征军即使极远也保留更多战力 */
export const EXPEDITION_DECAY_FLOOR = 0.4

// ── 经济惩罚 ──

/** 欠饷时全军士气惩罚（每回合）。调大（更负）→ 破产惩罚更严厉 */
export const ARREAR_MORALE_PENALTY = -5

/** 缺粮时兵力损耗比例（每回合）。调大 → 断粮死更快 */
export const FAMINE_TROOP_LOSS_RATE = 0.02
/** New economic ticks: minimum loss per nonempty force pool, in k (100 soldiers).
 * Prevent integer rounding from making small garrisons immune to starvation. */
export const FAMINE_MIN_TROOP_LOSS_K = 0.1

/** 占领城市后，新占领城市的士气奖励。调大 → 占领后稳定控制更快 */
export const CAPTURE_MORALE_BONUS = 12

// ── 初始资金 ──

/** 初始银库 = 养兵银 × 此倍数。调大 → 开局更富，AI 侵略性更强 */
export const INIT_TREASURY_UPKEEP_MULTIPLIER = 8

/** 初始银库下限（万银）。防止无兵势力开局为零 */
export const INIT_TREASURY_FLOOR = 100

/** 初始粮仓 = 养兵粮 × 此倍数 */
export const INIT_GRANARY_UPKEEP_MULTIPLIER = 8

/** 初始粮仓下限（万石） */
export const INIT_GRANARY_FLOOR = 50

// ═══════════════════════════════════════════════════════════
//  二、战斗系统
// ═══════════════════════════════════════════════════════════

/** 战斗基础规则（原 BATTLE_RULES） */
export const BATTLE = {
  /** 每回合基准损耗率。调大 → 战斗更血腥、节奏更快 */
  baseRate: 0.08,

  /** 士气参考线（乘数 = 1.0）。士气高于此值 → 损耗低于基准 */
  moraleRef: 70,

  /** 士气乘数下限（士气满时）。调小 → 高士气优势更大 */
  moraleFactorFloor: 0.7,

  /** 士气乘数上限（士气归零时）。调大 → 溃兵死更快 */
  moraleFactorCeil: 1.6,

  /** 每损失 10% 兵力 → 士气惩罚 */
  moraleDamagePer10pct: 3,

  /** 工事满（100）时攻方损耗乘数上限。调大 → 坚城更难啃 */
  fortMaxFactor: 2.0,

  /** 守方地形对攻方的损耗加成（键为小写；公式层查找时会做 toLowerCase 归一） */
  terrainFactor: {
    mountain: 1.5,
    hill: 1.2,
    forest: 1.3,
    plain: 1.0,
  } as Record<string, number>,

  /** 兵力比钳制范围 [下限, 上限]。扩宽 → 极端兵力差更悬殊 */
  ratioClamp: [0.5, 3.0] as readonly [number, number],

  /**
   * 守方压力项系数 α（记作 α）：攻方损耗率 × (1 + α × min(attackerPressureCap, 守方有效战力 / 攻方有效战力))。
   * 守方有效战力 = 守军 × 工事系数，攻方有效战力 = 出兵力 × 远征衰减。
   * 0 = 关闭，回到“攻方损耗与守方规模无关”的旧公式（逐位一致）。
   * 调大 → 以卵击石更痛、硬啃重兵坚城被明显劝退；调小 → 堆兵强攻重新划算。
   * 对照组数据与选值理由见 docs/battle-attacker-pressure.md（同兵力+工事 20 约 ×1.18、3 倍守军触顶 ×1.45）。
   */
  attackerPressureFactor: 0.15,

  /** 守方压力比上限。调大 → 极端兵力劣势的额外代价还能更高；
   *  调小 → 攻方损耗更早封顶，重兵坚城的额外惩罚被压平成平台。 */
  attackerPressureCap: 3,

  /** 士气崩溃判定 */
  collapse: {
    enabled: true,
    /** 士气 ≤ 此值才可能触发崩溃 */
    threshold: 20,
    /** 阈值线上的基础崩溃概率。调大 → 溃败更频繁 */
    baseRate: 0.4,
  },

  /** AI 调味（战地记者）钳制 */
  flavor: {
    /** 突发减员 ≤ 该方基础减员的百分比。调大 → AI 调味更夸张 */
    shockCap: 0.5,
    /** 单条士气扰动 |delta| 上限。调大 → AI 士气事件更极端 */
    moraleCap: 20,
  },
}

/** 战斗趋势判断阈值。攻损/守损比超过此值判定占优。调大 → 趋势判定更迟钝 */
export const BATTLE_TREND_THRESHOLD = 1.2

// ── 单胜奖励与溃兵/威慑 ──

/** 攻方胜利：攻方来源城士气提振。调大 → 远征胜利连胜势头更强 */
export const BATTLE_VICTORY_MORALE_ATTACKER = 10

/** 守方胜利：守方城士气提振。调大 → 守城大捷防守更稳定（降自 5→2，防止 1k 守军靠反复击溃攻方无限回士气） */
export const BATTLE_VICTORY_MORALE_DEFENDER = 2

/** 攻方溃败：攻方来源城士气惩罚。调大（更负）→ 溃败代价更沉重 */
export const BATTLE_DEFEAT_MORALE_ATTACKER = -10

/** 威慑扩散：会战败方周边友城士气降低。调大（更负）→ 连锁震慑更强 */
export const BATTLE_DETERRENT_MORALE = -5

/** 威慑扩散辐射半径（公里）。调大 → 震慑覆盖更广周边城市 */
export const BATTLE_DETERRENT_RADIUS_KM = 150

/** 攻方溃败残部逃回率（比例 0-1）。调大 → 溃兵保留更多 */
export const BATTLE_ROUT_SURVIVOR_RATE = 0.4

// ═══════════════════════════════════════════════════════════
//  三、AI 上下文窗口
// ═══════════════════════════════════════════════════════════

/** 势力 AI 单次决策看到的历史事件条数。调大 → AI 更有远见，但 prompt 更长、成本更高 */
export const FACTION_AI_HISTORY_MAX = 20

/** 势力 AI 看到的与玩家电报往来条数 */
export const FACTION_AI_TELEGRAM_WINDOW = 6

/** 世界 AI（批量小势力）看到的历史事件条数 */
export const MINOR_AI_HISTORY_MAX = 20

/** P4 世界结算总结的事件条数上限 */
export const SETTLE_CONTEXT_MAX_EVENTS = 50

/** P4 世界公屏电报条数 */
export const SETTLE_WORLD_TELEGRAM_WINDOW = 8

// ═══════════════════════════════════════════════════════════
//  三·五、规则 AI（次要势力零 LLM 兜底，2026-09-06 落地）
// ═══════════════════════════════════════════════════════════
// 背景：次要势力原本全部交给世界 AI 批量（一次 LLM），在"保守为上"引导 + 无邻接
// 信息下普遍按兵不动。规则 AI（utils/ruleAi.ts，attackScore 启发式 + 野心扰动）
// 接管"无关且体量小"的势力，确定性产出指令，零 LLM 成本让世界自己转起来。

/** 规则 AI 总开关。false → 回退原世界 AI 批量 LLM 路径 */
export const RULE_AI_ENABLED = true

/** 规则池势力总兵力上限（k）。超过的无关势力（如 KMT/NEA/SCC 等大国）仍走世界 AI 批量 LLM */
export const RULE_AI_MAX_TROOPS_K = 120

/** 规则池势力城数上限 */
export const RULE_AI_MAX_CITIES = 40

/** 规则池每回合新开战上限。调大 → 世界战争更频繁，但战斗裁决叙事 LLM 调用增多 */
export const RULE_AI_MAX_NEW_BATTLES_PER_TURN = 1

/** 全局活跃战斗数达到此值时规则池不再开新战（防世界群架 + 裁决成本失控） */
export const RULE_AI_MAX_ACTIVE_BATTLES = 3

/** 规则池每回合指令总量上限（演出与 eventLog 克制；battle 占 1 条） */
export const RULE_AI_MAX_ORDERS_PER_TURN = 3

/** 规则 AI 单次征兵上限（k） */
export const RULE_AI_RECRUIT_CAP_K = 15

/** 规则 AI 单次建设 / 筑防点数 */
export const RULE_AI_DEVELOP_AMOUNT = 8
export const RULE_AI_FORTIFY_AMOUNT = 8

/** 规则 AI 内政动作的银库 / 粮仓保留底数（万）。低于此值不征兵/建设/筑防 */
export const RULE_AI_TREASURY_RESERVE = 15
export const RULE_AI_GRANARY_RESERVE = 6

/**
 * 模型失败时的规则兜底开关（2026-09-13 修订 docs/ai-fallback-and-load-boundary.md 的"不新增规则型敌方 AI"）。
 * true → 模型请求失败 / 超时 / 回复不可解析 / 结果缺失时，用规则 AI 补发少量指令，让世界继续运转；
 * false → 回到旧行为（该势力本回合不出手，只记 AI 降级）。
 * 范围极窄：模型正常返回（含合法空计划）时完全不介入，仍由模型决策。
 */
export const LLM_FAILURE_RULE_FALLBACK = true


// ═══════════════════════════════════════════════════════════
//  四、历史叙事截断
// ═══════════════════════════════════════════════════════════

/** P4 结算叙事截断（字符数）。调大 → 上下文更完整，但 token 消耗更高 */
export const SETTLE_NARRATIVE_SNIPPET = 80

/** 玩家输入截断（字符数） */
export const PLAYER_INPUT_SNIPPET = 40

/** AI 回复截断（字符数） */
export const AI_REPLY_SNIPPET = 60

// ═══════════════════════════════════════════════════════════
//  五、世界规则
// ═══════════════════════════════════════════════════════════

/** 士气范围 */
export const MORALE_MIN = 0
export const MORALE_MAX = 100

/** 城市初始 / 默认士气（种子数据未提供时回退） */
export const DEFAULT_MORALE = 70

/**
 * 停战协定冷却期（日）。停战协定自签署日起 90 日内双方不得开战。
 * 调大 → 和平更持久但局面更僵；调小 → 停战易被撕毁。
 */
export const TRUCE_DAYS = 90

// ═══════════════════════════════════════════════════════════
//  六、城市属性上限 & 战斗杂项
// ═══════════════════════════════════════════════════════════

/** 工业上限 */
export const CITY_CAP_INDUSTRY = 100
/** 粮食上限 */
export const CITY_CAP_FOOD = 100
/** 工事上限 */
export const CITY_CAP_FORT = 100
/** 城市规模上限 */
export const CITY_CAP_LEVEL = 99

/**
 * 每回合战斗最低损耗（k），0.1k 粒度（对齐 FAMINE_MIN_TROOP_LOSS_K），确保不出现零伤亡回合，
 * 又不会让 1k 下限吞掉工事/小守军的差异（见 docs/battle-rounding-experiment.md）。
 */
export const BATTLE_MIN_ATTRITION_PER_ROUND = 0.1

/** 和谈中赔款金额硬上限（万银） */
export const PEACE_INDEMNITY_CAP = 500

/** 事件历史构建默认值（软上限，buildEventHistory 使用） */
export const EVENT_HISTORY_MAX_EVENTS = 30
export const EVENT_HISTORY_MAX_TURNS = 2
export const EVENT_HISTORY_MAX_CHARS = 1200

// ═══════════════════════════════════════════════════════════
//  七、基础设施
// ═══════════════════════════════════════════════════════════

/** LLM 调用重试退避基础间隔（ms）。重试退避 = 此值 × 尝试次数 */
export const LLM_RETRY_BASE_MS = 1000

/** LLM 调用最大重试次数 */
export const LLM_MAX_RETRIES = 3

/** Shared world-turn AI cutoff, measured from the start of P3. Local effects finish normally. */
export const WORLD_AI_DEADLINE_MS = 180_000
/** Per-attempt fetch + response-body timeout; retries still share the above cutoff. */
export const WORLD_AI_ATTEMPT_TIMEOUT_MS = 90_000

/** 每回合 AI 可发送给玩家的最大电报数 */
export const AI_TELEGRAMS_PER_TURN = 2

// ═══════════════════════════════════════════════════════════
//  八、事件数值钳制（信任边界严格钳 + reducer 宽松兜底）
// ═══════════════════════════════════════════════════════════
// 两层防线：
// - FREE_CAP_*：自由行动（freeAction）信任边界上的严格钳制，只影响新事件，老存档零影响；
// - REDUCER_CAP_*：applyEvent 入口的宽松兜底，任何来源的超限值都收敛（确定性、replay 安全）。

// ── 自由行动（freeAction）边界钳制 ──

/** 自由行动单次征兵上限（k）。调大 → 叙事征兵更猛，但绕过正规征兵管线的空间更大 */
export const FREE_CAP_PRODUCE = 20

/** 自由行动单次建设/筑防上限（点）。对齐 prompt“建议 5-20” */
export const FREE_CAP_CITY_STAT = 20

/** 自由行动单次正向士气上限（点）。对齐 flavor.moraleCap */
export const FREE_CAP_MORALE_POS = 20

/** 自由行动单次负向士气上限（点）。宣传/谣言类对敌城打击，幅度刻意小于正向整军 */
export const FREE_CAP_MORALE_NEG = 10

/** 自由行动单次负向城市属性上限（点）。破坏类（谍报/焚毁）幅度刻意小于正向建设 */
export const FREE_CAP_CITY_STAT_NEG = 10

/** 自由行动单次银库变更上限（万银）。对齐 prompt“建议 -50~+50” */
export const FREE_CAP_TREASURY = 50

/** 自由行动单次粮仓变更上限（万石） */
export const FREE_CAP_GRANARY = 50

// ── reducer 兜底钳制（applyEvent 入口，任何来源的最终防线）──

/** 单次银库变更兜底（万银）。对齐 PEACE_INDEMNITY_CAP（现有最大合法单笔） */
export const REDUCER_CAP_TREASURY = 500

/** 单次粮仓变更兜底（万石） */
export const REDUCER_CAP_GRANARY = 500

/** 单次征兵（produce）兜底上限（k）。军援/征兵单笔超出必是 AI 抽风 */
export const REDUCER_CAP_PRODUCE = 100

/** 单次城市属性增减（cityStatChange）兜底（点）。正常建设建议 5-20，此值只挡离谱 */
export const REDUCER_CAP_CITY_STAT = 100

/** 单次士气增减（moraleChange）兜底（点）。胜利奖励 ±10/调味 ±20 均不受影响 */
export const REDUCER_CAP_MORALE = 50

// ── rally（整军）计费 ──

/** rally 每点士气增量的银两（万银/点）。调大 → 刷士气更贵，防“0.5 万银拉满士气” */
export const RALLY_SILVER_PER_POINT = 0.2

// 九、回合行动预算（玩家与势力 AI 共用；查询、聊天、战斗自动结算不计费）
export const ACTION_POINTS_PER_TURN = 6
export const FREE_ACTION_EFFECT_LIMIT = 3
export const COVERT_ACTION_SILVER_COST = 10
/** Explicit game sea lanes cost twice the corresponding sailing distance. */
export const SEA_ROUTE_COST_MULTIPLIER = 2
/** Keep strategic target context bounded, independently of the number of owned cities. */
export const CAMPAIGN_AI_TARGET_LIMIT = 16
/** Bound prompt sampling work, not player legality or the complete campaign UI. */
export const CAMPAIGN_AI_SOURCE_LIMIT = 16
/** Lightweight logistics: connected to a ready regional hub or a level-3+ city. */
export const SUPPLY_BASE_MIN_LEVEL = 3
export const UNSUPPLIED_BATTLE_FACTOR = 0.8
/** New captures yield only half their taxes/food during the next two economic ticks. */
export const OCCUPATION_CONSOLIDATION_TURNS = 2
export const OCCUPATION_YIELD_FACTOR = 0.5

// ═══════════════════════════════════════════════════════════
//  十、势力中期目标（期限 + 奖惩）
// ═══════════════════════════════════════════════════════════
// 全势力（玩家与 AI）各有一条三步中期目标链（见 data/factionGoals.ts）。
// 结算只在「世界日期推进」的 tick 阶段由 kernel 判定一次，奖惩经 applyEvent 落 eventLog，
// 结果写入 goalResolved 事件与快照 goalResolutions；读档重放只重放事件、不重新判定（幂等）。

/** 中期目标默认期限（自开局起算的回合数）。当前回合 > deadlineTurn 仍未完成即过期。 */
export const GOAL_DEADLINE_TURNS = 20

/** 达成中期目标：奖励银库（万银）。调大 → 完成目标更划算 */
export const GOAL_REWARD_TREASURY = 120

/** 达成中期目标：首都士气 +（点）。调大 → 奖励更提振军心 */
export const GOAL_REWARD_CAPITAL_MORALE = 8

/** 错失中期目标：惩罚银库（万银，从银库扣除）。调大 → 逾期代价更沉重 */
export const GOAL_PENALTY_TREASURY = 60

/**
 * 错失中期目标：首都士气 -（点）。
 * 惩罚只施加于首都（不逐城扩散）：一回合内多家势力同时逾期时，逐城 moraleChange
 * 会让 eventLog 膨胀数百条、拖慢重放；单一首都能保持事件日志简洁可解释。
 */
export const GOAL_PENALTY_MORALE = 6
