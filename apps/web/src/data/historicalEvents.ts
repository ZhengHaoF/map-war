/**
 * 1931-04 ~ 1933-05 时局电讯 —— 史料底色的历史公报/电报条目。
 *
 * 定位：纯数据 + 纯函数，不改世界态、不进 eventLog；仅作「时局」面板的编年陈列，
 * 让玩家在推演之余看到真实历史的时间轴（九一八、一·二八、伪满登场等）。
 *
 * 约定：
 * - date 为 ISO 'YYYY-MM-DD'，按真实史事日期（月/日）落位；开局日期 1931-04-01。
 * - tag 四类：政局 / 战事 / 民生 / 外交。
 * - factions 标注相关势力（Owner），供面板按当前势力做「与我有关」的高亮。
 * - cityGb 对齐 chinaCities.seed.json 的 gb 编码（史料旧地名 → 今地名城市，
 *   如 瑞金 → 赣州 156360700，与 OWNER_CAPITAL_ALIASES 一致）。
 */

import { Owner } from '@/data/owners'

export type HistoricalEventTag = '政局' | '战事' | '民生' | '外交'

export interface HistoricalEvent {
  id: string
  /** ISO 日期 'YYYY-MM-DD' */
  date: string
  title: string
  summary: string
  tag: HistoricalEventTag
  /** 相关势力（面板据此对玩家势力高亮） */
  factions?: Owner[]
  /** 事发城市 gb（存在时面板支持点击定位） */
  cityGb?: string
}

export const HISTORICAL_EVENTS: readonly HistoricalEvent[] = [
  {
    id: '1931-04-15-yuefan',
    date: '1931-04-15',
    title: '粤方通电反蒋，宁粤裂痕骤显',
    summary:
      '胡汉民被扣汤山未释，粤籍中委群起南下。广州方面通电指斥中央独断，党国「统一」不过纸面；西南各省观望，中央军力被牵制于内争，华北空虚之象已成。',
    tag: '政局',
    factions: [Owner.KMT, Owner.GXC],
    cityGb: '156440100',
  },
  {
    id: '1931-05-05-national-assembly',
    date: '1931-05-05',
    title: '南京国民会议开幕，约法之争白热',
    summary:
      '国民会议于南京开幕，议定《训政时期约法》，蒋介石集权之势愈明。北方各省代表多奉命而来，会场一片拥蒋之声，然「训政」名分之下，实为削藩集权之算。',
    tag: '政局',
    factions: [Owner.KMT],
    cityGb: '156320100',
  },
  {
    id: '1931-05-28-guangzhou-conference',
    date: '1931-05-28',
    title: '广州「非常会议」成立，另立国民政府',
    summary:
      '汪精卫、孙科、陈济棠等集于广州，成立国民党中央执监委员非常会议，另组国民政府，与南京分庭抗礼。宁粤对峙成局，南北电报来往如刀，一统民国先天残缺。',
    tag: '政局',
    factions: [Owner.KMT, Owner.GXC],
    cityGb: '156440100',
  },
  {
    id: '1931-06-26-nakamura',
    date: '1931-06-26',
    title: '中村事件：日方借谍案挑衅',
    summary:
      '日参谋本部间谍中村震太郎潜入兴安岭测绘被查获处死。日本国内舆论大哗，关东军借题造势，满蒙「生命线」之说要价日高；东北军忍让，日方测探之意愈烈。',
    tag: '外交',
    factions: [Owner.JPN, Owner.NEA],
    cityGb: '156230100',
  },
  {
    id: '1931-07-02-wanpaoshan',
    date: '1931-07-02',
    title: '万宝山事件：朝鲜排华风潮起',
    summary:
      '长春万宝山鲜农强开水渠与当地农户冲突，日领事馆借端遣警。朝鲜境内随即掀起排华暴动，华侨死伤以百计。日方报纸煽动满蒙移民，为九一八预铺舆论之局。',
    tag: '外交',
    factions: [Owner.JPN, Owner.NEA],
    cityGb: '156220100',
  },
  {
    id: '1931-07-20-flood',
    date: '1931-07-20',
    title: '江淮大水：流域警报叠至，灾民百万',
    summary:
      '长江、淮河并涨，汉口江堤危在旦夕，苏皖赣低田尽没。各省电告灾民逾千万，赈务无款可拨，军队调防与堵口争夫争粮。天灾与兵祸并至，人心浮动。',
    tag: '民生',
    factions: [Owner.KMT],
    cityGb: '156420100',
  },
  {
    id: '1931-09-18-mukden',
    date: '1931-09-18',
    title: '九一八：南满铁路爆破，日军袭取沈阳',
    summary:
      '夜十时，柳条湖段南满铁路被炸，关东军即攻北大营与沈阳城。东北当局奉令「不抵抗」，一夜之间兵工厂、机场尽失。日军自铁路沿线四出，东北危局自此不可收拾。',
    tag: '战事',
    factions: [Owner.JPN, Owner.NEA, Owner.KMT],
    cityGb: '156210100',
  },
  {
    id: '1931-10-08-jinzhou',
    date: '1931-10-08',
    title: '日机轰炸锦州，辽西行署动摇',
    summary:
      '日机十二架自沈阳飞袭锦州，投弹于东北边防军临时行署附近。锦州为辽西咽喉，张学良在北平遥控，守军进退失据。国联虽发通告，日方置若罔闻。',
    tag: '战事',
    factions: [Owner.JPN, Owner.NEA],
    cityGb: '156210700',
  },
  {
    id: '1931-11-07-soviet-republic',
    date: '1931-11-07',
    title: '瑞金：中华苏维埃共和国成立',
    summary:
      '中华苏维埃第一次全国代表大会于瑞金闭幕，宣告临时中央政府成立，毛泽东任主席。苏区颁布土地法、劳动法，扩红与筹粮并进；南京视之为腹心之患，围剿之议再起。',
    tag: '政局',
    factions: [Owner.CCP, Owner.KMT],
    cityGb: '156360700',
  },
  {
    id: '1931-12-15-chiang-resigns',
    date: '1931-12-15',
    title: '蒋介石通电下野，宁粤合流暂息',
    summary:
      '迫于粤方压力与全国责难，蒋介石通电辞去国民政府主席等本兼各职，偕宋美龄返奉化。林森主国府、孙科组阁，中枢威信更弱；剿共与抗日之策两无着落。',
    tag: '政局',
    factions: [Owner.KMT],
    cityGb: '156320100',
  },
  {
    id: '1932-01-28-shanghai',
    date: '1932-01-28',
    title: '一·二八：淞沪抗战爆发',
    summary:
      '日军借口日僧事件，夜袭闸北。十九路军蒋光鼐、蔡廷锴率部奋起抵抗，巷战月余，庙行、江湾血肉相搏。全国捐输踊跃，日军三易主帅，淞沪成为抗战之先声。',
    tag: '战事',
    factions: [Owner.JPN, Owner.KMT],
    cityGb: '156310000',
  },
  {
    id: '1932-02-05-harbin',
    date: '1932-02-05',
    title: '哈尔滨失守，东北三省尽陷',
    summary:
      '日军自长春北犯，双城、哈尔滨相继不守。吉林自卫军李杜部力战不支退入苏境。自九一八起四月余，东北全境沦陷，关东军转而经营「满洲」新国。',
    tag: '战事',
    factions: [Owner.JPN, Owner.NEA],
    cityGb: '156230100',
  },
  {
    id: '1932-03-01-manchukuo',
    date: '1932-03-01',
    title: '伪满洲国粉墨登场，溥仪僭位执政',
    summary:
      '「满洲国」于长春（改称新京）宣告成立，清逊帝溥仪就任执政，年号大同。日人挟傀儡以行实政，关税、铁路、矿产尽入其手；国联调查团东来，已成既定之局。',
    tag: '外交',
    factions: [Owner.JPN, Owner.NEA],
    cityGb: '156220100',
  },
  {
    id: '1932-04-07-state-conference',
    date: '1932-04-07',
    title: '国难会议开于洛阳，和战之议纷纭',
    summary:
      '国民政府在洛阳召开国难会议，各界代表集议御侮之方。然会议仅得「绥靖」二字为纲，抗日民气受压，集中兵力「剿共」之声复起，救国之议终成纸上空谈。',
    tag: '政局',
    factions: [Owner.KMT, Owner.CCP],
    cityGb: '156410300',
  },
  {
    id: '1932-05-05-shanghai-truce',
    date: '1932-05-05',
    title: '淞沪停战协定签字，沪上暂归沉寂',
    summary:
      '中日代表于上海签订停战协定，华军退出市区，日军返归战前阵地。淞沪三月血战换来一纸和约，十九路军调闽，全国愤懑。华北形势仍在日方刀锋之下。',
    tag: '外交',
    factions: [Owner.JPN, Owner.KMT],
    cityGb: '156310000',
  },
  {
    id: '1932-06-15-fourth-encirclement',
    date: '1932-06-15',
    title: '第四次「围剿」风云再起，赣南兵云密布',
    summary:
      '淞沪停战未及一月，南京即调十九路军入闽、主力西移。庐山会议定「七分政治、三分军事」之策，赣南各县碉堡林立，封锁食盐，欲困苏区于山中。瑞金方面扩红筹粮，反「围剿」之局已成。',
    tag: '战事',
    factions: [Owner.KMT, Owner.CCP],
    cityGb: '156360700',
  },
  {
    id: '1932-09-04-lytton-report',
    date: '1932-09-04',
    title: '国联李顿调查团报告书脱稿于北平',
    summary:
      '国联调查团在北平完成报告书。文中虽斥关东军为「侵略者」、称「满洲国」非出民意，却主张国际共管、承认日本在满权益。日方抢先承认伪满，我方力争国联主持公道，终成空文。',
    tag: '外交',
    factions: [Owner.JPN, Owner.KMT, Owner.NEA],
    cityGb: '156110000',
  },
  {
    id: '1933-01-03-shanhaiguan',
    date: '1933-01-03',
    title: '榆关之战：日军破山海关，天下第一关陷落',
    summary:
      '日军以手榴弹挑衅起事，联合舰队炮击榆关，步兵坦克仰攻。守军何柱国部一营死战两昼夜，弹尽城破。长城门户洞开，平津震动；南京仍持交涉之议，前线已无险可守。',
    tag: '战事',
    factions: [Owner.JPN, Owner.NEA, Owner.KMT],
    cityGb: '156130300',
  },
  {
    id: '1933-02-24-jehol-invasion',
    date: '1933-02-24',
    title: '日军大举犯热河，华北震动',
    summary:
      '关东军三路出锦州、通辽，合攻热河。汤玉麟部望风即溃，承德旬日不守。热河为华北屏障，一失则长城沿线处处受敌；北平军分会急调中央军北上，仓促布防于喜峰口、古北口。',
    tag: '战事',
    factions: [Owner.JPN, Owner.NEA, Owner.KMT],
    cityGb: '156130800',
  },
  {
    id: '1933-03-11-xifengkou',
    date: '1933-03-11',
    title: '喜峰口大捷：大刀队夜袭敌营',
    summary:
      '二十九军宋哲元部接防喜峰口，赵登禹、佟麟阁选大刀敢死队，雪夜袭敌炮兵阵地，斫敌数百，携炮返营。日军自谓「明治建军以来未有之奇耻」。长城血战月余，终因孤立无援而后撤。',
    tag: '战事',
    factions: [Owner.KMT, Owner.JPN],
    cityGb: '156130200',
  },
  {
    id: '1933-05-31-tanggu-truce',
    date: '1933-05-31',
    title: '塘沽协定签字，长城战事暂歇',
    summary:
      '中日代表于塘沽签订停战协定，划冀东为「非武装区」，中国军队撤至延庆、昌平、高丽营之线。长城血战以一纸城下之盟暂歇，平津门户洞开，全国舆论哗然，抗日之议转入潜流。',
    tag: '外交',
    factions: [Owner.JPN, Owner.KMT],
    cityGb: '156120000',
  },
]

/** 严格按日期字符串（ISO 可直接字典序比较）取截至当日的电讯，新在前。 */
export function getHistoricalEventsUpTo(currentDate: string): HistoricalEvent[] {
  return HISTORICAL_EVENTS.filter((e) => e.date <= currentDate).sort((a, b) =>
    b.date.localeCompare(a.date),
  )
}

/** 最近一条尚未到达的电讯（用于「下一封电报」的含蓄预告）；无则 null。 */
export function getNextHistoricalEvent(currentDate: string): HistoricalEvent | null {
  let next: HistoricalEvent | null = null
  for (const e of HISTORICAL_EVENTS) {
    if (e.date <= currentDate) continue
    if (!next || e.date < next.date) next = e
  }
  return next
}
