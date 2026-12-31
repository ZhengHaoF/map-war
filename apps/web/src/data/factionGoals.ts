/**
 * 全势力中期战略目标（只读目录）——1931 年各势力历史处境下的三步目标。
 *
 * 纯数据，不判定、不写状态：实时进度由 `@/utils/factionGoals` 的
 * `evaluateFactionGoals` 基于当前城市表派生。与 SCC 专属的
 * `SOUTHWEST_SCENARIO`（西南战役，昭通支点连续守城）相互独立、互不替代。
 *
 * 目标参数按 kind 区分（同一接口里以可选字段承载，判定端按 kind 取用）：
 * - `holdCity`：`gb`（保有该城）
 * - `holdAnyCity`：`gbs`（保有任一）
 * - 其余数值 kind：`target`（下限阈值）
 *
 * 全部 gb 均取自 `chinaCities.seed.json` 的真实编码（由
 * `factionGoals.spec.ts` 对照 `useGameStore().cities` 逐一校验存在）。
 *
 * 期限与奖惩（W2a）：每条目标链带 `deadlineTurn`（自开局起算的回合数）与
 * `reward` / `penalty`。缺省值来自 `data/gameConfig.ts` 的「十、势力中期目标」段，
 * 个别势力可在自己的定义里覆盖（如小势力期限更长）。
 */
import { Owner } from '@/data/owners'
import {
  GOAL_DEADLINE_TURNS,
  GOAL_REWARD_TREASURY,
  GOAL_REWARD_CAPITAL_MORALE,
  GOAL_PENALTY_TREASURY,
  GOAL_PENALTY_MORALE,
} from '@/data/gameConfig'

export type FactionGoalStepKind =
  | 'holdCity'
  | 'holdAnyCity'
  | 'totalTroops'
  | 'avgMorale'
  | 'cityCount'
  | 'totalIndustry'
  | 'treasury'
  | 'suppliedCities'

export interface FactionGoalStep {
  id: string
  label: string
  description: string
  kind: FactionGoalStepKind
  /** kind === 'holdCity' 时的城市 gb */
  gb?: string
  /** kind === 'holdAnyCity' 时的候选城市 gb 列表（保有任一即可） */
  gbs?: readonly string[]
  /** 数值 kind（totalTroops / avgMorale / cityCount / totalIndustry / treasury / suppliedCities）的阈值 */
  target?: number
}

/** 目标奖惩数额：treasury 单位万银（正数），morale 单位点（正数，施加于首都） */
export interface FactionGoalTerms {
  treasury?: number
  morale?: number
}

export interface FactionGoalDef {
  faction: Owner
  title: string
  subtitle: string
  steps: FactionGoalStep[]
  /** 期限（自开局起算的回合数）；缺省用 gameConfig.GOAL_DEADLINE_TURNS */
  deadlineTurn?: number
  /** 达成奖励；缺省用 gameConfig 默认奖惩（treasury 万银、morale 首都士气） */
  reward?: Readonly<FactionGoalTerms>
  /** 错失惩罚；缺省用 gameConfig 默认奖惩（treasury 万银、morale 首都士气） */
  penalty?: Readonly<FactionGoalTerms>
}

/** 默认奖惩（集中取自 gameConfig；各势力可覆盖个别字段） */
export const DEFAULT_FACTION_GOAL_REWARD: Readonly<Required<FactionGoalTerms>> = {
  treasury: GOAL_REWARD_TREASURY,
  morale: GOAL_REWARD_CAPITAL_MORALE,
}
export const DEFAULT_FACTION_GOAL_PENALTY: Readonly<Required<FactionGoalTerms>> = {
  treasury: GOAL_PENALTY_TREASURY,
  morale: GOAL_PENALTY_MORALE,
}

/** 某势力目标链的稳定 id（一势力仅一条中期目标链）：`${faction}-midterm` */
export function factionGoalId(faction: Owner): string {
  return `${faction}-midterm`
}

/** 结算记录键：`${faction}:${goalId}`（按目标粒度记录，未来一势力多目标时无需迁移） */
export function goalResolutionKey(faction: Owner, goalId: string): string {
  return `${faction}:${goalId}`
}

/** 目标定义的生效期限（回退 gameConfig 缺省值） */
export function goalDeadlineOf(def: FactionGoalDef): number {
  return def.deadlineTurn ?? GOAL_DEADLINE_TURNS
}

/** 目标定义的生效奖励（缺省字段逐个回退 gameConfig 缺省值） */
export function goalRewardOf(def: FactionGoalDef): Required<FactionGoalTerms> {
  return {
    treasury: def.reward?.treasury ?? GOAL_REWARD_TREASURY,
    morale: def.reward?.morale ?? GOAL_REWARD_CAPITAL_MORALE,
  }
}

/** 目标定义的生效惩罚（缺省字段逐个回退 gameConfig 缺省值） */
export function goalPenaltyOf(def: FactionGoalDef): Required<FactionGoalTerms> {
  return {
    treasury: def.penalty?.treasury ?? GOAL_PENALTY_TREASURY,
    morale: def.penalty?.morale ?? GOAL_PENALTY_MORALE,
  }
}

/**
 * 十二个可玩势力的中期目标（NEUTRAL 中立无专属目标，不入表）。
 * 阈值以 1931 开局种子为参照：第一步多为守成根基，后两步为中期进取，
 * 避免开局即完成、也不设遥不可及的天花板。
 */
export const FACTION_GOALS: Partial<Record<Owner, FactionGoalDef>> = {
  [Owner.KMT]: {
    faction: Owner.KMT,
    title: '巩固首都 · 统一全国',
    subtitle: '攘外安内——先固南京，再扩版图、充盈国库',
    deadlineTurn: 20,
    reward: DEFAULT_FACTION_GOAL_REWARD,
    penalty: DEFAULT_FACTION_GOAL_PENALTY,
    steps: [
      {
        id: 'kmt-hold-nanjing',
        label: '巩固首都南京',
        description: '宁粤分裂初愈，首都南京是国民政府正统所在，须牢牢握在手中。',
        kind: 'holdCity',
        gb: '156320100',
      },
      {
        id: 'kmt-city-count',
        label: '版图扩至二百余城',
        description: '中原大战刚平，中央军须向华北、西南的真空地带推进，名义统一落到实处。',
        kind: 'cityCount',
        target: 205,
      },
      {
        id: 'kmt-treasury',
        label: '国库充盈',
        description: '关税与盐税是中央的命脉，银库充盈才能养得起扩军与对日备战。',
        kind: 'treasury',
        target: 8500,
      },
    ],
  },
  [Owner.CCP]: {
    faction: Owner.CCP,
    title: '星火燎原 · 赣南为根',
    subtitle: '第三次围剿在即——守住赣南苏区，扩军并向湘闽边区突围',
    deadlineTurn: 24,
    reward: DEFAULT_FACTION_GOAL_REWARD,
    penalty: DEFAULT_FACTION_GOAL_PENALTY,
    steps: [
      {
        id: 'ccp-hold-ganzhou',
        label: '守住赣南苏区',
        description: '瑞金在赣州近畔，赣南山区是根据地的根基，围剿之下最先要守住这里。',
        kind: 'holdCity',
        gb: '156360700',
      },
      {
        id: 'ccp-total-troops',
        label: '扩编红军',
        description: '红军以弱对强，唯有把根据地的人力变成枪杆，才能在围剿中站稳脚跟。',
        kind: 'totalTroops',
        target: 65,
      },
      {
        id: 'ccp-hold-hunan-fujian',
        label: '开辟湘赣闽边区',
        description: '向湘南、闽西发展游击区，跳出江西一省的围困，寻找更广阔的回旋空间。',
        kind: 'holdAnyCity',
        gbs: ['156430100', '156350100'],
      },
    ],
  },
  [Owner.JPN]: {
    faction: Owner.JPN,
    title: '南满为先 · 满洲门户',
    subtitle: '关东军盘踞南满——先握大连航路，再图沈阳兵工厂与满洲全境',
    deadlineTurn: 20,
    reward: DEFAULT_FACTION_GOAL_REWARD,
    penalty: DEFAULT_FACTION_GOAL_PENALTY,
    steps: [
      {
        id: 'jpn-hold-dalian',
        label: '经营关东州门户',
        description: '大连是关东州的海港门户，续航与驻军的补给都从这里上岸，不可有失。',
        kind: 'holdCity',
        gb: '156210200',
      },
      {
        id: 'jpn-hold-shenyang',
        label: '夺取沈阳',
        description: '沈阳兵工厂与东北军司令部是满洲的工业与军事心脏，是南满铁路事件的必然目标。',
        kind: 'holdCity',
        gb: '156210100',
      },
      {
        id: 'jpn-city-count',
        label: '控制满洲要地',
        description: '从辽东半岛向北推进，把长春乃至全满的铁路沿线要地连成一片控制区。',
        kind: 'cityCount',
        target: 12,
      },
    ],
  },
  [Owner.NEA]: {
    faction: Owner.NEA,
    title: '保境安民 · 东北防务',
    subtitle: '少帅坐镇沈阳——守住兵工厂、扩充军工并整军备战',
    deadlineTurn: 22,
    reward: DEFAULT_FACTION_GOAL_REWARD,
    penalty: DEFAULT_FACTION_GOAL_PENALTY,
    steps: [
      {
        id: 'nea-hold-shenyang',
        label: '守住沈阳兵工厂',
        description: '亚洲最大的沈阳兵工厂是东北军的家底，帅府所在，绝不能轻易丢弃。',
        kind: 'holdCity',
        gb: '156210100',
      },
      {
        id: 'nea-total-industry',
        label: '扩充军工产能',
        description: '依托沈阳、长春的军工基础继续扩产，枪炮自给才有与关东军周旋的底气。',
        kind: 'totalIndustry',
        target: 520,
      },
      {
        id: 'nea-avg-morale',
        label: '整军提振士气',
        description: '三十万大军却士气参差，整顿军纪、振奋士气是抵抗还是撤退的前提。',
        kind: 'avgMorale',
        target: 55,
      },
    ],
  },
  [Owner.SHX]: {
    faction: Owner.SHX,
    title: '持重守成 · 晋地为本',
    subtitle: '阎锡山经营山西二十年——坐镇太原、晋阳实业，并争河北陕西门户',
    deadlineTurn: 22,
    reward: DEFAULT_FACTION_GOAL_REWARD,
    penalty: DEFAULT_FACTION_GOAL_PENALTY,
    steps: [
      {
        id: 'shx-hold-taiyuan',
        label: '坐镇太原',
        description: '太原是晋系的大本营与军火、财政中心，山西基业系于此地。',
        kind: 'holdCity',
        gb: '156140100',
      },
      {
        id: 'shx-total-industry',
        label: '晋阳实业',
        description: '阎锡山以实业立本，扩充山西的工业与军工产能，才能在两大强邻之间持重守成。',
        kind: 'totalIndustry',
        target: 180,
      },
      {
        id: 'shx-hold-flank',
        label: '争冀陕门户',
        description: '东出河北、西控陕西，拿下石家庄或西安中的一处，为山西争一道缓冲屏障。',
        kind: 'holdAnyCity',
        gbs: ['156130100', '156610100'],
      },
    ],
  },
  [Owner.GXC]: {
    faction: Owner.GXC,
    title: '桂军精锐 · 志在天下',
    subtitle: '李白治桂——立足南宁、精养劲旅，再谋广州或长沙这一中原门户',
    deadlineTurn: 22,
    reward: DEFAULT_FACTION_GOAL_REWARD,
    penalty: DEFAULT_FACTION_GOAL_PENALTY,
    steps: [
      {
        id: 'gxc-hold-nanning',
        label: '立足南宁',
        description: '南宁是桂系的大本营，李宗仁、白崇禧的班底与军校都系于此地。',
        kind: 'holdCity',
        gb: '156450100',
      },
      {
        id: 'gxc-avg-morale',
        label: '精养劲旅',
        description: '桂军以小博大、天下闻名，靠的就是远高于各军的士气与军纪，须保持这份锐气。',
        kind: 'avgMorale',
        target: 80,
      },
      {
        id: 'gxc-hold-gateway',
        label: '北图天下门户',
        description: '偏安广西非长久之计，进取广州或长沙其一，方有再次北伐的出发阵地。',
        kind: 'holdAnyCity',
        gbs: ['156440100', '156430100'],
      },
    ],
  },
  [Owner.SCC]: {
    faction: Owner.SCC,
    title: '天府之国 · 先统巴蜀',
    subtitle: '川军派系林立——先底定成都，经宜宾东进重庆，并连通全川补给',
    deadlineTurn: 24,
    reward: DEFAULT_FACTION_GOAL_REWARD,
    penalty: DEFAULT_FACTION_GOAL_PENALTY,
    steps: [
      {
        id: 'scc-hold-chengdu',
        label: '底定成都',
        description: '成都为四川首府，谁握成都谁握川军的正统与粮秣，整合四川自此开始。',
        kind: 'holdCity',
        gb: '156510100',
      },
      {
        id: 'scc-hold-chongqing',
        label: '东下重庆',
        description: '沿宜宾、泸州顺江东下夺取重庆，巴蜀一体才算真正整合，天府粮仓尽归一统。',
        kind: 'holdCity',
        gb: '156500000',
      },
      {
        id: 'scc-supplied-cities',
        label: '全川补给通畅',
        description: '川军防区割据、补给各自为政，先让二十四座城池连通中心补给线，沿江走廊方能互为犄角。',
        kind: 'suppliedCities',
        target: 24,
      },
    ],
  },
  [Owner.MA]: {
    faction: Owner.MA,
    title: '马刀所向 · 西北纵横',
    subtitle: '马家军纵横甘宁青——根本西宁、联通甘宁要地，再壮大骑兵',
    deadlineTurn: 24,
    reward: DEFAULT_FACTION_GOAL_REWARD,
    penalty: DEFAULT_FACTION_GOAL_PENALTY,
    steps: [
      {
        id: 'ma-hold-xining',
        label: '根本西宁',
        description: '西宁是马步芳的根本、青海的枢纽，马家军的骑兵与牧场都仰赖这里。',
        kind: 'holdCity',
        gb: '156630100',
      },
      {
        id: 'ma-hold-gansu-ningxia',
        label: '争陕新门户',
        description: '东窥关中西安、西望河西通迪化，夺取其中一处才能把甘宁青化为纵横西北的跳板。',
        kind: 'holdAnyCity',
        gbs: ['156610100', '156650100'],
      },
      {
        id: 'ma-total-troops',
        label: '壮大骑兵',
        description: '马家军的本钱是机动骑兵，招募扩充才能在高原戈壁上保持威慑。',
        kind: 'totalTroops',
        target: 75,
      },
    ],
  },
  [Owner.XJ]: {
    faction: Owner.XJ,
    title: '西域守成 · 迪化为枢',
    subtitle: '新疆地广人稀、防务空虚——坐镇迪化，巩固南北疆并安抚边防士气',
    deadlineTurn: 24,
    reward: DEFAULT_FACTION_GOAL_REWARD,
    penalty: DEFAULT_FACTION_GOAL_PENALTY,
    steps: [
      {
        id: 'xj-hold-urumqi',
        label: '坐镇迪化',
        description: '乌鲁木齐（迪化）是全疆的行政与军事中心，省军与督办公署都系于此。',
        kind: 'holdCity',
        gb: '156650100',
      },
      {
        id: 'xj-city-count',
        label: '巩固南北疆',
        description: '天山南北、塔里木盆地边缘的城池须连成一片，六分之一的国土才不至散落。',
        kind: 'cityCount',
        target: 31,
      },
      {
        id: 'xj-avg-morale',
        label: '安抚边防士气',
        description: '省军不足两万且士气低落，先把边防军的士气稳住，方能应对三区与边境的暗流。',
        kind: 'avgMorale',
        target: 45,
      },
    ],
  },
  [Owner.TIB]: {
    faction: Owner.TIB,
    title: '凭险自守 · 雪域为屏',
    subtitle: '西藏政教合一、凭天险自守——守住拉萨，向康区进取并整饬藏军',
    deadlineTurn: 24,
    reward: DEFAULT_FACTION_GOAL_REWARD,
    penalty: DEFAULT_FACTION_GOAL_PENALTY,
    steps: [
      {
        id: 'tib-hold-lhasa',
        label: '守住拉萨',
        description: '拉萨是噶厦的政教中心，雪域高原的号令都从这里发出。',
        kind: 'holdCity',
        gb: '156540100',
      },
      {
        id: 'tib-city-count',
        label: '稳固康区边防',
        description: '东境的昌都、康区是与川军争夺的缓冲带，多握几座边城才有谈判与防务的纵深。',
        kind: 'cityCount',
        target: 9,
      },
      {
        id: 'tib-avg-morale',
        label: '整饬藏军',
        description: '藏军凭天险而守，但装备与士气都须整饬，才能应对东境与南境的双重压力。',
        kind: 'avgMorale',
        target: 60,
      },
    ],
  },
  [Owner.YUN]: {
    faction: Owner.YUN,
    title: '滇越为屏 · 金沙江防线',
    subtitle: '龙云南镇——坐镇昆明、守住昭通北门，并让全滇补给通畅',
    deadlineTurn: 24,
    reward: DEFAULT_FACTION_GOAL_REWARD,
    penalty: DEFAULT_FACTION_GOAL_PENALTY,
    steps: [
      {
        id: 'yun-hold-kunming',
        label: '坐镇昆明',
        description: '昆明是滇军的大本营，滇越铁路的商贸与军火都经此调度。',
        kind: 'holdCity',
        gb: '156530100',
      },
      {
        id: 'yun-hold-zhaotong',
        label: '北图宜宾贵阳',
        description: '昭通仅是前哨，北渡金沙江夺取宜宾或东进贵阳，方能为滇军争出西南战略纵深。',
        kind: 'holdAnyCity',
        gbs: ['156511500', '156520100'],
      },
      {
        id: 'yun-supplied-cities',
        label: '全滇补给通畅',
        description: '云南山路崎岖，让十八座城池连通昆明补给中心，金沙江沿线才能互为犄角。',
        kind: 'suppliedCities',
        target: 18,
      },
    ],
  },
  [Owner.GUI]: {
    faction: Owner.GUI,
    title: '黔中自保 · 整军经武',
    subtitle: '黔军粮饷两缺——守住贵阳、扩充兵员并整饬士气，稳住西南咽喉',
    deadlineTurn: 24,
    reward: DEFAULT_FACTION_GOAL_REWARD,
    penalty: DEFAULT_FACTION_GOAL_PENALTY,
    steps: [
      {
        id: 'gui-hold-guiyang',
        label: '守住贵阳',
        description: '贵阳是黔军的指挥中枢与西南交通的咽喉，失之则全省无所依附。',
        kind: 'holdCity',
        gb: '156520100',
      },
      {
        id: 'gui-total-troops',
        label: '扩充黔军',
        description: '黔军合计不过两万，山地贫瘠又缺饷，先把兵员补足才有自保的本钱。',
        kind: 'totalTroops',
        target: 32,
      },
      {
        id: 'gui-avg-morale',
        label: '整饬士气',
        description: '军饷匮乏使黔军士气低落，整军抚恤、重振士气是当务之急。',
        kind: 'avgMorale',
        target: 52,
      },
    ],
  },
}

/** `FACTION_GOALS` 的别名导出，兼容按 Def 命名的引用习惯。 */
export const FACTION_GOAL_DEFS: Partial<Record<Owner, FactionGoalDef>> = FACTION_GOALS

/** 按势力取中期战略目标；NEUTRAL 或未入表的势力返回 undefined。 */
export function getFactionGoalDef(faction: Owner): FactionGoalDef | undefined {
  return FACTION_GOALS[faction]
}

/** 按 goalId 反查目标标题（事件文案用）；兼容直接传势力代码；未知 goalId 返回 undefined */
export function getFactionGoalTitleByGoalId(goalId: string): string | undefined {
  for (const def of Object.values(FACTION_GOALS)) {
    if (def && (factionGoalId(def.faction) === goalId || def.faction === (goalId as Owner))) {
      return def.title
    }
  }
  return undefined
}
