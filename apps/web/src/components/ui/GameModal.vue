<template>
  <Teleport defer to="body">
    <Transition name="modal">
      <div
        v-if="visible"
        class="modal-overlay"
        :class="{ transparent: overlay === false }"
        :style="{ zIndex: props.draggable ? managedZ : (zIndex ?? 3000) }"
        @click.self="closable ? $emit('close') : undefined"
      >
        <div
          class="modal"
          role="dialog"
          :aria-label="title || undefined"
          :class="{ draggable, parchment: variant === 'parchment' }"
          :style="modalStyle"
          @mousedown="onModalMouseDown"
        >
          <div class="modal-header" :class="{ draggable }" @mousedown.prevent="onDragStart">
            <div class="modal-title-wrapper">
              <slot name="title">
                <span class="modal-title">{{ title }}</span>
              </slot>
            </div>
            <button v-if="closable" type="button" class="modal-close" aria-label="关闭弹窗" @click="onCloseClick">&times;</button>
          </div>
          <div class="modal-body">
            <slot />
          </div>
        </div>
      </div>
    </Transition>
  </Teleport>
</template>

<script setup lang="ts">
import { ref, computed, watch, onMounted, onUnmounted } from 'vue'
import { useZIndex } from '@/composables/useZIndex'

const props = withDefaults(
  defineProps<{
    visible?: boolean
    title?: string
    minWidth?: string
    width?: string
    draggable?: boolean
    overlay?: boolean
    closable?: boolean
    initX?: number
    initY?: number
    /** Explicit-position panels may opt out of automatic cascade displacement. */
    cascadeOffset?: boolean
    /** 弹窗层级，避免多个弹窗共用 3000 时互相遮挡可点区域 */
    zIndex?: number
    /** 主题变体：dark 为默认深色，parchment 为古籍/羊皮纸风格 */
    variant?: 'dark' | 'parchment'
  }>(),
  {
    overlay: true,
    draggable: false,
    visible: false,
    closable: true,
    variant: 'dark',
    cascadeOffset: true,
  },
)

const emit = defineEmits<{
  close: []
}>()

// 层级管理：draggable 面板自动获取递增 z-index，支持点击置顶
// draggable 面板忽略外部传入的 zIndex，强制走 counter 递增，确保新面板始终高于旧面板
const { zIndex: managedZ, bringToFront, offsetX, offsetY } = useZIndex(
  props.draggable ? undefined : props.zIndex,
)

// 纯钳位：拖拽/层叠/初始位置一律不得把面板标题栏推出视口外（x 保留至少 160px 可见宽、y 保留 64px），
// 否则面板一旦 off-screen 便再也拖不回来。窗口尺寸小于该下限时收敛到 8px 边距。
function clampPosition(x: number, y: number): { x: number; y: number } {
  const maxX = Math.max(8, window.innerWidth - 160)
  const maxY = Math.max(8, window.innerHeight - 64)
  return {
    x: Math.min(Math.max(x, 8), maxX),
    y: Math.min(Math.max(y, 8), maxY),
  }
}

const initialPos = clampPosition(
  (props.initX ?? 160) + (props.cascadeOffset ? offsetX : 0),
  (props.initY ?? 160) + (props.cascadeOffset ? offsetY : 0),
)
const posX = ref(initialPos.x)
const posY = ref(initialPos.y)
const viewportWidth = ref(window.innerWidth)
function onResize(): void {
  viewportWidth.value = window.innerWidth
  const clamped = clampPosition(posX.value, posY.value)
  posX.value = clamped.x
  posY.value = clamped.y
}
onMounted(() => window.addEventListener('resize', onResize))

// 面板打开时重新获取最高 z-index，确保新打开的面板始终覆盖在旧面板上方
watch(
  () => props.visible,
  (v) => {
    if (v && props.draggable) {
      bringToFront()
      const clamped = clampPosition(posX.value, posY.value)
      posX.value = clamped.x
      posY.value = clamped.y
    }
  },
)
let dragStartX = 0
let dragStartY = 0
let dragOrigX = 0
let dragOrigY = 0
let isDragging = false

const modalStyle = computed<Record<string, string>>(() => {
  const style: Record<string, string> = { minWidth: props.minWidth ?? '280px' }
  if (props.width) {
    style.width = props.width
  }
  if (props.draggable) {
    style.position = 'fixed'
    style.left = posX.value + 'px'
    style.top = posY.value + 'px'
    style.transform = 'none'
  }
  if (viewportWidth.value <= 600) {
    style.minWidth = '0'
    style.maxWidth = 'calc(100vw - 24px)'
    style.maxHeight = 'calc(100dvh - 24px)'
    style.overflowY = 'auto'
    if (props.draggable) {
      style.left = '12px'
      style.top = '12px'
    }
  }
  return style
})

function onModalMouseDown(): void {
  if (props.draggable) {
    bringToFront()
  }
}

function onDragStart(e: MouseEvent): void {
  if (!props.draggable) return
  bringToFront()
  isDragging = true
  dragStartX = e.clientX
  dragStartY = e.clientY
  dragOrigX = posX.value
  dragOrigY = posY.value
  window.addEventListener('mousemove', onDragMove)
  window.addEventListener('mouseup', onDragEnd)
}

function onDragMove(e: MouseEvent): void {
  if (!isDragging) return
  const clamped = clampPosition(
    dragOrigX + (e.clientX - dragStartX),
    dragOrigY + (e.clientY - dragStartY),
  )
  posX.value = clamped.x
  posY.value = clamped.y
}

function onDragEnd(): void {
  isDragging = false
  cleanDragListeners()
}

function cleanDragListeners(): void {
  window.removeEventListener('mousemove', onDragMove)
  window.removeEventListener('mouseup', onDragEnd)
}

onUnmounted(() => {
  cleanDragListeners()
  window.removeEventListener('resize', onResize)
})

function onCloseClick(): void {
  console.log('[GameModal] close button clicked')
  emit('close')
}
</script>

<style scoped>
.modal-overlay {
  position: fixed;
  inset: 0;
  background: rgba(0, 0, 0, 0.5);
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: 3000;
}

.modal-overlay.transparent {
  background: transparent;
  pointer-events: none;
}

.modal {
  background: rgba(20, 20, 40, 0.97);
  border: 1px solid rgba(255, 255, 255, 0.15);
  border-radius: var(--radius-lg);
  backdrop-filter: blur(16px);
  box-shadow: 0 8px 32px rgba(0, 0, 0, 0.6);
  pointer-events: auto;
  /* 高度兜底：矮屏（720p/768p）下弹窗不得溢出视口底部被裁剪；内容过长时由 .modal-body 滚动，
     已有内部滚动区的面板（如 CampaignPanel 的 calc(100dvh - 260px)）高度远小于此上限，不会双重滚动。 */
  max-height: calc(100dvh - 32px);
  display: flex;
  flex-direction: column;
}

.modal.draggable {
  pointer-events: auto;
}

.modal-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-shrink: 0;
  padding: 16px 20px;
  border-bottom: 1px solid rgba(255, 255, 255, 0.1);
}

.modal-header.draggable {
  cursor: grab;
  user-select: none;
}

.modal-header.draggable:active {
  cursor: grabbing;
}

/* 古籍/羊皮纸主题 */
.modal.parchment {
  background: var(--paper-deep);
  border: 1px solid var(--brown-line);
  border-radius: var(--radius-xs);
  box-shadow:
    0 0 0 1px var(--brown-deep) inset,
    0 0 0 4px var(--paper-deep) inset,
    0 0 0 5px var(--brown-deep) inset,
    0 12px 40px rgba(0, 0, 0, 0.5);
  color: var(--ink-darkest);
}

.modal.parchment .modal-header {
  border-bottom: 1px solid rgba(90, 70, 40, 0.25);
  padding: 14px 20px;
  background: linear-gradient(to bottom, var(--paper-head), var(--paper-head2));
}

.modal.parchment .modal-title {
  color: var(--ink-panel);
  font-family: var(--font-song);
  letter-spacing: 4px;
  font-size: 16px;
}

.modal.parchment .modal-close {
  color: var(--brown);
}

.modal.parchment .modal-close:hover {
  color: var(--cinnabar);
}

.modal.parchment .modal-body {
  padding: 0;
  background:
    radial-gradient(circle at 20% 30%, rgba(120, 80, 40, 0.04) 0%, transparent 40%),
    radial-gradient(circle at 80% 70%, rgba(120, 80, 40, 0.04) 0%, transparent 40%),
    var(--paper-deep);
}

.modal-title-wrapper {
  display: flex;
  align-items: center;
  gap: 8px;
}

.modal-title {
  color: #fff;
  font-size: 18px;
  font-weight: bold;
}

.modal-close {
  background: transparent;
  border: none;
  padding: 0 4px;
  font: inherit;
  color: #888;
  font-size: 22px;
  cursor: pointer;
  line-height: 1;
  transition: color 0.15s;
}

.modal-close:hover {
  color: #fff;
}

.modal-close:focus-visible {
  outline: 2px solid var(--cinnabar);
  outline-offset: 2px;
  border-radius: var(--radius-xs);
}

.modal-body {
  padding: 12px 20px 20px;
  min-height: 0;
  overflow-y: auto;
}

/* ── 物质化入场（Apple §7 / §12）：遮罩淡入 + 弹窗缩放+模糊，原路退场 ──
   用独立 `scale` 属性而非 transform，避免与 draggable Modal 的内联 transform:none 冲突。 */
.modal-enter-active,
.modal-leave-active {
  transition: opacity 0.22s ease;
}
.modal-enter-active .modal,
.modal-leave-active .modal {
  transition:
    scale 0.24s cubic-bezier(0.34, 1.32, 0.64, 1),
    filter 0.22s ease,
    opacity 0.22s ease;
}
.modal-enter-from,
.modal-leave-to {
  opacity: 0;
}
.modal-enter-from .modal,
.modal-leave-to .modal {
  scale: 0.96;
  filter: blur(8px);
  opacity: 0;
}
.modal-enter-to .modal,
.modal-leave-from .modal {
  scale: 1;
  filter: blur(0);
  opacity: 1;
}

@media (prefers-reduced-motion: reduce) {
  .modal-enter-active,
  .modal-leave-active {
    transition: opacity 0.2s ease !important;
  }
  .modal-enter-from .modal,
  .modal-leave-to .modal {
    scale: 1 !important;
    filter: none !important;
    opacity: 0 !important;
  }
}
</style>
