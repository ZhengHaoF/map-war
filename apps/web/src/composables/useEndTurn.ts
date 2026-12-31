/**
 * 「结束回合」的唯一实现点 —— 常驻状态栏（StatusBar）与指挥面板（PlayerAiPanel）共用。
 *
 * 回合编排本身在 useAgentKernel（模块级单例）；本模块只补上「现在还能不能再结束一次」的判据，
 * 免得两个入口各算一套 busy / 禁用条件，随着改动慢慢漂移成两种行为。
 * 任何界面都只从这里取 endPlayerTurn，不允许在组件里再写一份结束回合的流程。
 */
import { computed } from 'vue'
import { useAgentKernel } from '@/composables/useAgentKernel'
import type { TurnRuntimeState } from '@/composables/useAgentKernel'
import { useGameScheduler } from '@/composables/useGameScheduler'
import { aiRequestsPending } from '@/composables/useAiChat'

/**
 * 结束玩家回合 → 启动世界推演（或从暂停/失败断点继续）。
 * 直接转发给 useAgentKernel 的模块级实现，保证两个按钮走的是同一条代码路径。
 */
export async function endPlayerTurn(): Promise<TurnRuntimeState> {
  return useAgentKernel().endPlayerTurn()
}

/**
 * 结束回合的状态视图。
 * - loading：本轮推演正在进行（按钮显示进度文案并禁用）
 * - busy：此刻点它不会有任何效果（推演 / 指令演出 / 等待中的 AI 回复）
 * 「行动点为 0 仍可结束回合」是既有设计，所以这里刻意不看行动点。
 */
export function useEndTurn() {
  const kernel = useAgentKernel()
  const scheduler = useGameScheduler()
  const loading = kernel.loading
  const busy = computed(
    () =>
      loading.value ||
      scheduler.status.value === 'running' ||
      aiRequestsPending.value > 0,
  )
  return { loading, busy, progress: kernel.progress }
}
