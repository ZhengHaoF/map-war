/**
 * 「另起新局」与几处界面交互修复的契约单测。
 * - 游戏内「读取 → 另起新局」：先二次确认，再复用 GameOverModal「重新开始」的重置路径，并把舞台交回择势；
 * - 政权总览的「切换玩家操控」只在开发环境渲染；
 * - 工具栏不再有与「进攻」重复的「前线」入口；
 * - 常驻状态栏在地图层挂载（开场演出期间不显示）。
 * LeafletMap 依赖真实 WebGL / 4MB geojson，jsdom 下无法整体挂载，故对其做源码级契约检查
 * （与 introIntegrationContract.spec.ts 同一手法）。
 */
import { beforeEach, describe, expect, it } from 'vitest'
import map from '@/components/LeafletMap.vue?raw'
import factionPanel from '@/components/FactionDebugPanel.vue?raw'
import campaignPanel from '@/components/CampaignPanel.vue?raw'
import { useGameStore } from '@/stores/game'
import { useSaveGame } from '@/composables/useSaveGame'
import { useAgentKernel } from '@/composables/useAgentKernel'
import { useGameScheduler } from '@/composables/useGameScheduler'
import { Owner } from '@/data/owners'
import { GAME_START_DATE } from '@/utils/chronicle'

const mapScript = map.slice(map.indexOf('<script setup'), map.indexOf('</script>'))
const between = (from: string, to: string): string => {
  const start = mapScript.indexOf(from)
  return start < 0 ? '' : mapScript.slice(start, mapScript.indexOf(to, start))
}

beforeEach(() => {
  useSaveGame().onboardingStage.value = false
  const kernel = useAgentKernel()
  kernel.loading.value = false
  const scheduler = useGameScheduler()
  scheduler.status.value = 'idle'
  scheduler.queue.value = []
})

describe('另起新局', () => {
  it('resets the world like GameOverModal 重新开始 and hands the stage back to 择势', () => {
    const store = useGameStore()
    store.initWorld()
    store.selectFaction(Owner.SCC)
    store.currentDate = '1933-05-01'
    store.gameOver = { ended: true, winner: Owner.KMT, reason: 'playerDefeated', endedAt: '1933-05-01' }

    expect(useSaveGame().startNewGame()).toBe(true)

    // 与 GameOverModal「重新开始」同一条路径：resetGameOver + initWorld
    expect(store.gameOver).toBeNull()
    expect(store.currentFaction).toBeNull()
    expect(store.currentDate).toBe(GAME_START_DATE)
    expect(store.eventLog).toEqual([])
    // 舞台交回择势：App.vue 据此在存档选择器与择势面板之间二选一
    expect(useSaveGame().onboardingStage.value).toBe(true)
  })

  it('refuses to reset while a world turn or accepted orders are still running', () => {
    const store = useGameStore()
    store.initWorld()
    store.selectFaction(Owner.SCC)
    useAgentKernel().loading.value = true

    expect(useSaveGame().startNewGame()).toBe(false)
    expect(store.currentFaction).toBe(Owner.SCC)
    expect(useSaveGame().onboardingStage.value).toBe(false)

    useAgentKernel().loading.value = false
    useGameScheduler().queue.value = [{ order: 'recruit', gb: '156511500', amount: 1 }]
    expect(useSaveGame().startNewGame()).toBe(false)
    expect(store.currentFaction).toBe(Owner.SCC)
  })

  it('读取弹窗的新局入口先二次确认，确认后才调用 startNewGame', () => {
    expect(map).toMatch(/@new-game="requestNewGame"/)
    expect(map).toContain('确认另起新局')
    expect(map).toContain('data-testid="new-game-confirm"')
    // 文案说清代价（未保存进度会丢）
    expect(map).toContain('本局未保存的进度')
    expect(between('function requestNewGame()', 'function confirmNewGame()')).toMatch(
      /loadModalVisible\.value = false\s+newGameConfirmVisible\.value = true/,
    )
    expect(between('function confirmNewGame()', '// ─── 战况面板辅助')).toMatch(/startNewGame\(\)/)
  })
})

describe('工具栏与政权总览', () => {
  it('no longer duplicates 「进攻」 with a 「前线」 button', () => {
    const toolbar = map.slice(map.indexOf('class="layer-switcher'), map.indexOf('<MapCommandPicker'))
    expect(toolbar).not.toContain('前线')
    expect(toolbar).toContain('进攻')
    expect(toolbar).toContain('调兵')
    // 行军预览面板保留（功能没被删掉，只是不再有重复入口）
    expect(campaignPanel).toContain('前线 · 行军预览')
  })

  it('mounts the bottom status bar and keeps it out of the intro', () => {
    expect(map).toMatch(/<StatusBar v-if="!introSession" class="map-ui" \/>/)
  })

  it('renders 切换玩家操控 only in development builds', () => {
    expect(factionPanel).toMatch(/const isDev = import\.meta\.env\.DEV/)
    expect(factionPanel).toMatch(
      /v-if="isDev && selectedFaction !== store\.currentFaction && isAlive\(selectedFaction\)"/,
    )
  })
})
