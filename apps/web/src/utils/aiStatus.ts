import { OWNER_LABELS, type Owner } from '@/data/owners'

/** Advisory only: no raw provider errors, prompts or authentication metadata. */
export interface AiStatus {
  type: 'aiStatus'
  phase: 'faction' | 'batch' | 'battleFlavor' | 'settlement'
  factions: Owner[]
  status: 'ok' | 'empty' | 'partial' | 'failed'
  reason?: 'request' | 'format' | 'filtered' | 'missing' | 'timeout' | 'cancelled'
  /**
   * 规则兜底条数：仅在 LLM_FAILURE_RULE_FALLBACK 生效、该阶段模型失败、且已做兜底判定时出现
   * （0 表示已判定但没有可执行的兜底指令，例如行动点耗尽）。仍在 status='failed'，故仍算降级。
   */
  fallback?: number
  /** 兜底执行的指令摘要（事件日志 / 回合摘要展示用，最多 3 条）。 */
  fallbackLabels?: string[]
}

/** 规则兜底一句话（事件日志 / 回合摘要共用）：模型失败后本地规则补发了几条、补了什么。 */
export function aiFallbackText(e: AiStatus): string {
  if (e.fallback === undefined) return ''
  return e.fallback > 0
    ? `已按规则兜底执行 ${e.fallback} 条指令${e.fallbackLabels?.length ? `（${e.fallbackLabels.join('；')}）` : ''}`
    : '已按规则兜底，但未找到可执行指令（建议器无可用示例，或受预算 / 预检 / 行动点限制）'
}

export function aiStatusText(e: AiStatus): string {
  const subject = e.phase === 'faction' || e.phase === 'batch'
    ? `${e.factions.map(f => OWNER_LABELS[f] ?? f).join('、')}决策`
    : e.phase === 'battleFlavor' ? '战斗调味' : '世界叙事'
  if (e.status === 'ok') return `${subject}：取得有效回复（执行结果另见回执）`
  if (e.status === 'empty') return `${subject}：有效回复，无行动计划`
  const reason = { request: '请求失败', format: '回复格式无效',
    filtered: '部分指令被预检拒绝', missing: '部分战线缺少有效回复',
    timeout: '等待超时', cancelled: '已停止等待' }[e.reason ?? 'request']
  // 兜底说明优先于"决策缺失"：该势力本回合并非按兵不动，而是改由本地规则补发指令。
  if (e.fallback !== undefined) return `${subject}：${reason}；模型失败，${aiFallbackText(e)}`
  if (e.reason === 'filtered') return `${subject}：${reason}，仅提交通过预检的指令`
  const fallback = e.phase === 'faction' || e.phase === 'batch'
    ? '决策缺失，不代表主动按兵不动'
    : e.phase === 'battleFlavor' ? '缺失调味的战线仅按本地公式结算'
      : '使用默认叙事与日期规则'
  return `${subject}：${reason}；${fallback}`
}

export function isAiDegraded(e: AiStatus): boolean {
  return e.status === 'failed' || e.status === 'partial'
}
