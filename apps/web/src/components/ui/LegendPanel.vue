<template>
  <div class="legend" :class="{ 'is-expanded': expanded }">
    <button
      type="button"
      class="legend-toggle"
      :aria-expanded="expanded"
      @click="expanded = !expanded"
    >
      <span>图例</span>
      <span class="legend-count">{{ items.length }}</span>
      <span class="legend-chevron" aria-hidden="true">{{ expanded ? '▾' : '▸' }}</span>
    </button>
    <div v-if="expanded" class="legend-items">
      <div v-for="item in items" :key="item.label" class="legend-item">
        <span class="legend-color" :style="{ background: item.color }"></span>
        {{ item.label }}
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'

interface LegendItem {
  label: string
  color: string
}

const props = withDefaults(
  defineProps<{
    items?: LegendItem[]
  }>(),
  {
    items: () => [],
  },
)

const items = computed(() => props.items)

const expanded = ref(window.innerWidth > 900 && window.innerHeight > 820)
</script>

<style scoped>
.legend {
  position: absolute;
  bottom: 38px;
  right: 124px;
  max-width: 360px;
  padding: 8px 12px;
  background: var(--paper-panel);
  border: 1px solid rgba(138, 109, 75, 0.4);
  border-radius: var(--radius-sm);
  box-shadow:
    0 0 0 1px var(--paper-panel) inset,
    0 0 0 2px rgba(138, 109, 75, 0.4) inset,
    0 4px 14px rgba(60, 40, 15, 0.22);
  z-index: 1000;
  font-family: var(--font-kai);
  letter-spacing: 1px;
  color: var(--ink-mid);
}

/*
 * 展开态整体抬到底部常驻状态栏之上：状态栏 bottom 40px、高约 38px（占用 40–78px），
 * 展开态底边取 90px 留 12px 间隙，两块矩形不再相交；收起态小标签仍停在 38px。
 */
.legend.is-expanded {
  bottom: 90px;
}

.legend-toggle {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 2px 4px;
  border: none;
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--ink-mid);
  font: inherit;
  font-size: 13px;
  letter-spacing: 1px;
  cursor: pointer;
}

.legend-toggle:focus-visible {
  outline: 2px solid var(--cinnabar, #b04a3a);
  outline-offset: 2px;
}

.legend-count {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 20px;
  padding: 0 6px;
  border: 1px solid rgba(138, 109, 75, 0.4);
  border-radius: 999px;
  background: rgba(138, 109, 75, 0.12);
  color: var(--ink-mid);
  font-size: 11px;
  line-height: 1.5;
}

.legend-chevron {
  font-size: 10px;
  line-height: 1;
}

.legend-items {
  display: flex;
  flex-wrap: wrap;
  gap: 6px 12px;
  margin-top: 8px;
  padding-top: 8px;
  border-top: 1px solid rgba(138, 109, 75, 0.25);
}

.legend-item {
  display: flex;
  align-items: center;
  gap: 6px;
  color: var(--ink-mid);
  font-size: 12px;
}

.legend-color {
  width: 12px;
  height: 12px;
  border-radius: var(--radius-xs);
  display: inline-block;
  box-shadow: 0 0 0 1px rgba(60, 40, 15, 0.18);
}

@media (max-width: 600px) {
  .legend {
    bottom: 42px;
    left: 12px;
    right: auto;
    max-width: calc(100vw - 130px);
  }

  /* 窄屏状态栏会换行变高，展开态再抬高一点，依旧不与状态栏相交 */
  .legend.is-expanded {
    bottom: 118px;
  }
}
</style>
