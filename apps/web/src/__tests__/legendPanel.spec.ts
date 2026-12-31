import { afterEach, describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import LegendPanel from '@/components/ui/LegendPanel.vue'
import legendSource from '@/components/ui/LegendPanel.vue?raw'

const items = [
  { label: '国民政府', color: '#b04a3a' },
  { label: '中国共产党', color: '#c0392b' },
  { label: '奉系', color: '#2e7d6b' },
]

const originalWidth = window.innerWidth
const originalHeight = window.innerHeight

function setViewport(width: number, height: number): void {
  Object.defineProperty(window, 'innerWidth', { value: width, configurable: true })
  Object.defineProperty(window, 'innerHeight', { value: height, configurable: true })
}

function mountLegend() {
  return mount(LegendPanel, { props: { items } })
}

afterEach(() => {
  setViewport(originalWidth, originalHeight)
})

describe('LegendPanel', () => {
  it('toggle expands and collapses legend items and updates aria-expanded', async () => {
    setViewport(1440, 900)
    const wrapper = mountLegend()
    const toggle = wrapper.get('.legend-toggle')

    expect(toggle.attributes('aria-expanded')).toBe('true')
    expect(toggle.text()).toContain('图例')
    expect(toggle.text()).toContain('3')
    expect(toggle.text()).toContain('▾')
    expect(wrapper.findAll('.legend-item')).toHaveLength(3)

    await toggle.trigger('click')
    expect(toggle.attributes('aria-expanded')).toBe('false')
    expect(toggle.text()).toContain('▸')
    expect(wrapper.findAll('.legend-item')).toHaveLength(0)

    await toggle.trigger('click')
    expect(toggle.attributes('aria-expanded')).toBe('true')
    expect(toggle.text()).toContain('▾')
    expect(wrapper.findAll('.legend-item')).toHaveLength(3)

    wrapper.unmount()
  })

  it('defaults collapsed on a compact viewport', () => {
    setViewport(800, 600)
    const wrapper = mountLegend()

    expect(wrapper.get('.legend-toggle').attributes('aria-expanded')).toBe('false')
    expect(wrapper.get('.legend-toggle').text()).toContain('▸')
    expect(wrapper.findAll('.legend-item')).toHaveLength(0)

    wrapper.unmount()
  })

  it('defaults collapsed when height is compact even if width is spacious', () => {
    setViewport(1440, 720)
    const wrapper = mountLegend()

    expect(wrapper.get('.legend-toggle').attributes('aria-expanded')).toBe('false')
    expect(wrapper.findAll('.legend-item')).toHaveLength(0)

    wrapper.unmount()
  })

  it('defaults collapsed at the width boundary', () => {
    setViewport(900, 900)
    const wrapper = mountLegend()

    expect(wrapper.get('.legend-toggle').attributes('aria-expanded')).toBe('false')
    expect(wrapper.findAll('.legend-item')).toHaveLength(0)

    wrapper.unmount()
  })

  it('defaults expanded on a spacious viewport', () => {
    setViewport(1920, 1080)
    const wrapper = mountLegend()

    expect(wrapper.get('.legend-toggle').attributes('aria-expanded')).toBe('true')
    expect(wrapper.findAll('.legend-item')).toHaveLength(3)

    wrapper.unmount()
  })

  it('renders all passed items when expanded', () => {
    setViewport(1920, 1080)
    const wrapper = mountLegend()

    const rendered = wrapper.findAll('.legend-item')
    expect(rendered).toHaveLength(items.length)
    for (const [index, item] of items.entries()) {
      expect(rendered[index]!.text()).toContain(item.label)
      expect(rendered[index]!.find('.legend-color').exists()).toBe(true)
      expect(rendered[index]!.find('.legend-color').attributes('style')).toBeTruthy()
    }

    wrapper.unmount()
  })

  it('marks the expanded panel so styles can lift it above the status bar', async () => {
    setViewport(1440, 900)
    const wrapper = mountLegend()
    const toggle = wrapper.get('.legend-toggle')

    expect(wrapper.get('.legend').classes()).toContain('is-expanded')

    await toggle.trigger('click')
    expect(wrapper.get('.legend').classes()).not.toContain('is-expanded')

    wrapper.unmount()
  })

  it('puts the expanded panel above the bottom status bar (bottom 40px + 38px high)', () => {
    // jsdom 不算真实布局，直接看 SFC 源码上的定位规则：展开态底边 <= 86px，
    // 即 900-86=814 < 状态栏上沿 822，两块矩形不相交；同时收起态必须仍在 38px。
    const baseBottom = /(^|\n)\.legend \{[^}]*bottom:\s*(\d+)px/m.exec(legendSource)
    const expandedBottom = /(^|\n)\.legend\.is-expanded \{[^}]*bottom:\s*(\d+)px/m.exec(legendSource)

    expect(baseBottom?.[2]).toBe('38')
    expect(expandedBottom).not.toBeNull()
    expect(Number(expandedBottom?.[2])).toBeGreaterThanOrEqual(86)
  })
})
