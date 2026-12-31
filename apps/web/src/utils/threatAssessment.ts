/**
 * 周边威胁雷达 —— 纯函数层：为指定势力的每座城检查接壤的非己方城市，量化威胁等级。
 *
 * 设计约定：
 * - 只读：不写 store、不发事件、不改世界态（面板每次 computed 重算即可）。
 * - 数据源全部走既有基建：cityAdjacency（接壤）、diplomacy（战/和/盟 + 停战冷却）、
 *   supply（补给连通性，断供城更易被撬开）。
 * - 默认忽略中立/无主城（NEUTRAL），玩家关心的是真实敌对势力；`includeNeutral`
 *   仅供调试或特殊场景开启。
 * - 去重键 (myGb, enemyGb)：一座城可能被多条邻接数据重复列出，只保留一条。
 * - 排序：危急 > 警戒 > 关注 → 兵力比降序 → 敌军总量降序。
 */

import { adjacentOf } from '@/data/cityAdjacency'
import { Owner } from '@/data/owners'
import { isAllied, isAtWar, isInTruce, type Relation } from '@/utils/diplomacy'
import { getSupplyStatus } from '@/utils/supply'
import type { CityState } from '@/stores/game'

export type ThreatLevel = 'critical' | 'warning' | 'watch'

export interface BorderThreat {
  /** 我方（受威胁）城 gb */
  myGb: string
  myName: string
  /** 接壤的敌方城 gb */
  enemyGb: string
  enemyName: string
  enemyOwner: Owner
  /** 我方驻军（k） */
  myTroops: number
  /** 敌方城内驻军（k） */
  enemyTroops: number
  /** 敌方驻军 + 外出兵力 = 实际可投入兵力（k） */
  enemyTotal: number
  /** enemyTotal / max(0.5, myTroops) */
  ratio: number
  level: ThreatLevel
  atWar: boolean
  allied: boolean
  truce: boolean
  /** 我方城是否连通补给中心（断供 → 防御战更脆） */
  supplied: boolean
  /** 一句话判定理由（面板展示用） */
  note: string
}

export interface ThreatOptions {
  /** 是否把中立/无主邻城也算作威胁（默认 false，只看真实敌对势力） */
  includeNeutral?: boolean
}

const LEVEL_RANK: Record<ThreatLevel, number> = { critical: 3, warning: 2, watch: 1 }

/** 威胁等级中文标签 */
export function threatLevelLabel(level: ThreatLevel): string {
  if (level === 'critical') return '危急'
  if (level === 'warning') return '警戒'
  return '关注'
}

/** 威胁汇总计数（面板徽章用） */
export function summarizeThreats(threats: readonly BorderThreat[]): {
  critical: number
  warning: number
  watch: number
} {
  const counts = { critical: 0, warning: 0, watch: 0 }
  for (const t of threats) counts[t.level] += 1
  return counts
}

function describeThreat(t: Omit<BorderThreat, 'note'>): string {
  const bits: string[] = []
  if (t.allied) bits.push('同盟')
  else if (t.truce) bits.push('停战冷却')
  else if (t.atWar) bits.push('交战')
  else bits.push('对峙')
  bits.push(`兵力比 ${t.ratio.toFixed(1)}`)
  if (!t.supplied) bits.push('断供')
  return bits.join(' · ')
}

/**
 * 计算某势力的周边威胁列表（纯函数）。
 *
 * @param cities      全量城市态（Record<gb, CityState>）
 * @param faction     观察视角势力
 * @param relations   外交关系表（对称键 → Relation）
 * @param currentDate 当前游戏日期（判断停战冷却是否已过期）
 * @param turnCount   当前回合数（补给判定用）
 * @param limit       最多返回条数（<=0 表示不限）
 */
export function assessFactionThreats(
  cities: Record<string, CityState>,
  faction: Owner,
  relations: Record<string, Relation>,
  currentDate: string,
  turnCount: number,
  limit = 12,
  options: ThreatOptions = {},
): BorderThreat[] {
  const includeNeutral = options.includeNeutral ?? false
  const seen = new Set<string>()
  const threats: BorderThreat[] = []
  // 补给是城级事实，同一座城只算一次
  const supplyCache = new Map<string, boolean>()

  for (const mine of Object.values(cities)) {
    if (mine.owner !== faction) continue
    const neighbours = adjacentOf(mine.gb)
    if (neighbours.length === 0) continue

    let supplied = supplyCache.get(mine.gb)
    if (supplied === undefined) {
      supplied = getSupplyStatus(mine.gb, faction, cities, turnCount).supplied
      supplyCache.set(mine.gb, supplied)
    }

    for (const enemyGb of neighbours) {
      const enemy = cities[enemyGb]
      if (!enemy || enemy.owner === faction) continue
      if (enemy.owner === Owner.NEUTRAL && !includeNeutral) continue
      const key = `${mine.gb}>${enemyGb}`
      if (seen.has(key)) continue
      seen.add(key)

      const allied = isAllied(relations, faction, enemy.owner)
      const truce = !allied && isInTruce(relations, faction, enemy.owner, currentDate)
      const atWar = isAtWar(relations, faction, enemy.owner)

      const myTroops = mine.troops
      const enemyTotal = enemy.troops + enemy.fieldForce
      const ratio = Math.round((enemyTotal / Math.max(0.5, myTroops)) * 100) / 100

      let level: ThreatLevel
      if (allied || truce) {
        // 同盟/停战：仍然陈列（玩家要看得到外交状态），但一律降到「关注」
        level = 'watch'
      } else if ((atWar && ratio >= 1.2) || (!supplied && ratio >= 1.0)) {
        level = 'critical'
      } else if ((!atWar && ratio >= 1.5) || (atWar && ratio >= 0.8)) {
        level = 'warning'
      } else {
        level = 'watch'
      }

      const base = {
        myGb: mine.gb,
        myName: mine.name,
        enemyGb: enemy.gb,
        enemyName: enemy.name,
        enemyOwner: enemy.owner,
        myTroops,
        enemyTroops: enemy.troops,
        enemyTotal,
        ratio,
        level,
        atWar,
        allied,
        truce,
        supplied,
      }
      threats.push({ ...base, note: describeThreat(base) })
    }
  }

  threats.sort(
    (a, b) =>
      LEVEL_RANK[b.level] - LEVEL_RANK[a.level] ||
      b.ratio - a.ratio ||
      b.enemyTotal - a.enemyTotal ||
      a.myGb.localeCompare(b.myGb) ||
      a.enemyGb.localeCompare(b.enemyGb),
  )

  return limit > 0 ? threats.slice(0, limit) : threats
}
