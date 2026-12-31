<template>
  <GameModal
    :visible="visible"
    title="外交"
    width="700px"
    variant="parchment"
    :z-index="2000"
    draggable
    :overlay="false"
    @close="$emit('close')"
  >
    <div class="dip-root">
      <!-- 外交关系一览：停战期内把「和平」显示为「停战至 yyyy-mm-dd」 -->
      <div v-if="relationEntries.length" class="dip-relations">
        <span
          v-for="r in relationEntries"
          :key="r.faction"
          class="dip-rel"
          :class="`dip-rel--${r.status}`"
        >
          <span class="dip-rel-name">{{ r.label }}</span>
          <span class="dip-rel-status">{{ relationText(r) }}</span>
        </span>
      </div>
      <div class="dip-tabs">
        <button :class="['dip-tab', { active: tab === 'telegram' }]" @click="tab = 'telegram'">
          电报
          <span v-if="unreadTotal > 0" class="dip-tab-badge">{{ unreadTotal > 9 ? '9+' : unreadTotal }}</span>
        </button>
        <button :class="['dip-tab', { active: tab === 'envoy' }]" @click="tab = 'envoy'">
          遣使
          <span v-if="hasEnvoyPending" class="dip-tab-badge dip-tab-badge--envoy">使者</span>
        </button>
      </div>

      <div class="dip-content">
        <TelegramTab v-show="tab === 'telegram'" @envoy="onEnvoyFromTelegram" />
        <EnvoyTab v-show="tab === 'envoy'" :prefill="envoyPrefill" />
      </div>
    </div>
  </GameModal>
</template>

<script setup lang="ts">
import { ref, computed, watch } from 'vue'
import { useGameStore } from '@/stores/game'
import { useDiplomacyBus } from '@/composables/useDiplomacyBus'
import GameModal from '@/components/ui/GameModal.vue'
import TelegramTab from '@/components/TelegramTab.vue'
import EnvoyTab from '@/components/EnvoyTab.vue'

defineProps<{ visible: boolean }>()
defineEmits<{ close: [] }>()

const store = useGameStore()
const bus = useDiplomacyBus()

const tab = ref<'telegram' | 'envoy'>('telegram')
const envoyPrefill = ref<{ targetFaction: string; intentText: string } | null>(null)

const unreadTotal = computed(() => store.unreadCount)
const hasEnvoyPending = computed(() => {
  const s = bus.currentSession.value
  return s && s.status === 'negotiating'
})

/** 外交态势条目（与总览同源：store.myDiplomacy） */
const relationEntries = computed(() => store.myDiplomacy.entries)

/** 停战冷却期是否仍在生效 */
function truceActive(r: { truceUntil?: string }): boolean {
  return !!r.truceUntil && store.currentDate < r.truceUntil
}

/** 关系 → 简略文案（停战期内显示停战截止日） */
function relationText(r: { status: string; truceUntil?: string }): string {
  if (r.status === 'war') return '交战'
  if (r.status === 'alliance') return '同盟'
  return truceActive(r) ? `停战至 ${r.truceUntil}` : '和平'
}

function onEnvoyFromTelegram(payload: { targetFaction: string; intentText: string }): void {
  envoyPrefill.value = payload
  tab.value = 'envoy'
}

watch(
  () => store.telegramRequest,
  (req) => {
    if (!req) return
    tab.value = 'telegram'
  },
)
</script>

<style scoped>
.dip-root {
  display: flex;
  flex-direction: column;
  height: 520px;
  overflow: hidden;
}

.dip-relations {
  display: flex;
  gap: 6px;
  flex-wrap: wrap;
  flex-shrink: 0;
  padding: 8px 12px;
  border-bottom: 1px solid var(--brown-line-faint, rgba(138, 109, 75, 0.22));
  max-height: 88px;
  overflow-y: auto;
}

.dip-rel {
  display: inline-flex;
  align-items: baseline;
  gap: 4px;
  padding: 2px 8px;
  border-radius: 999px;
  border: 1px solid rgba(138, 109, 75, 0.3);
  font-family: var(--font-song, serif);
  font-size: 12px;
  letter-spacing: 0.5px;
  background: rgba(255, 255, 255, 0.25);
}

.dip-rel-name {
  color: var(--ink-strong, #3f2f1c);
}

.dip-rel-status {
  color: var(--ink-soft, #7a5c38);
  font-variant-numeric: tabular-nums;
}

.dip-rel--war {
  border-color: rgba(176, 74, 58, 0.55);
}

.dip-rel--war .dip-rel-status {
  color: var(--cinnabar, #b04a3a);
}

.dip-rel--alliance {
  border-color: rgba(90, 122, 58, 0.55);
}

.dip-rel--alliance .dip-rel-status {
  color: #5a7a3a;
}

.dip-tabs {
  display: flex;
  gap: 0;
  border-bottom: 1px solid var(--brown-line-faint, rgba(138, 109, 75, 0.22));
  padding: 0 12px;
  flex-shrink: 0;
}

.dip-tab {
  position: relative;
  padding: 8px 18px;
  border: none;
  background: transparent;
  color: var(--ink-soft, #7a5c38);
  font-family: var(--font-song, serif);
  font-size: 14px;
  cursor: pointer;
  border-bottom: 2px solid transparent;
  transition: all 0.2s;
}

.dip-tab.active {
  color: var(--cinnabar, #b04a3a);
  border-bottom-color: var(--cinnabar, #b04a3a);
}

.dip-tab-badge {
  font-size: 10px;
  background: var(--cinnabar, #b04a3a);
  color: var(--paper-hi, #f1e9d3);
  padding: 0 5px;
  border-radius: 999px;
  margin-left: 4px;
  vertical-align: middle;
}

.dip-tab-badge--envoy {
  background: #96802f;
}

.dip-content {
  flex: 1;
  min-height: 0;
  overflow: hidden;
}
</style>
