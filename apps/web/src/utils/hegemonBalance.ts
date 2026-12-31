/**
 * 霸主检测（反滚雪球）—— 纯函数，只读城市态，零 store 写入。
 *
 * 世界中若某势力城数 / 兵力占比过高（滚雪球），其余势力应被激励围堵而非放任。
 * 本模块只做「谁是霸主、谁是接壤对手」的确定性判定，供 ruleAi.ts 的
 * 围堵压力（对 dominant 霸主降低进攻门槛）与士气保卫逻辑消费。
 *
 * 占比口径：分母排除 NEUTRAL（无主城不计入任何势力的相对体量），
 * 兵力 = troops + fieldForce（与 ruleAi / store 的势力总兵力口径一致）。
 */
import type { CityState } from '@/stores/game'
import { Owner, OWNER_LABELS } from '@/data/owners'
import { adjacentOf } from '@/data/cityAdjacency'

/** 崛起阈值（城数占比）。达到即视为「正在崛起」。 */
export const HEGEMON_RISING_CITY_SHARE = 0.28
/** 主导阈值（城数占比）。达到即视为「主导局势的霸主」。 */
export const HEGEMON_DOMINANT_CITY_SHARE = 0.4
/** 崛起阈值（兵力占比）。 */
export const HEGEMON_RISING_TROOP_SHARE = 0.35
/** 主导阈值（兵力占比）。 */
export const HEGEMON_DOMINANT_TROOP_SHARE = 0.5

/** 霸主等级：无（均衡）/ 崛起（rising）/ 主导（dominant）。 */
export type HegemonLevel = 'none' | 'rising' | 'dominant'

/** 霸主势力快照（分母均为排除 NEUTRAL 后的总量）。 */
export interface HegemonStatus {
  faction: Owner
  level: HegemonLevel
  cityCount: number
  cityShare: number
  troops: number
  troopShare: number
  label: string
}

/**
 * 检出当前霸主：非中立势力中城数占比最大者（同城数占比时依次按兵力占比、
 * Owner 代码升序确定性决胜）。该势力未达任一崛起阈值（等级 'none'）或
 * 世界无非中立城市时返回 null。
 *
 * 等级判定（城数与兵力任一达标即可，取高者）：
 * - dominant：cityShare ≥ 0.40 或 troopShare ≥ 0.50；
 * - rising：cityShare ≥ 0.28 或 troopShare ≥ 0.35；
 * - 其余 none。
 */
export function detectHegemon(cities: Record<string, CityState>): HegemonStatus | null {
  const byFaction = new Map<Owner, { cityCount: number; troops: number }>()
  let totalCities = 0
  let totalTroops = 0

  for (const c of Object.values(cities)) {
    if (c.owner === Owner.NEUTRAL) continue
    const troops = c.troops + c.fieldForce
    totalCities += 1
    totalTroops += troops
    const entry = byFaction.get(c.owner) ?? { cityCount: 0, troops: 0 }
    entry.cityCount += 1
    entry.troops += troops
    byFaction.set(c.owner, entry)
  }

  if (!totalCities || !byFaction.size) return null

  let best: HegemonStatus | null = null
  for (const [faction, { cityCount, troops }] of byFaction) {
    const cityShare = cityCount / totalCities
    const troopShare = totalTroops > 0 ? troops / totalTroops : 0
    const candidate: HegemonStatus = {
      faction,
      level: 'none',
      cityCount,
      cityShare,
      troops,
      troopShare,
      label: OWNER_LABELS[faction] ?? faction,
    }
    if (
      !best ||
      candidate.cityShare > best.cityShare ||
      (candidate.cityShare === best.cityShare && candidate.troopShare > best.troopShare) ||
      (candidate.cityShare === best.cityShare &&
        candidate.troopShare === best.troopShare &&
        candidate.faction < best.faction)
    ) {
      best = candidate
    }
  }

  if (!best) return null

  if (
    best.cityShare >= HEGEMON_DOMINANT_CITY_SHARE ||
    best.troopShare >= HEGEMON_DOMINANT_TROOP_SHARE
  ) {
    best.level = 'dominant'
  } else if (
    best.cityShare >= HEGEMON_RISING_CITY_SHARE ||
    best.troopShare >= HEGEMON_RISING_TROOP_SHARE
  ) {
    best.level = 'rising'
  }

  return best.level === 'none' ? null : best
}

/**
 * 与霸主接壤的对手势力（去重、按 Owner 代码排序）：霸主任一城市的邻接
 * 城市（adjacentOf）属非中立、非霸主势力时计入。邻接表可能非对称，
 * 故同时反查「邻城的邻接表是否含霸主城市」，避免单向漏报。
 */
export function getHegemonRivals(
  hegemon: Owner,
  cities: Record<string, CityState>,
): Owner[] {
  const hegemonGbs = new Set<string>()
  for (const c of Object.values(cities)) {
    if (c.owner === hegemon) hegemonGbs.add(c.gb)
  }
  if (!hegemonGbs.size) return []

  // 反向集合：霸主各城邻接表指向的全部 gb（邻接表非对称时兜底）
  const hegemonNeighbors = new Set<string>()
  for (const gb of hegemonGbs) {
    for (const adjGb of adjacentOf(gb)) hegemonNeighbors.add(adjGb)
  }

  const rivals = new Set<Owner>()
  for (const c of Object.values(cities)) {
    if (c.owner === hegemon || c.owner === Owner.NEUTRAL) continue
    // 正向：该城邻接表含霸主城；反向：霸主城邻接表含该城。
    if (hegemonNeighbors.has(c.gb) || adjacentOf(c.gb).some((gb) => hegemonGbs.has(gb))) {
      rivals.add(c.owner)
    }
  }

  return [...rivals].sort()
}
