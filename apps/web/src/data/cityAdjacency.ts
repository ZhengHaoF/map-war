/**
 * 城市邻接表 —— 从 GeoJSON 预计算的接壤关系（scripts/build_adjacency.py 产物）。
 *
 * 数据源：chinaCities.seed.adjacent.json（gb 集合与 chinaCities.seed.json 一致，
 * 从 git 62b2d8a^ 恢复；372/380 城有邻接，其余为岛屿/缺几何）。
 *
 * 消费方：
 * - utils/ruleAi.ts：次要势力规则 AI 判断「邻接敌方城 → 可攻」「邻接敌城 → 可守」；
 * - 未来 buildFactionContext/buildMinorContext 注入可达性信息（曾被 62b2d8a 以"简化
 *   AI 上下文"为由移除，如需恢复请控制注入量为「边界城一阶 + 兵力」高信号片段）。
 *
 * 注意：chinaCities.ts 导出时会过滤 gb='' 的脏条目，这里同样过滤，保持与运行态一致。
 */
import raw from './chinaCities.seed.adjacent.json'

export interface CityWithAdjacent {
  name: string
  gb: string
  adjacent?: string[]
}

// 模块级只建一次：gb → 邻接 gb[]（读侧查表，非响应式）
const adjacencyMap = new Map<string, string[]>()
for (const c of raw as CityWithAdjacent[]) {
  if (!c.gb) continue
  adjacencyMap.set(c.gb, Array.isArray(c.adjacent) ? c.adjacent : [])
}

/** 查询某城的邻接 gb 列表（无邻接/未知城市返回空数组）。 */
export function adjacentOf(gb: string): string[] {
  return adjacencyMap.get(gb) ?? []
}

/** 两城是否接壤（直接相邻）。任一未知返回 false。 */
export function areAdjacent(a: string, b: string): boolean {
  const list = adjacencyMap.get(a)
  return list ? list.includes(b) : false
}

/** 全部含邻接数据的城市 gb 数（调试/统计用）。 */
export const adjacencyCityCount = adjacencyMap.size
