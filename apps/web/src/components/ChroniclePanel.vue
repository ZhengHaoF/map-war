<template>
  <GameModal
    :visible="visible"
    title="战纪"
    width="440px"
    variant="parchment"
    :z-index="2000"
    draggable
    :overlay="false"
    @close="$emit('close')"
  >
    <div class="cp-inner">
      <!-- 统一度进度条：雪球的可见刻度 -->
      <div class="cp-progress">
        <div class="cp-progress-head">
          <span class="cp-progress-label">统一度</span>
          <span class="cp-progress-count">{{ myCities.length }} / {{ totalCities }} 城</span>
        </div>
        <div class="cp-progress-track">
          <div class="cp-progress-fill" :style="{ width: progressPct + '%' }"></div>
        </div>
      </div>

      <!-- 五 tab -->
      <div class="cp-tabs">
        <button
          v-for="t in TABS"
          :key="t.key"
          class="cp-tab"
          :class="{ active: activeTab === t.key }"
          :title="t.label"
          @click="activeTab = t.key"
        >
          <component :is="t.icon" :size="13" />
          {{ t.label }}
        </button>
      </div>

      <div class="cp-body">
        <!-- ── 扩张轨迹 ── -->
        <section v-if="activeTab === 'expansion'" class="cp-section">
          <div v-if="timeline.length === 0" class="cp-empty">
            尚未攻城略地，江山待开疆。
          </div>
          <ol v-else class="cp-timeline">
            <li v-for="(e, i) in timeline" :key="i" class="cp-tl-item" @click="focusCity(e.gb)">
              <span class="cp-tl-node"></span>
              <span class="cp-tl-date">{{ e.date.slice(0, 7) }}</span>
              <span class="cp-tl-action">克</span>
              <span class="cp-tl-name">{{ e.name }}</span>
            </li>
          </ol>
        </section>

        <!-- ── 势力沉浮 ── -->
        <section v-else-if="activeTab === 'trend'" class="cp-section">
          <div class="cp-metrics">
            <button
              v-for="m in METRICS"
              :key="m.key"
              class="cp-metric"
              :class="{ active: activeMetric === m.key }"
              @click="activeMetric = m.key"
            >
              {{ m.label }}
            </button>
          </div>
          <TrendChart :points="trendPoints" :unit="activeMetricUnit" :metric="activeMetricLabel" />
        </section>

        <!-- ── 功业 ── -->
        <section v-else-if="activeTab === 'milestone'" class="cp-section">
          <div v-for="g in tierGroups" :key="g.tier" class="cp-tier">
            <h4 class="cp-tier-title">
              {{ g.label }}
              <span class="cp-tier-count">{{ g.done }}/{{ g.items.length }}</span>
            </h4>
            <div class="cp-seals">
              <div
                v-for="m in g.items"
                :key="m.id"
                class="cp-seal"
                :class="{ sealed: !!unlocked[m.id] }"
              >
                <span class="cp-seal-stamp">{{ unlocked[m.id] ? m.sealChar : '?' }}</span>
                <span class="cp-seal-title">{{ m.title }}</span>
                <span v-if="unlocked[m.id]" class="cp-seal-date">{{ unlocked[m.id].date.slice(0, 7) }}</span>
              </div>
            </div>
          </div>
        </section>

        <!-- ── 防务（周边威胁雷达） ── -->
        <section v-else-if="activeTab === 'defense'" class="cp-section">
          <div v-if="hegemon" class="cp-hegemon" :class="'hg-' + hegemon.level" role="status">
            <strong>{{ hegemon.level === 'dominant' ? '霸主独大' : '强藩崛起' }}</strong>
            <span>{{ hegemon.label }} · 占城 {{ Math.round(hegemon.cityShare * 100) }}% / 兵力 {{ Math.round(hegemon.troopShare * 100) }}%</span>
          </div>
          <div class="cp-threat-summary">
            <span
              v-for="b in THREAT_BADGES"
              :key="b.level"
              class="cp-badge"
              :class="'lv-' + b.level"
            >
              {{ b.label }} {{ threatCounts[b.level] }}
            </span>
          </div>
          <div v-if="threats.length === 0" class="cp-empty">
            四境无事，暂无可虑之邻。
          </div>
          <ol v-else class="cp-threats">
            <li
              v-for="t in threats"
              :key="t.myGb + '>' + t.enemyGb"
              class="cp-threat"
              :class="'lv-' + t.level"
              :title="`${t.note} —— 点击定位 ${t.myName}`"
              @click="focusCity(t.myGb)"
            >
              <span class="cp-threat-level">{{ threatLevelLabel(t.level) }}</span>
              <span class="cp-threat-main">
                <span class="cp-threat-line">
                  <span class="cp-threat-city">{{ t.myName }}</span>
                  <span class="cp-threat-arrow">◂</span>
                  <span class="cp-threat-enemy">{{ t.enemyName }}</span>
                  <span class="cp-threat-owner">{{ OWNER_LABELS[t.enemyOwner] }}</span>
                </span>
                <span class="cp-threat-line cp-threat-sub">
                  <span class="cp-threat-nums">我 {{ t.myTroops }}k / 敌 {{ t.enemyTotal }}k</span>
                  <span class="cp-flag" :class="threatFlagClass(t)">{{ threatFlagLabel(t) }}</span>
                  <span v-if="!t.supplied" class="cp-flag supply">断供</span>
                </span>
              </span>
              <span class="cp-threat-ratio">×{{ t.ratio.toFixed(1) }}</span>
            </li>
          </ol>
        </section>

        <!-- ── 时局（历史电讯） ── -->
        <section v-else class="cp-section">
          <div v-if="nextDispatch" class="cp-next-hint">
            邸报未至 · {{ nextDispatch.date.slice(0, 7) }} 风云将起
          </div>
          <div v-if="dispatches.length === 0" class="cp-empty">
            时局尚静，电讯未至。
          </div>
          <template v-else>
            <article
              v-for="e in dispatches"
              :key="e.id"
              class="cp-dispatch"
              :class="{ relevant: isRelevant(e), clickable: !!e.cityGb }"
              :title="e.cityGb ? `点击定位事发之城` : e.title"
              @click="e.cityGb && focusCity(e.cityGb)"
            >
              <header class="cp-dispatch-head">
                <span class="cp-dispatch-date">{{ e.date }}</span>
                <span class="cp-dispatch-tag" :class="'tag-' + TAG_KEY[e.tag]">{{ e.tag }}</span>
                <span v-if="isRelevant(e)" class="cp-dispatch-mark">与我有关</span>
              </header>
              <h5 class="cp-dispatch-title">{{ e.title }}</h5>
              <p class="cp-dispatch-body">{{ e.summary }}</p>
            </article>
          </template>
        </section>
      </div>
    </div>
  </GameModal>
</template>

<script setup lang="ts">
import { ref, computed, type Component } from 'vue'
import { useGameStore } from '@/stores/game'
import { buildExpansionTimeline } from '@/utils/chronicle'
import { MILESTONES, MILESTONE_TIER_LABELS, type MilestoneDef } from '@/data/milestones'
import { OWNER_LABELS } from '@/data/owners'
import {
  assessFactionThreats,
  summarizeThreats,
  threatLevelLabel,
  type BorderThreat,
  type ThreatLevel,
} from '@/utils/threatAssessment'
import {
  getHistoricalEventsUpTo,
  getNextHistoricalEvent,
  type HistoricalEvent,
  type HistoricalEventTag,
} from '@/data/historicalEvents'
import { detectHegemon } from '@/utils/hegemonBalance'
import GameModal from '@/components/ui/GameModal.vue'
import TrendChart from '@/components/ui/TrendChart.vue'
import IconTimeline from '~icons/tabler/timeline'
import IconChartLine from '~icons/tabler/chart-line'
import IconRosette from '~icons/tabler/rosette'
import IconShieldExclamation from '~icons/tabler/shield-exclamation'
import IconNews from '~icons/tabler/news'

defineProps<{ visible: boolean }>()
defineEmits<{ close: [] }>()

const store = useGameStore()

type TabKey = 'expansion' | 'trend' | 'milestone' | 'defense' | 'dispatch'

const activeTab = ref<TabKey>('expansion')
const activeMetric = ref<'cityCount' | 'troops' | 'morale' | 'treasury' | 'granary'>('cityCount')

const TABS: { key: TabKey; label: string; icon: Component }[] = [
  { key: 'expansion', label: '扩张轨迹', icon: IconTimeline },
  { key: 'trend', label: '势力沉浮', icon: IconChartLine },
  { key: 'milestone', label: '功业', icon: IconRosette },
  { key: 'defense', label: '防务', icon: IconShieldExclamation },
  { key: 'dispatch', label: '时局', icon: IconNews },
]

const METRICS: { key: 'cityCount' | 'troops' | 'morale' | 'treasury' | 'granary'; label: string; unit: string }[] = [
  { key: 'cityCount', label: '城池', unit: '城' },
  { key: 'troops', label: '兵力', unit: 'k' },
  { key: 'morale', label: '士气', unit: '' },
  { key: 'treasury', label: '银库', unit: '万银' },
  { key: 'granary', label: '粮仓', unit: '万石' },
]

// ── 统一度 ──
const myCities = computed(() => store.myCities)
const totalCities = computed(() => Object.keys(store.cities).length)
const hegemon = computed(() => detectHegemon(store.cities))
const progressPct = computed(() => {
  const t = totalCities.value
  if (!t) return 0
  return Math.min(100, Math.round((myCities.value.length / t) * 100))
})

// ── 扩张轨迹 ──
const timeline = computed(() => {
  const f = store.currentFaction
  if (!f) return []
  // 倒序：最新占领在前
  return buildExpansionTimeline(store.eventLog, f, store.cities).reverse()
})

function focusCity(gb: string): void {
  store.requestFocus('city', gb)
}

// ── 势力沉浮 ──
const trendPoints = computed(() =>
  store.turnSnapshots.map((s) => ({ x: s.date, y: s[activeMetric.value] })),
)
const activeMetricLabel = computed(() => METRICS.find((m) => m.key === activeMetric.value)?.label ?? '')
const activeMetricUnit = computed(() => METRICS.find((m) => m.key === activeMetric.value)?.unit ?? '')

// ── 功业 ──
const unlocked = computed(() => store.milestonesUnlocked)

const tierGroups = computed(() => {
  const map = new Map<number, MilestoneDef[]>()
  for (const m of MILESTONES) {
    if (!map.has(m.tier)) map.set(m.tier, [])
    map.get(m.tier)!.push(m)
  }
  return [1, 2, 3]
    .filter((t) => map.has(t))
    .map((t) => ({
      tier: t as 1 | 2 | 3,
      label: MILESTONE_TIER_LABELS[t as 1 | 2 | 3],
      items: map.get(t)!,
      done: map.get(t)!.filter((m) => unlocked.value[m.id]).length,
    }))
})

// ── 防务（周边威胁雷达，只读派生） ──
const threats = computed<BorderThreat[]>(() => {
  const f = store.currentFaction
  if (!f) return []
  return assessFactionThreats(
    store.cities,
    f,
    store.relations,
    store.currentDate,
    store.turnCount,
  )
})

const threatCounts = computed(() => summarizeThreats(threats.value))

const THREAT_BADGES: { level: ThreatLevel; label: string }[] = [
  { level: 'critical', label: '危急' },
  { level: 'warning', label: '警戒' },
  { level: 'watch', label: '关注' },
]

function threatFlagLabel(t: BorderThreat): string {
  if (t.allied) return '同盟'
  if (t.truce) return '停战'
  if (t.atWar) return '交战'
  return '对峙'
}

function threatFlagClass(t: BorderThreat): string {
  if (t.allied) return 'allied'
  if (t.truce) return 'truce'
  if (t.atWar) return 'war'
  return 'peace'
}

// ── 时局（历史电讯，截至当前日期） ──
const TAG_KEY: Record<HistoricalEventTag, string> = {
  政局: 'politics',
  战事: 'war',
  民生: 'livelihood',
  外交: 'diplomacy',
}

const dispatches = computed<HistoricalEvent[]>(() => getHistoricalEventsUpTo(store.currentDate))
const nextDispatch = computed<HistoricalEvent | null>(() =>
  getNextHistoricalEvent(store.currentDate),
)

function isRelevant(e: HistoricalEvent): boolean {
  const f = store.currentFaction
  return !!f && !!e.factions?.includes(f)
}
</script>

<style scoped>
.cp-inner {
  display: flex;
  flex-direction: column;
  max-height: 70vh;
  overflow: hidden;
}

/* ── 统一度进度条 ── */
.cp-progress {
  padding: 10px 14px;
  border-bottom: 1px solid rgba(138, 109, 75, 0.22);
}
.cp-progress-head {
  display: flex;
  justify-content: space-between;
  align-items: baseline;
  margin-bottom: 6px;
}
.cp-progress-label {
  font-size: 13px;
  color: var(--ink-panel);
  font-weight: 600;
  letter-spacing: 2px;
  font-family: var(--font-xing);
}
.cp-progress-count {
  font-size: 12px;
  color: var(--ink-soft);
  font-variant-numeric: tabular-nums;
}
.cp-progress-track {
  height: 8px;
  border-radius: 4px;
  background: var(--paper-darker);
  border: 1px solid rgba(138, 109, 75, 0.35);
  overflow: hidden;
}
.cp-progress-fill {
  height: 100%;
  background: linear-gradient(to right, var(--cinnabar-soft, #c96a4e), var(--cinnabar));
  border-radius: 4px;
  transition: width 0.5s ease;
}

/* ── tabs（五枚紧凑、不换行） ── */
.cp-tabs {
  display: flex;
  flex-wrap: nowrap;
  gap: 2px;
  padding: 8px 8px 0;
  border-bottom: 1px solid rgba(138, 109, 75, 0.25);
}
.cp-tab {
  flex: 1 1 0;
  min-width: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 3px;
  padding: 7px 2px;
  background: transparent;
  border: none;
  border-bottom: 2px solid transparent;
  color: var(--ink-soft);
  font-family: var(--font-kai);
  font-size: 12px;
  letter-spacing: 0;
  white-space: nowrap;
  cursor: pointer;
  transition: color 0.15s, border-color 0.15s;
}
.cp-tab svg {
  flex-shrink: 0;
}
.cp-tab:hover {
  color: var(--ink);
}
.cp-tab.active {
  color: var(--cinnabar);
  border-bottom-color: var(--cinnabar);
  font-weight: 600;
}

.cp-body {
  flex: 1;
  overflow-y: auto;
  min-height: 0;
  padding: 12px 14px;
}

/* ── 扩张轨迹 ── */
.cp-empty {
  text-align: center;
  color: var(--ink-muted);
  font-size: 12px;
  padding: 32px 0;
}
.cp-timeline {
  list-style: none;
  margin: 0;
  padding: 4px 0 4px 6px;
}
.cp-tl-item {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 8px;
  border-radius: var(--radius-md);
  font-size: 13px;
  cursor: pointer;
  transition: background 0.12s;
  border-left: 2px solid transparent;
}
.cp-tl-item:hover {
  background: var(--paper-hi);
  box-shadow: 0 0 0 1px var(--cinnabar-ring) inset;
}
.cp-tl-node {
  flex-shrink: 0;
  width: 9px;
  height: 9px;
  border-radius: 50%;
  background: var(--cinnabar);
  box-shadow: 0 0 0 2px var(--paper-deep), 0 0 0 3px rgba(176, 74, 58, 0.35);
}
.cp-tl-date {
  flex-shrink: 0;
  font-size: 11px;
  color: var(--ink-muted);
  font-variant-numeric: tabular-nums;
}
.cp-tl-action {
  flex-shrink: 0;
  font-size: 11px;
  color: var(--cinnabar);
  font-weight: 600;
}
.cp-tl-name {
  color: var(--ink);
  letter-spacing: 1px;
}

/* ── 势力沉浮 ── */
.cp-metrics {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-bottom: 10px;
}
.cp-metric {
  padding: 3px 10px;
  border-radius: var(--radius-sm);
  border: 1px solid rgba(138, 109, 75, 0.3);
  background: var(--paper-faint);
  color: var(--ink-soft);
  font-family: var(--font-kai);
  font-size: 12px;
  cursor: pointer;
  transition: background 0.12s, color 0.12s, border-color 0.12s;
}
.cp-metric:hover {
  border-color: var(--cinnabar);
}
.cp-metric.active {
  background: var(--cinnabar);
  border-color: var(--cinnabar);
  color: var(--cinnabar-ink, #fbeee6);
  font-weight: 600;
}

/* ── 功业（印章墙） ── */
.cp-tier {
  margin-bottom: 14px;
}
.cp-tier-title {
  display: flex;
  align-items: baseline;
  gap: 6px;
  font-family: var(--font-xing);
  font-size: 13px;
  color: var(--ink-panel);
  letter-spacing: 2px;
  margin: 0 0 8px;
  padding-bottom: 4px;
  border-bottom: 1px solid rgba(138, 109, 75, 0.2);
}
.cp-tier-count {
  font-size: 11px;
  color: var(--ink-muted);
  letter-spacing: 0;
}
.cp-seals {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 8px;
}
.cp-seal {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 4px;
  padding: 8px 4px 6px;
  border: 1px dashed rgba(138, 109, 75, 0.35);
  border-radius: var(--radius-md);
  background: var(--paper-faint);
}
.cp-seal-stamp {
  width: 34px;
  height: 34px;
  display: grid;
  place-items: center;
  border-radius: 5px;
  font-family: var(--font-xing);
  font-size: 19px;
  font-weight: 600;
  border: 1.5px solid rgba(138, 109, 75, 0.45);
  color: var(--ink-muted);
  background: transparent;
}
.cp-seal.sealed {
  border-style: solid;
  border-color: rgba(176, 74, 58, 0.45);
  background: rgba(176, 74, 58, 0.06);
}
.cp-seal.sealed .cp-seal-stamp {
  background: var(--cinnabar);
  border-color: var(--cinnabar);
  color: var(--cinnabar-ink, #fbeee6);
  box-shadow: 0 0 0 2px var(--paper-deep), 0 0 0 3px rgba(176, 74, 58, 0.3);
}
.cp-seal-title {
  font-size: 11px;
  color: var(--ink-soft);
  text-align: center;
  line-height: 1.4;
}
.cp-seal.sealed .cp-seal-title {
  color: var(--ink);
  font-weight: 600;
}
.cp-seal-date {
  font-size: 10px;
  color: var(--ink-muted);
  font-variant-numeric: tabular-nums;
}

/* ── 防务（周边威胁雷达） ── */
.cp-threat-summary {
  display: flex;
  gap: 6px;
  margin-bottom: 10px;
}
.cp-badge {
  flex: 1;
  text-align: center;
  padding: 4px 6px;
  border-radius: var(--radius-sm);
  font-family: var(--font-kai);
  font-size: 12px;
  letter-spacing: 1px;
  font-variant-numeric: tabular-nums;
  border: 1px solid rgba(138, 109, 75, 0.3);
  background: var(--paper-faint);
  color: var(--ink-soft);
}
.cp-badge.lv-critical {
  border-color: rgba(176, 74, 58, 0.55);
  background: rgba(176, 74, 58, 0.12);
  color: var(--cinnabar);
  font-weight: 600;
}
.cp-badge.lv-warning {
  border-color: rgba(192, 122, 72, 0.5);
  background: rgba(192, 122, 72, 0.1);
  color: #a8642f;
}
.cp-badge.lv-watch {
  border-color: rgba(138, 109, 75, 0.35);
  color: var(--ink-muted);
}
.cp-threats {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.cp-threat {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 8px;
  border-radius: var(--radius-md);
  border: 1px solid rgba(138, 109, 75, 0.22);
  border-left-width: 3px;
  background: var(--paper-faint);
  cursor: pointer;
  transition: background 0.12s, box-shadow 0.12s;
}
.cp-threat:hover {
  background: var(--paper-hi);
  box-shadow: 0 0 0 1px var(--cinnabar-ring) inset;
}
.cp-threat.lv-critical {
  border-left-color: var(--cinnabar);
}
.cp-threat.lv-warning {
  border-left-color: #c07a48;
}
.cp-threat.lv-watch {
  border-left-color: rgba(138, 109, 75, 0.45);
}
.cp-threat-level {
  flex-shrink: 0;
  width: 34px;
  text-align: center;
  padding: 2px 0;
  border-radius: 3px;
  font-family: var(--font-kai);
  font-size: 11px;
  letter-spacing: 1px;
  border: 1px solid rgba(138, 109, 75, 0.3);
  color: var(--ink-soft);
}
.cp-threat.lv-critical .cp-threat-level {
  border-color: rgba(176, 74, 58, 0.6);
  background: rgba(176, 74, 58, 0.14);
  color: var(--cinnabar);
  font-weight: 600;
}
.cp-threat.lv-warning .cp-threat-level {
  border-color: rgba(192, 122, 72, 0.5);
  background: rgba(192, 122, 72, 0.12);
  color: #a8642f;
}
.cp-threat-main {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.cp-threat-line {
  display: flex;
  align-items: baseline;
  gap: 5px;
  min-width: 0;
}
.cp-threat-city {
  font-size: 13px;
  color: var(--ink);
  font-weight: 600;
  letter-spacing: 1px;
  white-space: nowrap;
}
.cp-threat-arrow {
  font-size: 10px;
  color: var(--ink-muted);
}
.cp-threat-enemy {
  font-size: 12px;
  color: var(--ink-soft);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.cp-threat-owner {
  font-size: 10px;
  color: var(--ink-muted);
  white-space: nowrap;
}
.cp-threat-sub {
  gap: 6px;
  font-size: 10px;
  color: var(--ink-muted);
  font-variant-numeric: tabular-nums;
}
.cp-threat-ratio {
  flex-shrink: 0;
  font-size: 12px;
  font-variant-numeric: tabular-nums;
  color: var(--ink-soft);
}
.cp-threat.lv-critical .cp-threat-ratio {
  color: var(--cinnabar);
  font-weight: 600;
}
.cp-flag {
  padding: 0 4px;
  border-radius: 2px;
  border: 1px solid rgba(138, 109, 75, 0.3);
  font-size: 10px;
  letter-spacing: 0;
  color: var(--ink-muted);
}
.cp-flag.war {
  border-color: rgba(176, 74, 58, 0.5);
  color: var(--cinnabar);
}
.cp-flag.allied {
  border-color: rgba(111, 148, 104, 0.55);
  color: #4d7a48;
}
.cp-flag.truce {
  border-color: rgba(95, 127, 166, 0.5);
  color: #4a6f96;
}
.cp-flag.supply {
  border-color: rgba(192, 122, 72, 0.55);
  color: #a8642f;
}

/* ── 时局（历史电讯） ── */
.cp-next-hint {
  margin-bottom: 10px;
  padding: 4px 8px;
  border-left: 2px dashed rgba(138, 109, 75, 0.4);
  font-family: var(--font-kai);
  font-size: 11px;
  letter-spacing: 1px;
  color: var(--ink-muted);
}
.cp-dispatch {
  margin-bottom: 8px;
  padding: 8px 10px;
  border: 1px solid rgba(138, 109, 75, 0.25);
  border-radius: var(--radius-md);
  background: var(--paper-faint);
  box-shadow: 0 1px 0 rgba(138, 109, 75, 0.12) inset;
}
.cp-dispatch.clickable {
  cursor: pointer;
  transition: background 0.12s, box-shadow 0.12s;
}
.cp-dispatch.clickable:hover {
  background: var(--paper-hi);
  box-shadow: 0 0 0 1px var(--cinnabar-ring) inset;
}
.cp-dispatch.relevant {
  border-color: rgba(176, 74, 58, 0.4);
  background: rgba(176, 74, 58, 0.05);
}
.cp-dispatch-head {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-bottom: 4px;
}
.cp-dispatch-date {
  font-size: 10px;
  color: var(--ink-muted);
  font-variant-numeric: tabular-nums;
  letter-spacing: 0;
}
.cp-dispatch-tag {
  padding: 0 5px;
  border-radius: 2px;
  font-size: 10px;
  letter-spacing: 1px;
  border: 1px solid rgba(138, 109, 75, 0.35);
  color: var(--ink-soft);
}
.cp-dispatch-tag.tag-war {
  border-color: rgba(176, 74, 58, 0.5);
  color: var(--cinnabar);
}
.cp-dispatch-tag.tag-diplomacy {
  border-color: rgba(95, 127, 166, 0.5);
  color: #4a6f96;
}
.cp-dispatch-tag.tag-livelihood {
  border-color: rgba(192, 122, 72, 0.5);
  color: #a8642f;
}
.cp-dispatch-mark {
  margin-left: auto;
  font-family: var(--font-kai);
  font-size: 10px;
  color: var(--cinnabar);
  letter-spacing: 1px;
}
.cp-dispatch-title {
  margin: 0 0 4px;
  font-family: var(--font-xing);
  font-size: 13px;
  font-weight: 600;
  letter-spacing: 1px;
  color: var(--ink-panel);
  line-height: 1.4;
}
.cp-dispatch-body {
  margin: 0;
  font-size: 12px;
  line-height: 1.65;
  color: var(--ink-soft);
  text-align: justify;
}
.cp-hegemon {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 10px;
  padding: 7px 10px;
  border-radius: 3px;
  border: 1px solid rgba(192, 122, 72, 0.45);
  background: rgba(192, 122, 72, 0.08);
  font-size: 12px;
  color: var(--ink-panel);
}
.cp-hegemon.hg-dominant {
  border-color: rgba(176, 74, 58, 0.55);
  background: rgba(176, 74, 58, 0.1);
}
.cp-hegemon strong {
  font-family: var(--font-song);
  color: var(--cinnabar);
  white-space: nowrap;
}
</style>
