<template>
  <div v-if="visible" class="status-bar" data-testid="status-bar">
    <span class="sb-faction" data-testid="status-bar-faction">{{ factionLabel }}</span>
    <!-- 数值区：role=status 让读屏在每回合结算后主动播报新的银粮与行动点 -->
    <div class="sb-stats" role="status" aria-live="polite" data-testid="status-bar-stats">
      <span class="sb-stat" data-testid="status-bar-treasury" title="银库（万银）与每回合净银">
        <component :is="ICONS.coins" :size="14" class="sb-icon" />
        <span class="sb-key">银库</span>
        <b class="sb-val">{{ treasury }}</b>
        <span class="sb-unit">万银</span>
        <em class="sb-net" :class="netClass(silverNet)">{{ netText(silverNet) }}</em>
      </span>
      <span class="sb-div" aria-hidden="true" />
      <span class="sb-stat" data-testid="status-bar-granary" title="粮仓（万石）与每回合净粮">
        <component :is="ICONS.wheat" :size="14" class="sb-icon" />
        <span class="sb-key">粮仓</span>
        <b class="sb-val">{{ granary }}</b>
        <span class="sb-unit">万石</span>
        <em class="sb-net" :class="netClass(foodNet)">{{ netText(foodNet) }}</em>
      </span>
      <span class="sb-div" aria-hidden="true" />
      <span
        class="sb-stat"
        data-testid="status-bar-action-points"
        :title="`每回合 ${ACTION_POINTS_PER_TURN} 点；用完行动点仍可结束回合`"
      >
        <component :is="ICONS.zap" :size="14" class="sb-icon" />
        <span class="sb-key">行动点</span>
        <b class="sb-val">{{ actionPoints }}</b>
        <span class="sb-unit">/{{ ACTION_POINTS_PER_TURN }}</span>
      </span>
    </div>
    <GameButton
      class="sb-end-turn"
      parchment
      size="small"
      data-testid="status-bar-end-turn"
      :loading="turnLoading"
      :disabled="turnBusy || !faction"
      title="结束玩家回合，启动世界AI推演"
      @click="onEndTurn"
    >
      <component :is="ICONS.endTurn" :size="14" />
      {{ endTurnLabel }}
    </GameButton>
  </div>
</template>

<script setup lang="ts">
import { computed, type Component } from 'vue'
import { useGameStore } from '@/stores/game'
import { OWNER_LABELS } from '@/data/owners'
import { ACTION_POINTS_PER_TURN } from '@/data/gameConfig'
import { computeFactionEconomy } from '@/utils/economy'
import { endPlayerTurn, useEndTurn } from '@/composables/useEndTurn'
import GameButton from '@/components/ui/GameButton.vue'
import IconCoins from '~icons/tabler/coins'
import IconWheat from '~icons/tabler/wheat'
import IconZap from '~icons/tabler/bolt'
import IconEndTurn from '~icons/tabler/player-stop'

const ICONS: Record<string, Component> = {
  coins: IconCoins,
  wheat: IconWheat,
  zap: IconZap,
  endTurn: IconEndTurn,
}

const store = useGameStore()
// 忙碌/加载判据与指挥面板共用；结束回合的处理函数也是 useEndTurn 里那一个（不在这里另写）
const { loading: turnLoading, busy: turnBusy, progress: turnProgress } = useEndTurn()

const faction = computed(() => store.currentFaction)
/** 已择势、且不在胜负结算时才常驻；开场演出期间由地图层的 .map-ui 统一淡出 */
const visible = computed(() => faction.value !== null && !store.gameOver?.ended)
const factionLabel = computed(() => (faction.value ? (OWNER_LABELS[faction.value] ?? faction.value) : ''))

const treasury = computed(() => (faction.value ? store.getTreasury(faction.value) : 0))
const granary = computed(() => (faction.value ? store.getGranary(faction.value) : 0))
const actionPoints = computed(() => (faction.value ? store.getActionPoints(faction.value) : 0))

/** 净收支沿用既有经济公式，不另写一份税收/养兵计算 */
const economy = computed(() =>
  faction.value ? computeFactionEconomy(store.cities, faction.value, store.turnCount) : null,
)
const silverNet = computed(() => economy.value?.silverNet ?? 0)
const foodNet = computed(() => economy.value?.foodNet ?? 0)

function netText(v: number): string {
  const rounded = Math.round(v * 10) / 10
  return `${rounded >= 0 ? '+' : ''}${rounded}/回合`
}
function netClass(v: number): string {
  if (v > 0) return 'net-up'
  if (v < 0) return 'net-down'
  return 'net-flat'
}

/** 推演中显示引擎给出的阶段文案，让玩家知道卡在哪一步 */
const endTurnLabel = computed(() => {
  if (turnLoading.value) return turnProgress.value || '推演中…'
  if (turnBusy.value) return '结算中…'
  return '结束回合'
})

async function onEndTurn(): Promise<void> {
  if (turnBusy.value || !faction.value) return
  await endPlayerTurn()
}
</script>

<style scoped>
/* 屏幕底部居中、压在免责声明条之上；不与工具栏/日期盘抢位 */
.status-bar {
  position: absolute;
  left: 50%;
  bottom: 40px;
  transform: translateX(-50%);
  z-index: 1500;
  display: flex;
  align-items: center;
  gap: 10px 14px;
  flex-wrap: wrap;
  justify-content: center;
  max-width: min(760px, calc(100vw - 24px));
  box-sizing: border-box;
  padding: 6px 14px;
  background: var(--paper-panel);
  border: 1px solid rgba(138, 109, 75, 0.4);
  border-radius: var(--radius-sm);
  box-shadow:
    0 0 0 1px var(--paper-panel) inset,
    0 0 0 2px rgba(138, 109, 75, 0.4) inset,
    0 4px 14px rgba(60, 40, 15, 0.22);
  color: var(--ink-mid);
  font-family: var(--font-kai);
  font-size: 13px;
  letter-spacing: 1px;
  user-select: none;
}

.sb-faction {
  display: inline-flex;
  align-items: center;
  padding-right: 10px;
  border-right: 1px solid rgba(138, 109, 75, 0.3);
  color: var(--ink);
  font-size: 14px;
  font-weight: 600;
  letter-spacing: 2px;
  white-space: nowrap;
}

.sb-stats {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
  justify-content: center;
  font-variant-numeric: tabular-nums;
}

.sb-stat {
  display: inline-flex;
  align-items: baseline;
  gap: 4px;
  white-space: nowrap;
}

.sb-icon {
  align-self: center;
  color: var(--ink-soft);
}

.sb-key {
  color: var(--ink-soft);
  font-size: 12px;
}

.sb-val {
  color: var(--ink-strong);
  font-size: 15px;
  font-weight: 600;
}

.sb-unit {
  color: var(--ink-muted);
  font-size: 11px;
}

.sb-net {
  font-size: 11px;
  font-style: normal;
  letter-spacing: 0;
}

.sb-net.net-up {
  color: #2f7a4a;
}

.sb-net.net-down {
  color: var(--cinnabar);
}

.sb-net.net-flat {
  color: var(--ink-muted);
}

.sb-div {
  width: 1px;
  height: 16px;
  background: rgba(138, 109, 75, 0.3);
}

.sb-end-turn {
  max-width: 100%;
}

/* 窄屏：先收单位与净收支，再允许换行，绝不横向溢出视口 */
@media (max-width: 720px) {
  .status-bar {
    bottom: 36px;
    gap: 6px 10px;
    padding: 5px 10px;
    font-size: 12px;
  }
  .sb-faction {
    border-right: none;
    padding-right: 0;
    font-size: 13px;
  }
  .sb-unit {
    display: none;
  }
}

@media (max-width: 420px) {
  .sb-net,
  .sb-div {
    display: none;
  }
  .sb-val {
    font-size: 14px;
  }
}
</style>
