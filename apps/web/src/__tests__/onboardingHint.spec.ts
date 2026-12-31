/**
 * 择势弹窗提示与自动聚焦单测。
 * 覆盖：按「名字 / 势力」缺失情况给出对应提示、两者齐备提示可开战、进入弹窗名字框自动聚焦。
 */
import { mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it } from 'vitest'
import { nextTick } from 'vue'
import OnboardingView from '@/views/OnboardingView.vue'
import { useGameStore } from '@/stores/game'
import { Owner } from '@/data/owners'

const hintOf = (wrapper: ReturnType<typeof mount>): string =>
  wrapper.get('[data-testid="onboarding-hint"]').text()

beforeEach(() => {
  useGameStore().initWorld()
})

describe('择势提示', () => {
  it('focuses the name input as soon as the panel opens', async () => {
    const wrapper = mount(OnboardingView, { attachTo: document.body })
    await nextTick()
    await nextTick()
    const input = wrapper.get('[data-testid="onboarding-name"]').element as HTMLInputElement
    expect(document.activeElement).toBe(input)
    wrapper.unmount()
  })

  it('asks for the name first when a faction is already chosen', async () => {
    const wrapper = mount(OnboardingView)
    await wrapper.get(`[data-testid="onboarding-faction-${Owner.SCC}"]`).trigger('click')
    expect(hintOf(wrapper)).toBe('请先在左侧题写将军之名')
    expect(wrapper.get('[data-testid="onboarding-enter"]').attributes('disabled')).toBeDefined()
    wrapper.unmount()
  })

  it('asks for a faction when the name is filled in', async () => {
    const wrapper = mount(OnboardingView)
    await wrapper.get('[data-testid="onboarding-name"]').setValue('赵子龙')
    expect(hintOf(wrapper)).toBe('请在右侧名录中择一势力')
    expect(wrapper.get('[data-testid="onboarding-enter"]').attributes('disabled')).toBeDefined()
    wrapper.unmount()
  })

  it('announces that the war can start once both are ready', async () => {
    const wrapper = mount(OnboardingView)
    await wrapper.get('[data-testid="onboarding-name"]').setValue('赵子龙')
    await wrapper.get(`[data-testid="onboarding-faction-${Owner.SCC}"]`).trigger('click')
    expect(hintOf(wrapper)).toBe('名号与势力俱备，可以开战')
    expect(wrapper.get('[data-testid="onboarding-enter"]').attributes('disabled')).toBeUndefined()
    // 提示区是可被读屏播报的状态区
    expect(wrapper.get('[data-testid="onboarding-hint"]').attributes('role')).toBe('status')
    wrapper.unmount()
  })
})
