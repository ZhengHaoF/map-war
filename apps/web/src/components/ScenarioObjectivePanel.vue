<template>
  <GameModal
    :visible="visible"
    :title="modalTitle"
    width="420px"
    variant="parchment"
    :z-index="2200"
    :overlay="false"
    @close="$emit('close')"
  >
    <section class="scenario-panel">
      <template v-if="isScc">
      <p>川军示范战役：以昭通为支点，先站稳，再谋扩张。</p>
      <template v-if="status">
        <div class="scenario-goal" role="status">{{ status.goal }}</div>
        <ol class="scenario-steps">
          <li v-for="step in status.steps" :key="step.label" :class="{ done: step.done }">
            <span>{{ step.done ? '已达成' : '待完成' }}</span>
            <strong>{{ step.label }}</strong>
            <small>{{ step.detail }}</small>
          </li>
        </ol>
        <p v-if="status.completed" class="scenario-complete">
          战役完成。完成记录保留，你仍可继续全国沙盘。
        </p>
        <p v-else>整合结束后的完整回合才计入守住进度；读档会恢复已有进度。</p>
      </template>
      <template v-else>
        <ol class="scenario-intro">
          <li>夺取昭通</li>
          <li>完成整合，保有宜宾并连通补给</li>
          <li>再连续守住三个完整回合</li>
        </ol>
        <GameButton parchment :disabled="store.currentFaction !== Owner.SCC" @click="start"
          >开始西南战役</GameButton
        >
      </template>
      <small
        >可选目标，不改变全国胜负，不发额外银粮；已有存档也可开始，守住进度从开始后计算。</small
      >
      </template>
      <section v-if="factionGoal" class="faction-goal" aria-label="势力战略目标">
        <div class="fg-head">
          <div>
            <h3 class="fg-title">{{ factionGoal.def.title }}</h3>
            <p class="fg-subtitle">{{ factionGoal.def.subtitle }}</p>
          </div>
          <span class="fg-count">{{ factionGoal.completedCount }}/{{ factionGoal.totalSteps }}</span>
        </div>
        <div class="fg-progress">
          <div class="fg-progress-head">
            <span class="fg-progress-label">战略进度</span>
            <span class="fg-progress-count">{{ factionGoal.progressPct }}%</span>
          </div>
          <div class="fg-progress-track">
            <div class="fg-progress-fill" :style="{ width: factionGoal.progressPct + '%' }"></div>
          </div>
        </div>
        <ol class="fg-steps">
          <li
            v-for="step in factionGoal.steps"
            :key="step.id"
            :class="{ done: step.done }"
          >
            <span class="fg-seal" :class="{ sealed: step.done }">{{
              step.done ? '✓' : '○'
            }}</span>
            <span class="fg-step-body">
              <strong>{{ step.label }}</strong>
              <small>{{ step.description }}</small>
              <small class="fg-progress-text">{{ step.progressText }}</small>
            </span>
          </li>
        </ol>
        <p v-if="factionGoal.completed" class="fg-complete">
          战略目标全部达成。此为只读目标，不改变全国胜负。
        </p>
        <small v-else class="fg-note">中期战略目标只读展示，随当前局势实时变化，不发额外银粮。</small>
      </section>
      <p v-else-if="!isScc" class="fg-hint">请先选择势力，再查看其战略目标。</p>
    </section>
  </GameModal>
</template>
<script setup lang="ts">
import { computed } from 'vue'
import { useGameStore } from '@/stores/game'
import { Owner, OWNER_LABELS } from '@/data/owners'
import { SOUTHWEST_SCENARIO } from '@/utils/scenarioObjective'
import { evaluateFactionGoals } from '@/utils/factionGoals'
import GameModal from '@/components/ui/GameModal.vue'
import GameButton from '@/components/ui/GameButton.vue'
defineProps<{ visible: boolean }>()
defineEmits<{ close: [] }>()
const store = useGameStore()
const status = computed(() => store.scenarioStatus)
const isScc = computed(() => store.currentFaction === Owner.SCC)
const modalTitle = computed(() =>
  isScc.value
    ? '西南战役 · 战略目标'
    : store.currentFaction
      ? `战略目标 · ${OWNER_LABELS[store.currentFaction]}`
      : '战略目标',
)
const factionGoal = computed(() => {
  const faction = store.currentFaction
  return faction
    ? evaluateFactionGoals(faction, store.cities, store.turnCount, store.getTreasury(faction))
    : null
})
function start() {
  store.applyEvent({ type: 'scenarioStarted', id: SOUTHWEST_SCENARIO, faction: Owner.SCC })
}
</script>
<style scoped>
.scenario-panel {
  padding: 16px;
  color: var(--ink);
  font-size: 13px;
  line-height: 1.6;
  max-height: 70vh;
  overflow-y: auto;
}
.scenario-panel p {
  margin: 0 0 12px;
}
.scenario-panel > small {
  display: block;
  margin-top: 12px;
  color: var(--ink-soft);
}
.scenario-goal {
  padding: 8px 10px;
  background: var(--paper);
  border: 1px solid var(--line-soft);
  font-family: var(--font-song);
}
.scenario-steps {
  list-style: none;
  padding: 0;
  margin: 12px 0;
  display: grid;
  gap: 12px;
}
.scenario-steps li {
  padding: 10px;
  border-left: 3px solid var(--cinnabar);
  background: var(--paper);
}
.scenario-steps li.done {
  border-left-color: #5a7a6a;
}
.scenario-steps span {
  font-size: 11px;
  color: var(--ink-soft);
  margin-right: 8px;
}
.scenario-steps strong {
  font-weight: 600;
}
.scenario-steps small {
  display: block;
  color: var(--ink-soft);
  margin-top: 4px;
}
.scenario-intro {
  padding-left: 22px;
  margin: 0 0 16px;
}
.scenario-complete {
  color: #45604e;
}
/* ── 全势力中期战略目标（只读，印章/进度条与 ChroniclePanel 同法） ── */
.faction-goal {
  margin-top: 16px;
  padding: 12px;
  border: 1px solid rgba(138, 109, 75, 0.25);
  border-radius: var(--radius-md);
  background: var(--paper-faint);
  box-shadow: 0 1px 0 rgba(138, 109, 75, 0.12) inset;
}
.fg-head {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: 10px;
}
.fg-title {
  margin: 0 0 4px;
  font-family: var(--font-xing);
  font-size: 15px;
  font-weight: 600;
  letter-spacing: 2px;
  color: var(--ink-panel);
}
.fg-subtitle {
  margin: 0;
  font-size: 12px;
  line-height: 1.6;
  color: var(--ink-soft);
}
.fg-count {
  flex-shrink: 0;
  font-size: 12px;
  color: var(--ink-soft);
  font-variant-numeric: tabular-nums;
}
.fg-progress {
  margin-top: 10px;
}
.fg-progress-head {
  display: flex;
  justify-content: space-between;
  align-items: baseline;
  margin-bottom: 6px;
}
.fg-progress-label {
  font-size: 12px;
  color: var(--ink-panel);
  font-weight: 600;
  letter-spacing: 2px;
  font-family: var(--font-xing);
}
.fg-progress-count {
  font-size: 12px;
  color: var(--ink-soft);
  font-variant-numeric: tabular-nums;
}
.fg-progress-track {
  height: 8px;
  border-radius: 4px;
  background: var(--paper-darker);
  border: 1px solid rgba(138, 109, 75, 0.35);
  overflow: hidden;
}
.fg-progress-fill {
  height: 100%;
  background: linear-gradient(to right, var(--cinnabar-soft, #c96a4e), var(--cinnabar));
  border-radius: 4px;
  transition: width 0.5s ease;
}
.fg-steps {
  list-style: none;
  padding: 0;
  margin: 12px 0 0;
  display: grid;
  gap: 10px;
}
.fg-steps li {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  padding: 8px 4px;
  border-bottom: 1px dashed rgba(138, 109, 75, 0.25);
}
.fg-steps li.done {
  border-bottom-style: solid;
  border-bottom-color: rgba(176, 74, 58, 0.35);
}
.fg-seal {
  flex-shrink: 0;
  width: 32px;
  height: 32px;
  display: grid;
  place-items: center;
  border-radius: 5px;
  font-family: var(--font-xing);
  font-size: 16px;
  font-weight: 600;
  border: 1.5px dashed rgba(138, 109, 75, 0.45);
  color: var(--ink-muted);
  background: transparent;
}
.fg-seal.sealed {
  border-style: solid;
  border-color: var(--cinnabar);
  background: var(--cinnabar);
  color: var(--cinnabar-ink, #fbeee6);
  box-shadow:
    0 0 0 2px var(--paper-deep),
    0 0 0 3px rgba(176, 74, 58, 0.3);
}
.fg-step-body {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}
.fg-step-body strong {
  font-weight: 600;
}
.fg-step-body small {
  color: var(--ink-soft);
  line-height: 1.55;
}
.fg-steps li.done .fg-step-body strong {
  color: #45604e;
}
.fg-progress-text {
  font-variant-numeric: tabular-nums;
  color: var(--cinnabar);
}
.fg-steps li.done .fg-progress-text {
  color: #45604e;
}
.fg-complete {
  margin: 12px 0 0;
  color: #45604e;
}
.fg-note {
  display: block;
  margin-top: 12px;
  color: var(--ink-soft);
}
.fg-hint {
  color: var(--ink-soft);
}
</style>
