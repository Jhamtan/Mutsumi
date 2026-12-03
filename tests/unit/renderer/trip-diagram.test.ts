import { afterEach, describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import { createPinia } from 'pinia'
import { nextTick } from 'vue'
import TripDiagram from '../../../src/renderer/src/components/TripDiagram.vue'

const places = ['A', 'B', 'C', 'D', 'E'].map((name) => ({ name, stayMinutes: 15 }))
const legs = places.slice(1).map(() => ({ mode: 'walk' as const, durationMinutes: 30 }))

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('TripDiagram', () => {
  it('uses a shared vertical axis only when a row can hold one station', async () => {
    let width = 900
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(() => width)
    vi.stubGlobal('ResizeObserver', undefined)
    const wrapper = mount(TripDiagram, {
      props: { startTime: null, places, legs, editable: true },
      global: { plugins: [createPinia()] }
    })
    await nextTick()

    expect(wrapper.findAll('.diagram-row')).toHaveLength(2)
    expect(wrapper.findAll('.diagram-row--reverse')).toHaveLength(1)
    expect(wrapper.findAll('.diagram-leg--inline')).toHaveLength(3)

    width = 280
    window.dispatchEvent(new Event('resize'))
    await nextTick()

    expect(wrapper.findAll('.diagram-row--single.justify-center')).toHaveLength(5)
    expect(wrapper.findAll('.diagram-row--reverse')).toHaveLength(0)
    expect(wrapper.findAll('.diagram-leg--break')).toHaveLength(4)
    await wrapper.get('button[data-testid="trip-leg-1"]').trigger('click')
    expect(wrapper.emitted('edit-leg')).toEqual([[1]])

    width = 900
    window.dispatchEvent(new Event('resize'))
    await nextTick()

    expect(wrapper.findAll('.diagram-row--single')).toHaveLength(0)
    expect(wrapper.findAll('.diagram-row--reverse')).toHaveLength(1)
  })
})
