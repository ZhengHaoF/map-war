/**
 * GameModal UI/无障碍单测
 * 覆盖：role="dialog" + aria-label 渲染、关闭控件为语义化 <button> 并发出 close、
 * 可拖拽面板的离屏 initX/initY 被钳位回视口内。
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import GameModal from '@/components/ui/GameModal.vue'

const originalWidth = window.innerWidth
const originalHeight = window.innerHeight

function setViewport(width: number, height: number): void {
  Object.defineProperty(window, 'innerWidth', { value: width, configurable: true })
  Object.defineProperty(window, 'innerHeight', { value: height, configurable: true })
}

function mountModal(props: Record<string, unknown>) {
  return mount(GameModal, {
    props: { visible: true, ...props },
    slots: { default: '弹窗内容' },
    global: { stubs: { Teleport: true } },
  })
}

beforeEach(() => {
  // 固定 800x600：钳位上限为 x <= 640（800-160）、y <= 536（600-64）
  setViewport(800, 600)
})

afterEach(() => {
  setViewport(originalWidth, originalHeight)
})

describe('GameModal dialog 语义', () => {
  it('渲染 role="dialog" 并以 title 作为 aria-label', () => {
    const wrapper = mountModal({ title: '外交' })
    const dialog = wrapper.get('.modal')
    expect(dialog.attributes('role')).toBe('dialog')
    expect(dialog.attributes('aria-label')).toBe('外交')
    wrapper.unmount()
  })

  it('未提供 title 时不渲染 aria-label', () => {
    const wrapper = mountModal({})
    const dialog = wrapper.get('.modal')
    expect(dialog.attributes('role')).toBe('dialog')
    expect(dialog.attributes('aria-label')).toBeUndefined()
    wrapper.unmount()
  })
})

describe('GameModal 关闭按钮', () => {
  it('关闭控件是带 aria-label 的 <button>，点击发出 close', async () => {
    const wrapper = mountModal({ title: '外交' })
    const close = wrapper.get('.modal-close')
    expect(close.element.tagName).toBe('BUTTON')
    expect(close.attributes('type')).toBe('button')
    expect(close.attributes('aria-label')).toBe('关闭弹窗')
    await close.trigger('click')
    expect(wrapper.emitted('close')).toHaveLength(1)
    wrapper.unmount()
  })
})

describe('GameModal 可拖拽面板视口钳位', () => {
  it('离屏 initX/initY 被钳位到视口内（含负坐标收敛到 8px 边距）', () => {
    const offscreen = mountModal({
      title: '面板',
      draggable: true,
      cascadeOffset: false,
      initX: 5000,
      initY: 5000,
    })
    const offscreenStyle = offscreen.get('.modal').attributes('style')
    expect(offscreenStyle).toContain('left: 640px')
    expect(offscreenStyle).toContain('top: 536px')
    offscreen.unmount()

    const negative = mountModal({
      title: '面板',
      draggable: true,
      cascadeOffset: false,
      initX: -100,
      initY: -50,
    })
    const negativeStyle = negative.get('.modal').attributes('style')
    expect(negativeStyle).toContain('left: 8px')
    expect(negativeStyle).toContain('top: 8px')
    negative.unmount()
  })
})

function pressEscape(init: KeyboardEventInit = {}): KeyboardEvent {
  const event = new KeyboardEvent('keydown', {
    key: 'Escape',
    cancelable: true,
    ...init,
  })
  window.dispatchEvent(event)
  return event
}

describe('GameModal Escape 逐层关窗栈', () => {
  it('单个可见可关闭弹窗按 Escape 发出 close', () => {
    const wrapper = mountModal({ title: '单窗', zIndex: 2000 })
    const event = pressEscape()
    expect(event.defaultPrevented).toBe(true)
    expect(wrapper.emitted('close')).toHaveLength(1)
    wrapper.unmount()
  })

  it('双弹窗叠放时按 Escape 仅关闭 z-index 更高者', async () => {
    const lower = mountModal({ title: '下层', zIndex: 2000 })
    const upper = mountModal({ title: '上层', zIndex: 2500 })

    pressEscape()
    expect(upper.emitted('close')).toHaveLength(1)
    expect(lower.emitted('close')).toBeUndefined()

    await upper.setProps({ visible: false })
    pressEscape()
    expect(lower.emitted('close')).toHaveLength(1)

    upper.unmount()
    lower.unmount()
  })

  it('closable: false 的弹窗不会被 Escape 关闭', () => {
    const locked = mountModal({ title: '锁定', zIndex: 3000, closable: false })
    pressEscape()
    expect(locked.emitted('close')).toBeUndefined()
    locked.unmount()
  })

  it('已 defaultPrevented 的 Escape 主动让位（兼容 mapCommand）', () => {
    const wrapper = mountModal({ title: '让位', zIndex: 2000 })
    const event = new KeyboardEvent('keydown', { key: 'Escape', cancelable: true })
    event.preventDefault()
    window.dispatchEvent(event)
    expect(wrapper.emitted('close')).toBeUndefined()
    wrapper.unmount()
  })

  it('焦点在输入框或文本域时 Escape 不关闭弹窗', () => {
    const wrapper = mountModal({ title: '输入', zIndex: 2000 })
    const input = document.createElement('input')
    document.body.appendChild(input)
    input.focus()
    pressEscape()
    expect(wrapper.emitted('close')).toBeUndefined()
    input.remove()

    const textarea = document.createElement('textarea')
    document.body.appendChild(textarea)
    textarea.focus()
    pressEscape()
    expect(wrapper.emitted('close')).toBeUndefined()
    textarea.remove()

    wrapper.unmount()
  })

  it('卸载最后一个弹窗后清理监听不报错且不遗留回调', () => {
    const wrapper = mountModal({ title: '清理', zIndex: 2000 })
    wrapper.unmount()
    const event = pressEscape()
    expect(event.defaultPrevented).toBe(false)
  })
})
