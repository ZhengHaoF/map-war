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

<script lang="ts">
interface EscapeModalEntry {
  /** 生效层级：draggable 面板取托管 z-index，其余取 show 用的显式 zIndex（默认 3000） */
  getZ: () => number
  close: () => void
  isEligible: () => boolean
  seq: number
}

// 模块级共享 Escape 栈：不论挂载多少个 GameModal，window 上只挂一个 keydown 监听。
// - 注册表空（最后一个弹窗关闭/卸载）时立刻摘除监听，不留回调。
// - 谁参与 Esc 由 isEligible() 实时判定（visible && closable），
//   顺序按 getZ() 取最大，同层级按 seq（最近打开/置顶）决胜。
// - LeafletMap.vue 的 onKeyDown 在 mapCommand 进行中或 campaignVisible 时会
//   e.preventDefault()（取消地图指令 / 行军面板），EpicIntro.vue 也以捕获阶段吞掉 Esc。
//   因此这里检测到 defaultPrevented 即主动让位，两套 Escape 语义互不干扰。
const escapeStack = new Set<EscapeModalEntry>()
let escapeSeq = 0
let escapeListenerAttached = false

// 焦点落在可编辑控件里时 Esc 属于控件自身（清空/取消输入），弹窗不抢
function isEditableFocus(target: Element | null): boolean {
  if (!target) return false
  const tag = target.tagName
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true
  return (target as HTMLElement).isContentEditable === true
}

function onGlobalEscapeKeydown(e: KeyboardEvent): void {
  if (e.key !== 'Escape' || e.defaultPrevented || e.isComposing) return
  if (isEditableFocus(document.activeElement)) return
  let top: EscapeModalEntry | null = null
  let topZ = Number.NEGATIVE_INFINITY
  for (const entry of escapeStack) {
    if (!entry.isEligible()) continue
    const z = entry.getZ()
    if (!top || z > topZ || (z === topZ && entry.seq > top.seq)) {
      top = entry
      topZ = z
    }
  }
  if (!top) return
  // 只由这一个最上层实例接管：阻止默认行为后仅通知它自己关闭
  e.preventDefault()
  top.close()
}

function registerEscapeEntry(entry: EscapeModalEntry): void {
  entry.seq = ++escapeSeq
  escapeStack.add(entry)
  if (!escapeListenerAttached) {
    window.addEventListener('keydown', onGlobalEscapeKeydown)
    escapeListenerAttached = true
  }
}

function unregisterEscapeEntry(entry: EscapeModalEntry): void {
  escapeStack.delete(entry)
  if (escapeStack.size === 0 && escapeListenerAttached) {
    window.removeEventListener('keydown', onGlobalEscapeKeydown)
    escapeListenerAttached = false
  }
}
</script>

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
const { zIndex: managedZ, bringToFront: raiseZ, offsetX, offsetY } = useZIndex(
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
const escapeEntry: EscapeModalEntry = {
  getZ: () => (props.draggable ? managedZ.value : (props.zIndex ?? 3000)),
  close: () => emit('close'),
  isEligible: () => props.visible === true && props.closable !== false,
  seq: 0,
}

/** 打开 / 置顶：刷新 seq（同级按最近序决胜）并确保入栈 */
function syncEscapeEntry(): void {
  registerEscapeEntry(escapeEntry)
}

function bringToFront(): void {
  raiseZ()
  syncEscapeEntry()
}

onMounted(() => {
  window.addEventListener('resize', onResize)
  // 初始即 visible 的实例：watch 不会为初始值触发，需在挂载时入栈
  if (props.visible) syncEscapeEntry()
})

// 面板打开时重新获取最高 z-index，确保新打开的面板始终覆盖在旧面板上方
watch(
  () => props.visible,
  (v) => {
    if (!v) {
      unregisterEscapeEntry(escapeEntry)
      return
    }
    syncEscapeEntry()
    if (props.draggable) {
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
  unregisterEscapeEntry(escapeEntry)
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
