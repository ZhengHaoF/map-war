<template>
  <div class="order-panel">
    <div class="op-head">
      <span class="op-seal">令</span>
      <span class="op-title">军令</span>
      <span v-if="blocked" class="op-blocked">推演中…</span>
      <button class="op-close" title="退出军令模式 (Esc)" @click="planner.setActive(false)">
        ×
      </button>
    </div>

    <!-- 指令切换 -->
    <div class="op-commands">
      <button
        v-for="c in PLANNER_COMMANDS"
        :key="c.id"
        class="op-chip"
        :class="{ active: planner.state.command === c.id }"
        :disabled="blocked"
        @click="planner.setCommand(c.id)"
      >
        {{ c.label }}
      </button>
    </div>

    <div class="op-hint">{{ currentHint }}</div>

    <!-- 收兵：列出我方攻方战线 -->
      <div v-if="planner.state.command === 'retreat'" class="op-retreat">
      <div v-if="myAttackLines.length === 0" class="op-empty">
        当前没有我方进攻中的战线
      </div>
      <div v-for="b in myAttackLines" :key="b.id" class="op-retreat-row">
        <div class="op-retreat-main">
          <span class="op-retreat-route">{{ b.fromName }} ⇢ {{ b.toName }}</span>
          <span class="op-retreat-meta">攻 {{ ownerName(b.attacker) }} · 第 {{ b.turns }} 回合</span>
        </div>
        <GameButton parchment size="small" danger :disabled="blocked" @click="onRetreat(b)">
          撤退裁决
        </GameButton>
      </div>
      <p class="op-note">撤退将交对方裁决追击损耗（与战斗卡片同一流程）。</p>
    </div>

    <!-- 点选流程：源城 / 目标城 -->
    <template v-else>
      <div class="op-picks">
        <div class="op-pick-row">
          <span class="op-pick-tag" :class="{ on: !!srcCity }">
            {{ isOneCity ? '城' : '出' }}
          </span>
          <span class="op-pick-name">{{ srcCity ? `${srcCity.name}（${ownerName(srcCity.owner)}）` : '点击地图选择' }}</span>
        </div>
        <div v-if="!isOneCity" class="op-pick-row">
          <span class="op-pick-tag" :class="{ on: !!dstCity }">的</span>
          <span class="op-pick-name">{{ dstCity ? `${dstCity.name}（${ownerName(dstCity.owner)}）` : '—' }}</span>
        </div>
      </div>

      <!-- 兵力输入 -->
      <div v-if="canInputAmount" class="op-amount">
        <div class="op-amount-head">
          <span>{{ amountLabel }}</span>
          <div class="op-amount-ctl">
            <button class="op-step" :disabled="amountModel <= 1 || blocked" @click="amountModel -= step">−</button>
            <input
              class="op-amount-input"
              type="number"
              :min="1"
              :max="maxVal"
              step="1"
              v-model.number="amountModel"
              :disabled="blocked"
            />
            <button class="op-step" :disabled="amountModel >= maxVal || blocked" @click="amountModel += step">+</button>
          </div>
        </div>
        <input
          class="op-range"
          type="range"
          :min="1"
          :max="Math.max(1, maxVal)"
          step="1"
          :value="planner.state.amount"
          :disabled="blocked"
          @input="onRangeInput"
        />
        <div class="op-amount-quick" v-if="isTroopLike">
          <button v-for="q in quickPcts" :key="q.label" :disabled="blocked" @click="amountModel = q.value">
            {{ q.label }}
          </button>
          <span class="op-max-hint">上限 {{ maxVal }}{{ unitLabel }}</span>
        </div>
        <div v-else class="op-max-hint">上限 {{ maxVal }}{{ unitLabel }}（受现状/资源约束）</div>
      </div>

      <!-- 预览 -->
      <div class="op-preview">
        <div v-for="(l, i) in preview.lines" :key="i" class="op-pv-row" :class="`tone-${l.tone ?? 'muted'}`">
          <span class="op-pv-label">{{ l.label }}</span>
          <span class="op-pv-value">{{ l.value }}</span>
        </div>
        <div v-if="!preview.ok && planner.state.sourceGb" class="op-pv-reason">
          {{ preview.reason }}
        </div>
      </div>

      <!-- P2 战前试算（仅出征） -->
      <div v-if="planner.state.command === 'attack' && forecastReady" class="op-forecast">
        <button class="op-fc-toggle" :disabled="blocked" @click="fcOpen = !fcOpen">
          {{ fcOpen ? '收起试算 ▴' : '战前试算 ▾' }}
        </button>
        <div v-if="fcOpen && forecast" class="op-fc-card">
          <div class="op-fc-summary">{{ fcSummary }}</div>
          <div class="op-fc-risk" v-if="forecast.result.riskNote">⚠ {{ forecast.result.riskNote }}</div>
          <div class="op-fc-meta">
            攻方野战 {{ forecast.atkUsed }}k（{{ forecast.extras }}）
            <template v-if="sharedPool"> · 出发城另有战线共用野战池</template>
          </div>
          <p class="op-note">
            试算按纯公式推演，不含战场突发与士气崩溃：实际战果波动属正常；增援/补兵会使守方更久。
          </p>
        </div>
      </div>

      <!-- 确认 -->
      <div class="op-actions">
        <GameButton
          parchment
          :loading="planner.state.busy"
          :disabled="!preview.ok || blocked"
          @click="onConfirm"
        >
          确认下达
        </GameButton>
        <GameButton
          parchment
          :disabled="blocked || !planner.state.sourceGb"
          @click="planner.reset()"
        >
          重选
        </GameButton>
      </div>
      <p class="op-note">下旨即立战线，战果于「结束回合」结算；Esc 取消。</p>
    </template>
  </div>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'
import GameButton from '@/components/ui/GameButton.vue'
import { useGameStore } from '@/stores/game'
import type { BattleInfo } from '@/stores/game'
import { OWNER_LABELS } from '@/data/owners'
import type { Owner } from '@/data/owners'
import { PLANNER_COMMANDS, type UseOrderPlanner } from '@/composables/useOrderPlanner'
import type { OrderResult } from '@/utils/gameOrders'
import { simulateSiege, forecastSummary } from '@/utils/battleForecast'
import { distanceBetween } from '@/utils/locationResolver'
import { expeditionFactor } from '@/utils/economy'
import { useToast } from '@/composables/useToast'
import { useAgentKernel } from '@/composables/useAgentKernel'
import { useGameScheduler } from '@/composables/useGameScheduler'

const props = defineProps<{
  planner: UseOrderPlanner
}>()

const emit = defineEmits<{
  retreat: [battle: BattleInfo]
}>()

const store = useGameStore()
const { push: pushToast } = useToast()

// 推演中闸门（世界回合或指令队列消费中）
const blocked = computed(() => {
  const kernel = useAgentKernel()
  const sched = useGameScheduler()
  return props.planner.state.busy || kernel.loading.value || sched.status.value === 'running'
})

// 嵌套 ref 需桥接为本地 computed 才能在模板解包
const preview = computed(() => props.planner.preview.value)
const myAttackLines = computed(() => props.planner.myAttackLines.value)

const isOneCity = computed(() =>
  ['deploy', 'recruit', 'fortify', 'rally'].includes(props.planner.state.command),
)
const srcCity = computed(() =>
  props.planner.state.sourceGb ? store.cities[props.planner.state.sourceGb] ?? null : null,
)
const dstCity = computed(() =>
  props.planner.state.targetGb ? store.cities[props.planner.state.targetGb] ?? null : null,
)
const maxVal = computed(() => props.planner.max.value)
const amountModel = computed<number>({
  get: () => props.planner.state.amount,
  set: (v: number) => {
    props.planner.amount.value = v
  },
})

const isTroopLike = computed(() =>
  ['attack', 'move', 'deploy', 'recruit'].includes(props.planner.state.command),
)
const unitLabel = computed(() =>
  props.planner.state.command === 'fortify' ? ' 工事点' : props.planner.state.command === 'rally' ? ' 士气点' : 'k',
)
const step = computed(() => (props.planner.state.command === 'rally' ? 5 : 1))
const amountLabel = computed(() => {
  switch (props.planner.state.command) {
    case 'attack': return '出兵兵力'
    case 'move': return '调兵数量'
    case 'deploy': return '增兵数量'
    case 'recruit': return '征兵数量'
    case 'fortify': return '工事增量'
    case 'rally': return '士气增量'
    default: return '数量'
  }
})

const canInputAmount = computed(() => {
  const cmd = props.planner.state.command
  if (cmd === 'retreat') return false
  if (isOneCity.value) return !!srcCity.value
  return !!srcCity.value && !!dstCity.value
})

const currentHint = computed(() => {
  const c = PLANNER_COMMANDS.find((x) => x.id === props.planner.state.command)
  if (!c) return ''
  if (props.planner.state.command === 'retreat') return c.hint
  if (isOneCity.value) {
    return srcCity.value ? c.hint.replace('点击己方城', '已选城后调整数量') : '点击地图上自己的城池'
  }
  if (!srcCity.value) return '先点击己方城作为出发地'
  if (!dstCity.value) return props.planner.state.command === 'attack' ? '再点击敌方/中立城作为目标' : '再点击己方目的地'
  return '填写数量后确认下达'
})

const quickPcts = computed(() => {
  const m = maxVal.value
  const mk = (label: string, v: number) => ({ label, value: Math.max(1, Math.min(m, Math.round(v))) })
  return [mk('25%', m * 0.25), mk('50%', m * 0.5), mk('100%', m)]
})

const fcOpen = ref(false)

// ── P2 战前试算（封闭战场纯公式）──
const forecast = computed(() => {
  if (props.planner.state.command !== 'attack') return null
  const from = srcCity.value
  const to = dstCity.value
  const amt = props.planner.state.amount
  if (!from || !to || !(amt > 0)) return null
  const dist = distanceBetween(from.gb, to.gb)
  const factor = dist !== null ? expeditionFactor(dist) : 1
  const extras = dist === null ? '无法测距' : `远征 ×${factor.toFixed(2)}`
  return {
    result: simulateSiege({
      atkForce: from.fieldForce + amt,
      defTroops: to.troops,
      atkMorale: from.morale,
      defMorale: to.morale,
      fort: to.fort ?? 0,
      terrain: to.terrain,
      distanceFactor: factor,
    }),
    atkUsed: from.fieldForce + amt,
    extras,
  }
})
const forecastReady = computed(() => !!forecast.value)
const fcSummary = computed(() => (forecast.value ? forecastSummary(forecast.value.result) : ''))
const sharedPool = computed(() => {
  if (!srcCity.value) return false
  const me = store.currentFaction
  if (!me) return false
  const lines = store.battles.filter(
    (b) => b.active && b.from === srcCity.value!.gb && b.attacker === me,
  )
  return lines.length > 1
})

function ownerName(o: Owner): string {
  return (OWNER_LABELS as Record<string, string>)[o] ?? String(o)
}

function onRangeInput(e: Event): void {
  const v = Number((e.target as HTMLInputElement).value)
  if (Number.isFinite(v)) props.planner.amount.value = v
}

function onRetreat(b: BattleInfo): void {
  emit('retreat', b)
}

async function onConfirm(): Promise<void> {
  const r = await props.planner.confirm()
  if (!r.ok) {
    pushToast({
      icon: 'alert-triangle',
      tone: 'error',
      title: '军令被拒',
      text: (r as OrderResult).reason ?? '未知原因',
    })
  }
  // 成功提示由 executeOrder 尾端统一弹出
}
</script>

<style scoped>
.order-panel {
  position: fixed;
  left: 16px;
  bottom: 16px;
  width: 310px;
  max-height: calc(100vh - 180px);
  display: flex;
  flex-direction: column;
  background: linear-gradient(to bottom, var(--paper-input, #f1e6cf), var(--paper-darker, #e0d0ae));
  border: 1px solid rgba(138, 109, 75, 0.45);
  border-radius: var(--radius-md, 10px);
  box-shadow: 0 6px 24px rgba(60, 40, 15, 0.25);
  font-family: var(--font-kai, serif);
  color: var(--ink, #3b2a18);
  overflow: hidden;
  z-index: 2150;
}

.op-head {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 12px;
  background: linear-gradient(to bottom, var(--paper-dark, #cbb68a), var(--paper-darker, #e0d0ae));
  border-bottom: 1px solid rgba(138, 109, 75, 0.35);
}

.op-seal {
  width: 22px;
  height: 22px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  background: var(--cinnabar, #b2322e);
  color: #f6e9d2;
  border-radius: 4px;
  font-size: 13px;
  line-height: 1;
}

.op-title {
  font-size: 15px;
  font-weight: 700;
  letter-spacing: 3px;
}

.op-blocked {
  font-size: 12px;
  color: var(--cinnabar, #b2322e);
  animation: op-blink 1s steps(2) infinite;
}

@keyframes op-blink {
  50% { opacity: 0.35; }
}

.op-close {
  margin-left: auto;
  border: none;
  background: transparent;
  color: var(--ink-soft, #6b5636);
  font-size: 18px;
  line-height: 1;
  cursor: pointer;
  padding: 0 4px;
}

.op-close:hover { color: var(--cinnabar, #b2322e); }

.op-commands {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  padding: 10px 12px 2px;
}

.op-chip {
  padding: 4px 10px;
  border: 1px solid rgba(138, 109, 75, 0.35);
  border-radius: 999px;
  background: linear-gradient(to bottom, var(--paper-hi, #f6ecd6), var(--paper-darker, #e0d0ae));
  color: var(--ink, #3b2a18);
  font-family: var(--font-kai, serif);
  font-size: 12px;
  letter-spacing: 1px;
  cursor: pointer;
}

.op-chip:hover { border-color: rgba(138, 109, 75, 0.7); }

.op-chip.active {
  background: linear-gradient(to bottom, var(--paper-dark, #cbb68a), var(--paper-darkest, #b89f6e));
  border-color: var(--cinnabar, #b2322e);
  color: var(--cinnabar-ink, #f6e9d2);
  box-shadow: 0 0 0 1px var(--cinnabar-ring, rgba(178, 58, 46, 0.5)) inset;
}

.op-chip:disabled { opacity: 0.5; cursor: not-allowed; }

.op-hint {
  padding: 6px 12px;
  font-size: 12px;
  color: var(--ink-soft, #6b5636);
  letter-spacing: 0.5px;
  border-bottom: 1px dashed var(--brown-line-faint, rgba(138, 109, 75, 0.25));
}

.op-picks { padding: 8px 12px 0; display: flex; flex-direction: column; gap: 4px; }

.op-pick-row { display: flex; align-items: center; gap: 8px; font-size: 13px; }

.op-pick-tag {
  width: 20px;
  height: 20px;
  flex-shrink: 0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: 1px solid rgba(138, 109, 75, 0.5);
  border-radius: 4px;
  color: var(--ink-muted, #8a744e);
  font-size: 11px;
}

.op-pick-tag.on { border-color: var(--cinnabar, #b2322e); color: var(--cinnabar, #b2322e); }

.op-pick-name { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }

.op-amount { padding: 10px 12px 2px; }

.op-amount-head { display: flex; justify-content: space-between; align-items: center; font-size: 13px; margin-bottom: 4px; }

.op-amount-ctl { display: flex; align-items: center; gap: 4px; }

.op-step {
  width: 22px; height: 22px;
  border: 1px solid rgba(138, 109, 75, 0.4);
  border-radius: 4px;
  background: var(--paper-hi, #f6ecd6);
  color: var(--ink, #3b2a18);
  cursor: pointer;
  line-height: 1;
}

.op-step:disabled { opacity: 0.4; cursor: not-allowed; }

.op-amount-input {
  width: 72px;
  text-align: center;
  border: 1px solid rgba(138, 109, 75, 0.45);
  border-radius: 4px;
  background: var(--paper-input, #f1e6cf);
  color: var(--ink, #3b2a18);
  font-family: inherit;
  font-size: 14px;
  padding: 2px 4px;
}

.op-range { width: 100%; accent-color: var(--cinnabar, #b2322e); margin: 6px 0 2px; }

.op-amount-quick { display: flex; gap: 6px; align-items: center; margin-top: 2px; flex-wrap: wrap; }

.op-amount-quick button {
  border: 1px solid rgba(138, 109, 75, 0.35);
  border-radius: 4px;
  background: var(--paper-hi, #f6ecd6);
  color: var(--ink, #3b2a18);
  font-size: 11px;
  padding: 2px 8px;
  cursor: pointer;
  font-family: var(--font-kai, serif);
}

.op-amount-quick button:disabled { opacity: 0.4; cursor: not-allowed; }

.op-max-hint { font-size: 11px; color: var(--ink-muted, #8a744e); }

.op-preview { padding: 8px 12px 4px; }

.op-pv-row {
  display: flex;
  justify-content: space-between;
  gap: 10px;
  padding: 3px 0;
  font-size: 12px;
  border-bottom: 1px dotted rgba(138, 109, 75, 0.18);
}

.op-pv-label { color: var(--ink-soft, #6b5636); flex-shrink: 0; }

.op-pv-value { text-align: right; min-width: 0; word-break: break-word; }

.tone-ok .op-pv-value { color: var(--cinnabar, #b2322e); font-weight: 600; }
.tone-warn .op-pv-value { color: var(--danger-ink, #a03a2e); font-weight: 600; }
.tone-muted .op-pv-value { color: var(--ink-muted, #8a744e); }

.op-pv-reason {
  margin-top: 6px;
  padding: 5px 8px;
  border: 1px dashed rgba(178, 58, 46, 0.5);
  border-radius: 4px;
  background: rgba(178, 58, 46, 0.07);
  color: var(--cinnabar, #b2322e);
  font-size: 12px;
}

.op-forecast { padding: 2px 12px; }

.op-fc-toggle {
  width: 100%;
  padding: 5px;
  border: 1px solid rgba(138, 109, 75, 0.35);
  border-radius: 6px;
  background: var(--paper-hi, #f6ecd6);
  color: var(--ink, #3b2a18);
  font-family: var(--font-kai, serif);
  font-size: 12px;
  letter-spacing: 1px;
  cursor: pointer;
}

.op-fc-toggle:disabled { opacity: 0.5; cursor: not-allowed; }

.op-fc-card {
  margin-top: 6px;
  padding: 8px 10px;
  border: 1px solid rgba(138, 109, 75, 0.35);
  border-radius: 6px;
  background: rgba(240, 229, 200, 0.5);
  font-size: 12px;
  line-height: 1.6;
}

.op-fc-summary { color: var(--ink, #3b2a18); font-weight: 600; }

.op-fc-risk { margin-top: 4px; color: var(--cinnabar, #b2322e); }

.op-fc-meta { margin-top: 2px; color: var(--ink-muted, #8a744e); font-size: 11px; }

.op-actions { display: flex; gap: 8px; padding: 10px 12px 4px; }

.op-retreat { padding: 8px 12px; max-height: 240px; overflow-y: auto; display: flex; flex-direction: column; gap: 6px; }

.op-retreat-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  border: 1px solid rgba(138, 109, 75, 0.3);
  border-radius: 6px;
  background: rgba(240, 229, 200, 0.45);
  padding: 6px 8px;
}

.op-retreat-main { display: flex; flex-direction: column; gap: 2px; min-width: 0; }

.op-retreat-route { font-size: 13px; font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }

.op-retreat-meta { font-size: 11px; color: var(--ink-muted, #8a744e); }

.op-empty { padding: 10px 0; text-align: center; color: var(--ink-muted, #8a744e); font-size: 13px; }

.op-note {
  margin: 4px 0 8px;
  font-size: 11px;
  color: var(--ink-muted, #8a744e);
  line-height: 1.5;
}
</style>
