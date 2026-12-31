<template>
  <GameModal
    :visible="visible"
    title="本回合大事记"
    variant="parchment"
    :closable="false"
    width="440px"
    :z-index="2400"
    @close="$emit('close')"
  >
    <div class="tsm-body">
      <!-- 滚动区：事件多时只滚这里，底栏固定不动 -->
      <div class="tsm-scroll">
        <div v-if="degraded" class="tsm-warning" role="alert">
          <template v-if="fallbackDecided">
            <template v-if="fallbackOrders > 0">
              本回合 AI 降级：部分模型请求失败，已按规则兜底补发指令（详见下方）。
              已完成的经济、行动与日期不自动重跑。
            </template>
            <template v-else>
              本回合 AI 降级：部分模型请求失败，已按规则兜底，但未找到可执行指令（见下方）。
              已完成的经济、行动与日期不自动重跑。
            </template>
          </template>
          <template v-else>
            本回合 AI 降级：部分决策或叙事缺失，不能视为敌方主动不行动。
            已完成的经济、行动与日期不自动重跑；详细状态见下方与完整事件。
          </template>
        </div>
        <!-- 战局速览：本回合净收支 / 易主城池 / 当前危急边防 -->
        <section v-if="snapshot.visible" class="tsm-snapshot" aria-label="战局速览">
          <span class="tsm-snapshot-title">战局速览</span>
          <span v-if="snapshot.silverDelta !== null" class="tsm-snapshot-item">
            银 {{ formatSigned(snapshot.silverDelta) }}万
          </span>
          <span v-if="snapshot.foodDelta !== null" class="tsm-snapshot-item">
            粮 {{ formatSigned(snapshot.foodDelta) }}万石
          </span>
          <span v-if="snapshot.captureCount > 0" class="tsm-snapshot-item">
            易主 {{ snapshot.captureCount }} 城
          </span>
          <span
            v-if="snapshot.criticalThreats !== null"
            class="tsm-snapshot-item"
            :class="{ 'tsm-snapshot-item--danger': snapshot.criticalThreats > 0 }"
          >
            危急边防 {{ snapshot.criticalThreats }} 处
          </span>
        </section>
        <!-- 天下大势：本回合世界 AI 生成的局势叙事 -->
        <section v-if="worldNarrative" class="tsm-narrative" aria-label="天下大势">
          <h3 class="tsm-narrative-title">天下大势</h3>
          <p class="tsm-narrative-body">{{ worldNarrative }}</p>
        </section>
        <!-- 时局新电：本回合日期窗口内抵达的历史电讯 -->
        <section v-if="dispatches.length > 0" class="tsm-dispatches" aria-label="时局新电">
          <h3 class="tsm-dispatches-title">时局新电</h3>
          <article
            v-for="d in dispatches"
            :key="d.id"
            class="tsm-dispatch"
            :class="{ 'tsm-dispatch--related': isRelatedDispatch(d) }"
          >
            <div class="tsm-dispatch-head">
              <span class="tsm-dispatch-tag">{{ d.tag }}</span>
              <time class="tsm-dispatch-date">{{ d.date }}</time>
              <span v-if="isRelatedDispatch(d)" class="tsm-dispatch-related">与我有关</span>
            </div>
            <h4 class="tsm-dispatch-title">{{ d.title }}</h4>
            <p class="tsm-dispatch-summary">{{ d.summary }}</p>
          </article>
        </section>
        <!-- 空态保护 -->
        <div v-if="groups.length === 0" class="tsm-empty">
          本方暂无需要处理的新变化。
        </div>

        <!-- 事件分组 -->
        <div v-for="g in groups" :key="g.key" class="tsm-group">
          <h3 class="tsm-group-title">
            <span class="tsm-group-label">{{ g.key }}</span>
            <span class="tsm-group-count">{{ g.rows.length }}</span>
          </h3>
          <div
            v-for="(row, i) in g.rows"
            :key="i"
            class="tsm-row"
            :class="{ 'tsm-row--important': row.important }"
          >
            <span class="tsm-row-badge">{{ row.badge }}</span>
            <span class="tsm-row-text">{{ row.text }}</span>
          </div>
        </div>
        <details v-if="projection.background.length" class="tsm-details">
          <summary>其他势力 {{ projection.background.length }} 家（展开）</summary>
          <p v-for="item in projection.background" :key="item.faction">{{ item.text }}</p>
        </details>
        <details class="tsm-details">
          <summary>完整事件 {{ events.length }} 条（展开）</summary>
          <div v-for="(e, i) in events" :key="i" class="tsm-row">
            <span class="tsm-row-badge">{{ eventBadge(e) }}</span><span class="tsm-row-text">{{ eventText(e) }}</span>
          </div>
        </details>
      </div>

      <!-- 底栏：固定在弹窗底部，不随内容滚动 -->
      <div class="tsm-footer">
        <GameButton parchment @click="onConfirm">
          <component :is="ICONS.check" :size="14" />知道了
        </GameButton>
      </div>
    </div>
  </GameModal>
</template>

<script setup lang="ts">
import { computed, type Component } from 'vue'
import { useGameStore, type GameEvent } from '@/stores/game'
import GameModal from '@/components/ui/GameModal.vue'
import GameButton from '@/components/ui/GameButton.vue'
import type { Owner } from '@/data/owners'
import { summarizeTurn } from '@/utils/turnSummary'
import { HISTORICAL_EVENTS, type HistoricalEvent } from '@/data/historicalEvents'
import { assessFactionThreats, summarizeThreats } from '@/utils/threatAssessment'
import { round1 } from '@/utils/format'
import { isAiDegraded } from '@/utils/aiStatus'
import {
  eventBadge,
  describeEvent,
} from '@/utils/eventDescribe'
import IconCheck from '~icons/tabler/check'

const props = defineProps<{
  visible: boolean
  events: GameEvent[]
  ownershipBefore?: Record<string, Owner>
}>()

const emit = defineEmits<{
  close: []
}>()

const store = useGameStore()

const ICONS: Record<string, Component> = {
  check: IconCheck,
}

// ─── 分组 ───

const projection = computed(() => summarizeTurn({ events: props.events,
  player: store.currentFaction, cities: store.cities, ownershipBefore: props.ownershipBefore }))
const groups = computed(() => projection.value.groups)
const degraded = computed(() => props.events.some(e => e.type === 'aiStatus' && isAiDegraded(e)))
const fallbackDecided = computed(() => props.events.some(
  e => e.type === 'aiStatus' && isAiDegraded(e) && typeof e.fallback === 'number',
))
const fallbackOrders = computed(() => props.events.reduce((sum, e) => {
  if (e.type !== 'aiStatus' || !isAiDegraded(e) || typeof e.fallback !== 'number') return sum
  return sum + e.fallback
}, 0))

function formatSigned(n: number): string {
  return `${n >= 0 ? '+' : ''}${round1(n)}`
}

// ─── 战局速览 ───

const snapshot = computed(() => {
  const faction = store.currentFaction
  let silverDelta: number | null = null
  let foodDelta: number | null = null
  if (faction) {
    let silver = 0
    let food = 0
    let found = false
    for (const e of props.events) {
      if (e.type !== 'economicTick') continue
      for (const entry of e.entries) {
        if (entry.faction !== faction) continue
        found = true
        silver += entry.silverDelta
        food += entry.foodDelta
      }
    }
    if (found) {
      silverDelta = round1(silver)
      foodDelta = round1(food)
    }
  }
  const captureCount = props.events.filter((e) => e.type === 'capture').length
  let criticalThreats: number | null = null
  if (faction) {
    criticalThreats = summarizeThreats(
      assessFactionThreats(
        store.cities,
        faction,
        store.relations,
        store.currentDate,
        store.turnCount,
        0,
      ),
    ).critical
  }
  return {
    visible: silverDelta !== null || captureCount > 0 || criticalThreats !== null,
    silverDelta,
    foodDelta,
    captureCount,
    criticalThreats,
  }
})

// ─── 时局新电 ───

const dispatches = computed<HistoricalEvent[]>(() => {
  let newDate: string | null = null
  for (const e of props.events) {
    if (e.type === 'dateAdvance') newDate = e.date
  }
  if (!newDate) return []
  const targetDate = newDate
  let prevDate: string | null = null
  for (const e of store.eventLog) {
    if (e.type !== 'dateAdvance') continue
    if (e.date >= targetDate) continue
    if (prevDate === null || e.date > prevDate) prevDate = e.date
  }
  const from = prevDate ?? '1931-04-01'
  return HISTORICAL_EVENTS.filter((e) => from < e.date && e.date <= targetDate)
    .sort((a, b) => b.date.localeCompare(a.date))
    .slice(0, 2)
})

function isRelatedDispatch(d: HistoricalEvent): boolean {
  return !!store.currentFaction && !!d.factions?.includes(store.currentFaction)
}

// ─── 天下大势（世界回合 AI 叙事） ───

const worldNarrative = computed<string | null>(() => {
  for (let i = props.events.length - 1; i >= 0; i--) {
    const e = props.events[i]
    if (e.type === 'narrative' && e.scope === 'world-turn' && e.aiMessage.trim()) {
      return e.aiMessage.trim()
    }
  }
  return null
})

// ─── 事件文本 ───

function eventText(e: GameEvent): string {
  return describeEvent(e, store.cities)
}

// ─── 确认 ───

function onConfirm(): void {
  emit('close')
}
</script>

<style scoped>
/* ── 整体布局：滚动区 + 固定底栏 ── */
.tsm-body {
  display: flex;
  flex-direction: column;
  max-height: 55vh;
  color: var(--ink);
  font-size: 14px;
}
.tsm-narrative {
  padding: 10px 12px;
  border-left: 3px solid var(--cinnabar);
  background: var(--paper-deep);
  border-radius: 2px;
}
.tsm-narrative-title {
  margin: 0 0 4px;
  font-family: var(--font-song);
  font-size: 13px;
  font-weight: 600;
  color: var(--cinnabar);
}
.tsm-narrative-body {
  margin: 0;
  font-size: 13px;
  line-height: 1.65;
  color: var(--ink);
  overflow-wrap: anywhere;
}

.tsm-scroll {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 16px 20px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.tsm-empty {
  text-align: center;
  color: var(--ink);
  opacity: 0.5;
  font-style: italic;
  padding: 24px 0;
}
.tsm-warning {
  border: 1px solid var(--cinnabar);
  background: var(--paper-deep);
  padding: 10px;
  line-height: 1.6;
  overflow-wrap: anywhere;
}
/* ── 战局速览 ── */
.tsm-snapshot {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 4px 14px;
  background: var(--paper-deep);
  border: 1px solid var(--line-soft, rgba(90, 70, 40, 0.35));
  padding: 8px 10px;
  font-size: 12.5px;
  line-height: 1.6;
}
.tsm-snapshot-title {
  font-family: var(--font-song);
  font-weight: 600;
  letter-spacing: 2px;
  color: var(--ink-panel);
}
.tsm-snapshot-item {
  color: var(--ink);
  white-space: nowrap;
}
.tsm-snapshot-item--danger {
  color: var(--cinnabar);
  font-weight: 600;
}
/* ── 时局新电 ── */
.tsm-dispatches {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.tsm-dispatches-title {
  font-family: var(--font-song);
  font-size: 15px;
  font-weight: 600;
  letter-spacing: 2px;
  color: var(--ink-panel);
  border-bottom: 1px solid rgba(90, 70, 40, 0.2);
  padding-bottom: 4px;
  margin: 0;
}
.tsm-dispatch {
  background: var(--paper-deep);
  border: 1px solid var(--line-soft, rgba(90, 70, 40, 0.35));
  border-left: 3px solid var(--brown-line, rgba(90, 70, 40, 0.45));
  padding: 8px 10px;
}
.tsm-dispatch--related {
  border-left-color: var(--cinnabar);
  box-shadow: 0 0 0 1px var(--cinnabar-ring, rgba(176, 74, 58, 0.33)) inset;
}
.tsm-dispatch-head {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 4px;
}
.tsm-dispatch-tag {
  display: inline-block;
  padding: 1px 7px;
  border-radius: var(--radius-sm);
  font-size: 11px;
  font-weight: 600;
  line-height: 1.6;
  background: rgba(90, 70, 40, 0.18);
  color: var(--ink-panel);
}
.tsm-dispatch--related .tsm-dispatch-tag {
  background: var(--cinnabar);
  color: #fff;
}
.tsm-dispatch-date {
  font-size: 11px;
  color: var(--ink-soft, var(--ink));
  opacity: 0.75;
}
.tsm-dispatch-related {
  font-size: 11px;
  font-weight: 600;
  color: var(--cinnabar);
}
.tsm-dispatch-title {
  font-family: var(--font-song);
  font-size: 14px;
  font-weight: 600;
  line-height: 1.5;
  color: var(--ink-panel);
  margin: 0 0 4px;
}
.tsm-dispatch-summary {
  margin: 0;
  font-size: 12.5px;
  line-height: 1.7;
  color: var(--ink);
  overflow-wrap: anywhere;
}
.tsm-details { border-top: 1px solid var(--line-soft); padding-top: 10px; font-size: 12px; }
.tsm-details summary { cursor: pointer; color: var(--ink-panel); }
.tsm-details p { margin: 8px 0; line-height: 1.6; overflow-wrap: anywhere; }
.tsm-row-text { overflow-wrap: anywhere; min-width: 0; }

/* ── 分组 ── */
.tsm-group-title {
  display: flex;
  justify-content: space-between;
  align-items: baseline;
  font-family: var(--font-song);
  font-size: 15px;
  font-weight: 600;
  color: var(--ink-panel);
  border-bottom: 1px solid rgba(90, 70, 40, 0.2);
  padding-bottom: 4px;
  margin-bottom: 4px;
  letter-spacing: 2px;
}

.tsm-group-count {
  font-size: 12px;
  font-weight: 400;
  color: var(--ink);
  opacity: 0.4;
}

/* ── 事件行 ── */
.tsm-row {
  display: flex;
  align-items: baseline;
  gap: 8px;
  padding: 3px 6px;
  border-radius: var(--radius-sm);
  font-size: 13px;
  line-height: 1.6;
}

.tsm-row:hover {
  background: rgba(139, 90, 43, 0.06);
}

.tsm-row--important {
  background: rgba(200, 80, 40, 0.06);
}

.tsm-row--important:hover {
  background: rgba(200, 80, 40, 0.1);
}

.tsm-row-badge {
  flex-shrink: 0;
  display: inline-block;
  padding: 1px 7px;
  border-radius: var(--radius-sm);
  font-size: 11px;
  font-weight: 600;
  line-height: 1.6;
  min-width: 28px;
  text-align: center;
  background: rgba(90, 70, 40, 0.15);
  color: var(--ink);
}

.tsm-row--important .tsm-row-badge {
  background: var(--cinnabar);
  color: #fff;
}

.tsm-row-text {
  flex: 1;
  color: var(--ink);
  word-break: break-all;
}

.tsm-row--important .tsm-row-text {
  font-weight: 600;
}

/* ── 底栏：固定在弹窗底部 ── */
.tsm-footer {
  flex-shrink: 0;
  display: flex;
  justify-content: flex-end;
  align-items: center;
  border-top: 1px solid rgba(90, 70, 40, 0.2);
  padding: 12px 20px 16px;
  background: var(--paper-deep);
}
</style>
