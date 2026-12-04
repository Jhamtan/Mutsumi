import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { defineComponent, h } from 'vue'
import { createMemoryHistory, createRouter } from 'vue-router'
import type { IpcResponse, UpdateSettingsDTO, UpdateStatusDTO } from '@common/types'
import App from '../../../src/renderer/src/App.vue'
import Settings from '../../../src/renderer/src/views/Settings.vue'

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

// Native-select stand-in that forwards both v-model and change events.
const ElRadioGroupStub = defineComponent({
  props: { modelValue: { type: String, default: '' } },
  emits: ['update:modelValue', 'change'],
  setup(props, { emit, slots }) {
    return () =>
      h(
        'select',
        {
          value: props.modelValue,
          'data-testid': 'close-action',
          onChange: (event: Event) => {
            const value = (event.target as HTMLSelectElement).value
            emit('update:modelValue', value)
            emit('change', value)
          }
        },
        slots.default?.()
      )
  }
})

const ElRadioStub = defineComponent({
  props: { value: { type: String, default: '' } },
  setup(props, { slots }) {
    return () => h('option', { value: props.value }, slots.default?.())
  }
})

let api: {
  getCloseBehavior: ReturnType<typeof vi.fn>
  setCloseBehavior: ReturnType<typeof vi.fn>
  getAppInfo: ReturnType<typeof vi.fn>
  getUpdateStatus: ReturnType<typeof vi.fn>
  getUpdateSettings: ReturnType<typeof vi.fn>
  checkForUpdates: ReturnType<typeof vi.fn>
  setAutoCheck: ReturnType<typeof vi.fn>
  installUpdate: ReturnType<typeof vi.fn>
  resetWindowSize: ReturnType<typeof vi.fn>
  onUpdateStatus: ReturnType<
    typeof vi.fn<(listener: (status: UpdateStatusDTO) => void) => () => void>
  >
  onSessionRevoked: ReturnType<typeof vi.fn>
}
let listeners: Set<(status: UpdateStatusDTO) => void>
const message = { info: vi.fn(), success: vi.fn(), error: vi.fn() }

function emitStatus(status: UpdateStatusDTO) {
  listeners.forEach((listener) => listener(status))
}

function makeRouter() {
  return createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/settings', name: 'Settings', component: Settings },
      { path: '/home', component: { template: '<div />' } }
    ]
  })
}

async function mountSettings(flush = true, router = makeRouter()) {
  await router.push('/settings')
  await router.isReady()
  const pinia = createPinia()
  setActivePinia(pinia)
  const wrapper = mount(App, {
    global: {
      plugins: [pinia, router],
      stubs: {
        CloseDialog: true,
        UpdateDialog: true,
        ElRadioGroup: ElRadioGroupStub,
        ElRadio: ElRadioStub,
        ElSwitch: true
      }
    }
  })
  if (flush) await flushPromises()
  return wrapper
}

beforeEach(() => {
  listeners = new Set()
  Object.values(message).forEach((fn) => fn.mockClear())
  vi.stubGlobal('ElMessage', message)
  api = {
    getCloseBehavior: vi
      .fn()
      .mockResolvedValue({ success: true, data: { action: 'quit', remember: false } }),
    setCloseBehavior: vi.fn().mockResolvedValue({ success: true }),
    getAppInfo: vi.fn().mockResolvedValue({
      success: true,
      data: {
        name: 'Mutsumi',
        version: '1.0.0',
        repoUrl: 'https://github.com/Jhamtan/Mutsumi',
        isPackaged: true,
        updateMode: 'restart'
      }
    }),
    getUpdateStatus: vi.fn().mockResolvedValue({ success: true, data: { state: 'idle' } }),
    getUpdateSettings: vi.fn().mockResolvedValue({ success: true, data: { autoCheck: true } }),
    checkForUpdates: vi.fn(),
    installUpdate: vi.fn().mockResolvedValue({ success: true, data: null }),
    setAutoCheck: vi.fn().mockResolvedValue({ success: true, data: null }),
    resetWindowSize: vi.fn().mockResolvedValue({ success: true, data: null }),
    onSessionRevoked: vi.fn(() => () => undefined),
    onUpdateStatus: vi.fn((listener) => {
      listeners.add(listener)
      return vi.fn(() => listeners.delete(listener))
    })
  }
  ;(window as unknown as { api: unknown }).api = api
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('Settings', () => {
  it('renders without a page header', async () => {
    const wrapper = await mountSettings()
    expect(wrapper.find('.page-head').exists()).toBe(false)
    expect(wrapper.find('h1').exists()).toBe(false)
  })

  it('loads and shows the persisted close behavior', async () => {
    const wrapper = await mountSettings()
    expect(api.getCloseBehavior).toHaveBeenCalledTimes(1)
    expect(wrapper.text()).toContain('关闭应用时')
    expect(wrapper.text()).toContain('最小化至托盘')
    expect(wrapper.text()).toContain('退出')
    // The saved quit preference is selected when loading finishes.
    expect(wrapper.get<HTMLSelectElement>('[data-testid="close-action"]').element.value).toBe(
      'quit'
    )
  })

  it('persists a new close action when the selection changes', async () => {
    const wrapper = await mountSettings()
    await wrapper.get('[data-testid="close-action"]').setValue('tray')
    expect(api.setCloseBehavior).toHaveBeenCalledExactlyOnceWith({ action: 'tray' })
  })

  it('resets the window to the default size from the appearance section', async () => {
    const wrapper = await mountSettings()
    const button = wrapper.get('[data-testid="reset-window-size"]')
    expect(button.text()).toContain('重置')

    await button.trigger('click')
    await flushPromises()
    expect(api.resetWindowSize).toHaveBeenCalledTimes(1)
    expect(message.success).toHaveBeenCalledExactlyOnceWith('窗口大小已重置')
  })

  it('reports a failed window reset without leaving the button disabled', async () => {
    const reset = deferred<IpcResponse<null>>()
    api.resetWindowSize.mockReturnValueOnce(reset.promise)
    const wrapper = await mountSettings()
    const button = wrapper.get<HTMLButtonElement>('[data-testid="reset-window-size"]')

    await button.trigger('click')
    expect(button.element.disabled).toBe(true)
    await button.trigger('click')
    expect(api.resetWindowSize).toHaveBeenCalledTimes(1)

    reset.resolve({ success: false, code: 'INTERNAL_ERROR', message: '' })
    await flushPromises()
    expect(message.error).toHaveBeenCalledExactlyOnceWith('重置窗口大小失败，请重试')
    expect(button.element.disabled).toBe(false)
  })

  it('shows the downloaded update from the snapshot when no event arrives', async () => {
    api.getUpdateStatus.mockResolvedValueOnce({
      success: true,
      data: { state: 'downloaded', version: '1.1.0' }
    })
    const wrapper = await mountSettings()
    expect(wrapper.text()).toContain('新版本 v1.1.0 已下载，等待安装')
    expect(wrapper.get('.check-button').text()).toBe('重启并安装')
  })

  it('subscribes before requesting the snapshot and preserves a newer broadcast', async () => {
    const snapshot = deferred<IpcResponse<UpdateStatusDTO>>()
    api.getUpdateStatus.mockReturnValueOnce(snapshot.promise)
    const wrapper = await mountSettings(false)
    expect(api.onUpdateStatus).toHaveBeenCalledBefore(api.getUpdateStatus)

    emitStatus({ state: 'downloading', version: '1.1.0', percent: 37 })
    await flushPromises()
    expect(wrapper.text()).toContain('正在下载更新 37%')

    snapshot.resolve({ success: true, data: { state: 'checking' } })
    await flushPromises()
    expect(wrapper.text()).toContain('正在下载更新 37%')
  })

  it('does not let a late manual check response replace a downloaded update', async () => {
    const check = deferred<IpcResponse<UpdateStatusDTO>>()
    api.checkForUpdates.mockReturnValueOnce(check.promise)
    const wrapper = await mountSettings()
    const button = wrapper.get<HTMLButtonElement>('.check-button')
    await button.trigger('click')
    expect(button.element.disabled).toBe(true)
    await button.trigger('click')
    expect(api.checkForUpdates).toHaveBeenCalledTimes(1)

    emitStatus({ state: 'downloaded', version: '1.1.0' })
    check.resolve({ success: true, data: { state: 'checking' } })
    await flushPromises()
    expect(wrapper.text()).toContain('新版本 v1.1.0 已下载，等待安装')
    await wrapper.get('.check-button').trigger('click')
    expect(api.installUpdate).toHaveBeenCalledTimes(1)
  })

  it('accepts a manual check response without an event and ignores an older snapshot', async () => {
    const snapshot = deferred<IpcResponse<UpdateStatusDTO>>()
    api.getUpdateStatus.mockReturnValueOnce(snapshot.promise)
    api.checkForUpdates.mockResolvedValueOnce({ success: true, data: { state: 'not-available' } })
    const wrapper = await mountSettings()
    await wrapper.get('.check-button').trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('已是最新版本')

    snapshot.resolve({ success: true, data: { state: 'idle' } })
    await flushPromises()
    expect(wrapper.text()).toContain('已是最新版本')
  })

  it('unsubscribes before the initial reads finish and subscribes once on reentry', async () => {
    const snapshot = deferred<IpcResponse<UpdateStatusDTO>>()
    api.getUpdateStatus.mockReturnValueOnce(snapshot.promise)
    const first = await mountSettings(false)
    const unsubscribe = api.onUpdateStatus.mock.results[0].value
    expect(listeners.size).toBe(1)
    first.unmount()
    expect(unsubscribe).toHaveBeenCalledTimes(1)
    expect(listeners.size).toBe(0)

    const second = await mountSettings()
    snapshot.resolve({ success: true, data: { state: 'downloaded', version: '1.1.0' } })
    emitStatus({ state: 'downloading', version: '1.2.0', percent: 58 })
    await flushPromises()
    expect(second.text()).toContain('正在下载更新 58%')
    expect(api.onUpdateStatus).toHaveBeenCalledTimes(2)
    expect(listeners.size).toBe(1)
    second.unmount()
    expect(listeners.size).toBe(0)
  })

  it('does not replace edited preferences with late initial reads', async () => {
    const updateSettings = deferred<IpcResponse<UpdateSettingsDTO>>()
    const closeBehavior = deferred<IpcResponse<{ action: 'quit'; remember: boolean }>>()
    api.getUpdateSettings.mockReturnValueOnce(updateSettings.promise)
    api.getCloseBehavior.mockReturnValueOnce(closeBehavior.promise)
    const wrapper = await mountSettings()
    const autoCheck = wrapper.getComponent({ name: 'ElSwitch' })
    autoCheck.vm.$emit('change', false)
    const closeAction = wrapper.get<HTMLSelectElement>('[data-testid="close-action"]')
    await closeAction.setValue('tray')

    updateSettings.resolve({ success: true, data: { autoCheck: true } })
    closeBehavior.resolve({ success: true, data: { action: 'quit', remember: false } })
    await flushPromises()
    expect(autoCheck.attributes('modelvalue')).toBe('false')
    expect(closeAction.element.value).toBe('tray')
    expect(api.setAutoCheck).toHaveBeenCalledExactlyOnceWith(false)
  })
})
