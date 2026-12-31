<template>
  <GameModal
    :visible="visible"
    title="内政 · 整备指令"
    width="440px"
    variant="parchment"
    draggable
    :overlay="false"
    :z-index="2100"
    @close="$emit('close')"
  >
    <div class="domestic-panel">
      <p class="domestic-rule">
        内政指令本地结算，无需等待推演：消耗 1 行动点与银粮，立即生效。
      </p>
      <div v-if="!store.currentFaction" class="domestic-empty">请先选择势力。</div>
      <template v-else>
        <label class="domestic-city">
          目标城
          <select v-model="cityGb" aria-label="内政目标城市">
            <option v-for="city in friendlyCities" :key="city.gb" :value="city.gb">
              {{ cityName(city.gb) }} · 驻{{ city.troops }}k · 士气{{ city.morale }} · 工事{{
                city.fort
              }}
              · 工{{ city.industry }} / 粮{{ city.food }}{{ integrationTag(city) }}
            </option>
          </select>
        </label>
        <p v-if="integrationRemaining > 0" class="domestic-integration">
          本城整合中 · 剩余 {{ integrationRemaining }} 回合，税粮产出仅 50%。
        </p>

        <div class="domestic-tabs" role="tablist" aria-label="内政动作">
          <button
            v-for="action in DOMESTIC_ACTIONS"
            :key="action.kind"
            type="button"
            role="tab"
            class="domestic-tab"
            :class="{ active: action.kind === kind }"
            :aria-selected="action.kind === kind"
            @click="selectKind(action.kind)"
          >
            {{ action.label }}
          </button>
        </div>

        <div class="domestic-amount">
          <label class="domestic-number">
            数量（{{ unitLabel }}）
            <input
              v-model.number="amount"
              type="number"
              aria-label="内政数量"
              :min="range.min"
              :max="range.max"
              :step="range.step"
            />
          </label>
          <input
            v-model.number="amount"
            class="domestic-slider"
            type="range"
            aria-label="内政数量滑杆"
            :min="range.min"
            :max="range.max"
            :step="range.step"
          />
          <div class="domestic-presets">
            <button
              v-for="preset in range.presets"
              :key="preset"
              type="button"
              class="domestic-preset"
              :class="{ selected: amount === preset }"
              @click="amount = preset"
            >
              {{ preset }}
            </button>
            <small>上限 {{ range.max }}{{ unitLabel }}</small>
          </div>
        </div>

        <div
          v-if="preview"
          class="domestic-preview"
          :class="{ blocked: !legality.ok }"
          role="status"
          aria-live="polite"
        >
          <div class="domestic-verdict">
            {{ legality.ok ? '可执行' : '不可执行' }} · 消耗 {{ preview.apCost }} 行动点
          </div>
          <p v-if="!legality.ok" class="domestic-reason">{{ legality.reason }}</p>
          <div class="domestic-cost">
            <span>银 {{ preview.cost.silver }} 万</span>
            <span>粮 {{ preview.cost.food }} 万石</span>
          </div>
          <div class="domestic-budget">
            <span>银库 {{ preview.treasuryBefore }} → {{ preview.treasuryAfter }} 万</span>
            <span>粮仓 {{ preview.granaryBefore }} → {{ preview.granaryAfter }} 万石</span>
            <span>行动点 {{ preview.apBefore }} → {{ preview.apAfter }}</span>
          </div>
          <div class="domestic-stat">
            {{ statLabel(preview.stat.field) }} {{ preview.stat.before }} → {{ preview.stat.after }}
            <small v-if="Number.isFinite(preview.stat.cap)">（上限 {{ preview.stat.cap }}）</small>
          </div>
          <ul v-if="preview.warnings.length" class="domestic-warnings">
            <li v-for="warning in preview.warnings" :key="warning.code">{{ warning.text }}</li>
          </ul>
        </div>

        <div v-if="result" class="domestic-result" :class="{ failed: !result.ok }" role="status">
          {{ result.text }}
        </div>
      </template>
    </div>
    <div class="domestic-confirm">
      <template v-if="result?.ok">
        <GameButton parchment @click="$emit('close')">完成并关闭</GameButton>
        <GameButton parchment @click="continuePreparing">继续整备</GameButton>
      </template>
      <template v-else>
        <GameButton
          v-if="store.currentFaction"
          parchment
          :disabled="!legality.ok || busy || executing"
          @click="confirm"
        >
          {{ executing ? '执行中…' : presenting ? '演出播放中…' : '确认下达' }}
        </GameButton>
        <GameButton parchment @click="$emit('close')">取消</GameButton>
      </template>
    </div>
  </GameModal>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import GameModal from '@/components/ui/GameModal.vue'
import GameButton from '@/components/ui/GameButton.vue'
import { useGameStore, type CityState } from '@/stores/game'
import { useGameScheduler } from '@/composables/useGameScheduler'
import { useAgentKernel } from '@/composables/useAgentKernel'
import { aiRequestsPending } from '@/composables/useAiChat'
import { checkLiveOrder } from '@/utils/gameplayRules'
import { occupationRemaining } from '@/utils/supply'
import { getDisplayName } from '@/data/displayNames'
import {
  DOMESTIC_ACTIONS,
  clampDomesticAmount,
  domesticRange,
  previewDomestic,
  type DomesticActionKind,
  type DomesticRange,
  type DomesticResources,
  type DomesticStatField,
} from '@/utils/domesticPreview'

const props = defineProps<{ visible: boolean; initialCityGb?: string | null }>()
defineEmits<{ close: [] }>()

const store = useGameStore()
const scheduler = useGameScheduler()
const kernel = useAgentKernel()

const cityGb = ref('')
const kind = ref<DomesticActionKind>('recruit')
const amount = ref(1)
const executing = ref(false)
const presenting = ref(false)
const result = ref<{ ok: boolean; text: string } | null>(null)

const friendlyCities = computed(() =>
  Object.values(store.cities)
    .filter((city) => city.owner === store.currentFaction)
    .sort((a, b) => a.name.localeCompare(b.name, 'zh-CN')),
)
const city = computed<CityState | undefined>(() => store.cities[cityGb.value])
const resources = computed<DomesticResources>(() => ({
  treasury: store.currentFaction ? store.getTreasury(store.currentFaction) : 0,
  granary: store.currentFaction ? store.getGranary(store.currentFaction) : 0,
  actionPoints: store.currentFaction ? store.getActionPoints(store.currentFaction) : 0,
}))
const range = computed<DomesticRange>(() =>
  city.value
    ? domesticRange(kind.value, city.value, resources.value)
    : { min: 1, max: 1, step: 1, presets: [1] },
)
const preview = computed(() =>
  city.value
    ? previewDomestic({
        kind: kind.value,
        city: city.value,
        resources: resources.value,
        turn: store.turnCount,
        amount: amount.value,
      })
    : null,
)
// Live legality: the same guard the scheduler re-runs before executing.
const legality = computed(() =>
  preview.value
    ? checkLiveOrder(preview.value.order, {
        authority: 'player',
        actor: store.currentFaction ?? undefined,
      })
    : { ok: false, reason: '请选择己方城市' },
)
const busy = computed(
  () =>
    executing.value ||
    scheduler.status.value === 'running' ||
    scheduler.queue.value.length > 0 ||
    kernel.loading.value ||
    aiRequestsPending.value > 0 ||
    store.isReplaying,
)
const unitLabel = computed(
  () => DOMESTIC_ACTIONS.find((action) => action.kind === kind.value)?.unit ?? '',
)
const integrationRemaining = computed(() =>
  city.value ? occupationRemaining(city.value, store.turnCount) : 0,
)

const cityName = (gb: string) => getDisplayName(gb) || store.cities[gb]?.name || gb
const integrationTag = (target: CityState) => {
  const remaining = occupationRemaining(target, store.turnCount)
  return remaining > 0 ? ` · 整合${remaining}回合` : ''
}
const statLabel = (field: DomesticStatField) =>
  ({ troops: '驻军', morale: '士气', industry: '工业', food: '粮产', fort: '工事' })[field]

function preferredAmount(): number {
  if (!city.value) return 1
  const current = domesticRange(kind.value, city.value, resources.value)
  return current.presets.includes(5) ? 5 : current.min
}

function selectKind(next: DomesticActionKind): void {
  kind.value = next
}

watch(
  [() => props.visible, () => props.initialCityGb, () => store.currentFaction],
  () => {
    if (!props.visible) return
    const initial = props.initialCityGb
    if (initial && store.cities[initial]?.owner === store.currentFaction) cityGb.value = initial
    else if (!cityGb.value || store.cities[cityGb.value]?.owner !== store.currentFaction)
      cityGb.value = friendlyCities.value[0]?.gb ?? ''
    amount.value = preferredAmount()
    result.value = null
  },
  { immediate: true },
)

watch([cityGb, kind], () => {
  amount.value = preferredAmount()
  result.value = null
})

watch(amount, () => {
  result.value = null
})

function continuePreparing(): void {
  result.value = null
}

async function confirm(): Promise<void> {
  const current = preview.value
  if (!current || !legality.value.ok || busy.value || executing.value) return
  const order = { ...current.order }
  const successText = `${cityName(order.gb!)} ${DOMESTIC_ACTIONS.find((a) => a.kind === current.kind)?.label} +${current.amount}${unitLabel.value}：已执行（银 ${current.cost.silver} 万、粮 ${current.cost.food} 万石、1 行动点）`
  executing.value = true
  result.value = null
  const beforeLog = store.eventLog.length
  try {
    // Same trusted path as the campaign panel: scheduler re-checks live legality before executing.
    scheduler.submit([order], { authority: 'player', actor: store.currentFaction ?? undefined })
    const advancing = scheduler.advance()
    // executeOrder commits the domain event synchronously, then awaits developCity()'s purely
    // presentational animation. Surface success as soon as that commit is visible so the panel
    // never traps the player behind a disabled spinner for the length of the animation.
    if (store.eventLog.length > beforeLog) {
      result.value = { ok: true, text: successText }
      executing.value = false
      presenting.value = true
      void advancing
        .catch(() => undefined)
        .finally(() => {
          presenting.value = false
        })
      return
    }
    await advancing
    const outcome = scheduler.executionResults.value.find((entry) => entry.order === order)
    result.value = outcome?.ok
      ? { ok: true, text: successText }
      : { ok: false, text: `未执行：${outcome?.reason ?? '队列未完成'}` }
  } catch {
    result.value = { ok: false, text: '执行异常，未完成；请检查事件日志后重试。' }
  } finally {
    executing.value = false
  }
}

defineExpose({ clamp: (value: number) => city.value ? clampDomesticAmount(kind.value, value, city.value, resources.value) : value })
</script>

<style scoped>
.domestic-panel {
  padding: 14px;
  box-sizing: border-box;
  max-height: calc(100dvh - 260px);
  overflow-y: auto;
  color: var(--ink);
  font-family: var(--font-song);
  font-size: 13px;
}
.domestic-confirm {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  padding: 12px 14px;
  border-top: 1px solid var(--brown-line);
  background: var(--paper-deep);
}
.domestic-rule {
  margin: 0 0 12px;
  color: var(--ink-soft);
  font-size: 12px;
  line-height: 1.6;
}
.domestic-empty {
  padding: 8px 0;
  color: var(--ink-soft);
  line-height: 1.7;
}
label,
.domestic-number {
  display: flex;
  flex-direction: column;
  gap: 6px;
  font-size: 12px;
  min-width: 0;
}
select,
input[type='number'] {
  box-sizing: border-box;
  width: 100%;
  min-width: 0;
  padding: 8px;
  border: 1px solid var(--brown-line);
  border-radius: 3px;
  color: var(--ink);
  background: var(--paper-input);
  font: inherit;
}
select:focus,
input:focus {
  outline: 2px solid var(--cinnabar);
  outline-offset: 1px;
}
.domestic-integration {
  margin: 8px 0 0;
  font-size: 12px;
  line-height: 1.6;
  color: var(--cinnabar);
}
.domestic-tabs {
  display: grid;
  grid-template-columns: repeat(5, 1fr);
  gap: 4px;
  margin: 12px 0;
}
.domestic-tab {
  padding: 7px 0;
  border: 1px solid var(--brown-line);
  border-radius: 3px;
  background: var(--paper-panel);
  color: var(--ink);
  font-family: var(--font-song);
  font-size: 12px;
  cursor: pointer;
}
.domestic-tab:hover {
  background: var(--paper-hi);
}
.domestic-tab.active {
  border-color: var(--cinnabar);
  background: var(--paper-hi);
  color: var(--cinnabar);
  font-weight: 600;
}
.domestic-amount {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.domestic-slider {
  width: 100%;
  accent-color: var(--cinnabar);
}
.domestic-presets {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}
.domestic-presets small {
  margin-left: auto;
  color: var(--ink-soft);
  font-size: 11px;
}
.domestic-preset {
  padding: 4px 10px;
  border: 1px solid var(--brown-line);
  border-radius: 3px;
  background: var(--paper-panel);
  color: var(--ink);
  font: inherit;
  font-size: 12px;
  cursor: pointer;
}
.domestic-preset:hover {
  background: var(--paper-hi);
}
.domestic-preset.selected {
  border-color: var(--cinnabar);
  background: var(--paper-hi);
  color: var(--cinnabar);
}
.domestic-preview {
  margin-top: 12px;
  padding: 12px;
  border: 1px solid var(--brown-line);
  background: var(--paper-hi);
  font-size: 12px;
  line-height: 1.6;
}
.domestic-preview.blocked {
  border-color: var(--cinnabar);
}
.domestic-verdict {
  font-weight: 600;
}
.domestic-reason {
  margin: 4px 0;
  color: var(--cinnabar);
}
.domestic-cost,
.domestic-budget {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 12px;
  margin-top: 6px;
}
.domestic-stat {
  margin-top: 6px;
}
.domestic-stat small {
  color: var(--ink-soft);
  font-size: 11px;
}
.domestic-warnings {
  margin: 8px 0 0;
  padding-left: 18px;
  color: var(--cinnabar);
}
.domestic-result {
  margin-top: 10px;
  padding: 10px;
  border: 1px solid var(--brown-line);
  background: var(--paper-panel);
  font-size: 12px;
  line-height: 1.6;
}
.domestic-result.failed {
  color: var(--cinnabar);
}
@media (max-width: 600px) {
  .domestic-panel {
    max-height: calc(100dvh - 180px);
  }
}
</style>
