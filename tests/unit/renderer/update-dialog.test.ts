import type { IpcResponse, UpdateInfoDTO, UpdateStatusDTO } from '@common/types'
import { useI18nStore } from '@renderer/store/i18n'
import { useUserStore } from '@renderer/store/user'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia } from 'pinia'
import { defineComponent, h, ref, watch, type PropType } from 'vue'
import { createMemoryHistory, createRouter } from 'vue-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from '../../../src/renderer/src/App.vue'
import Settings from '../../../src/renderer/src/views/Settings.vue'

const ElDialogStub = defineComponent({
  props: {
    modelValue: Boolean,
    title: { type: String, default: '' },
    showClose: Boolean,
    beforeClose: { type: Function as PropType<(done: () => void) => void>, default: undefined }
  },
  emits: ['update:modelValue'],
  setup(props, { emit, slots }) {
    const visible = ref(props.modelValue)
    watch(
      () => props.modelValue,
      (value) => (visible.value = value)
    )
    return () =>
      visible.value
        ? h('section', { 'data-testid': 'update-dialog' }, [
            h('strong', props.title),
            props.showClose
              ? h('button', {
                  'data-testid': 'close-update',
                  onClick: () =>
                    props.beforeClose?.(() => {
                      visible.value = false
                      emit('update:modelValue', false)
                    })
                })
              : null,
            slots.default?.(),
            slots.footer?.()
          ])
        : h('div')
  }
})

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

let emitStatus: (status: UpdateStatusDTO) => void
let revokeSession: () => void
const api = {
  onUpdateStatus: vi.fn<IAppApi['onUpdateStatus']>(),
  onSessionRevoked: vi.fn<IAppApi['onSessionRevoked']>(),
  getAppInfo: vi.fn<IAppApi['getAppInfo']>(),
  getUpdateStatus: vi.fn<IAppApi['getUpdateStatus']>(),
  getUpdateSettings: vi.fn<IAppApi['getUpdateSettings']>(),
  getCloseBehavior: vi.fn<IAppApi['getCloseBehavior']>(),
  installUpdate: vi.fn<IAppApi['installUpdate']>()
}
const message = { error: vi.fn() }
const downloaded = { state: 'downloaded', version: '1.1.0' } satisfies UpdateStatusDTO

beforeEach(() => {
  localStorage.clear()
  message.error.mockClear()
  emitStatus = () => undefined
  revokeSession = () => undefined
  api.onUpdateStatus.mockReset().mockImplementation((listener) => {
    emitStatus = listener
    return () => {
      emitStatus = () => undefined
    }
  })
  api.onSessionRevoked.mockReset().mockImplementation((listener) => {
    revokeSession = listener
    return () => {
      revokeSession = () => undefined
    }
  })
  api.getUpdateStatus.mockReset().mockResolvedValue({ success: true, data: { state: 'idle' } })
  api.getUpdateSettings.mockReset().mockResolvedValue({ success: true, data: { autoCheck: true } })
  api.getCloseBehavior
    .mockReset()
    .mockResolvedValue({ success: true, data: { action: 'tray', remember: false } })
  api.installUpdate.mockReset().mockResolvedValue({ success: true, data: null })
  vi.stubGlobal('api', api)
  vi.stubGlobal('ElMessage', message)
})

afterEach(() => {
  vi.unstubAllGlobals()
})

async function mountShell(
  mode: UpdateInfoDTO['updateMode'] = 'restart',
  installOnQuit = mode === 'restart'
) {
  api.getAppInfo.mockReset().mockResolvedValue({
    success: true,
    data: {
      name: 'Mutsumi',
      version: '1.0.2',
      repoUrl: 'https://github.com/Jhamtan/Mutsumi',
      isPackaged: true,
      updateMode: mode,
      installOnQuit
    }
  })
  const EmptyView = { template: '<div />' }
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/home', component: EmptyView, meta: { requiresAuth: true } },
      { path: '/login', component: EmptyView },
      { path: '/settings', component: Settings }
    ]
  })
  await router.push('/home')
  const pinia = createPinia()
  useI18nStore(pinia).locale = 'en'
  const wrapper = mount(App, {
    global: {
      plugins: [router, pinia],
      stubs: {
        CloseDialog: true,
        ElDialog: ElDialogStub,
        ElSwitch: true,
        ElRadioGroup: true,
        ElRadio: true
      }
    }
  })
  await flushPromises()
  return { wrapper, router, pinia }
}

describe('application update dialog', () => {
  it('shows progress and never reopens a hidden download, but still shows the ready notice', async () => {
    const { wrapper } = await mountShell()
    emitStatus({ state: 'available', version: '1.1.0' })
    await flushPromises()
    expect(wrapper.text()).toContain('Update 1.1.0 available')
    expect(wrapper.get('progress').attributes('value')).toBe('0')
    emitStatus({ state: 'downloading', percent: 42 })
    await flushPromises()
    expect(wrapper.text()).toContain('Downloading 42%')
    expect(wrapper.get('progress').attributes('value')).toBe('42')

    await wrapper.get('[data-testid="close-update"]').trigger('click')
    emitStatus({ state: 'downloading', version: '1.1.0', percent: 80 })
    await flushPromises()
    expect(wrapper.find('[data-testid="update-dialog"]').exists()).toBe(false)

    emitStatus(downloaded)
    await flushPromises()
    // A model update emitted by a leaving animation cannot dismiss the newer ready notice.
    wrapper.getComponent(ElDialogStub).vm.$emit('update:modelValue', false)
    await flushPromises()
    expect(wrapper.text()).toContain('Version 1.1.0 is downloaded and ready to install.')
    expect(api.installUpdate).not.toHaveBeenCalled()
  })

  it('restores a download snapshot, clamps its progress, and can continue in the background', async () => {
    api.getUpdateStatus.mockResolvedValueOnce({
      success: true,
      data: { state: 'downloading', percent: 132 }
    })
    const { wrapper } = await mountShell()
    expect(wrapper.text()).toContain('Downloading 100%')
    await wrapper.get('[data-testid="dismiss-update"]').trigger('click')
    emitStatus({ state: 'downloading', version: '1.1.0', percent: 40 })
    await flushPromises()
    expect(wrapper.find('[data-testid="update-dialog"]').exists()).toBe(false)
  })

  it('lets a newer event outrank an older startup snapshot', async () => {
    const pending = deferred<IpcResponse<UpdateStatusDTO>>()
    api.getUpdateStatus.mockReturnValueOnce(pending.promise)
    const { wrapper } = await mountShell()
    expect(api.onUpdateStatus).toHaveBeenCalledBefore(api.getUpdateStatus)
    emitStatus({ state: 'downloading', version: '1.1.0', percent: 20 })
    pending.resolve({ success: true, data: downloaded })
    await flushPromises()
    expect(wrapper.text()).toContain('Downloading 20%')
    expect(wrapper.find('[data-testid="install-update"]').exists()).toBe(false)
  })

  it.each(['dismiss-update', 'close-update'])(
    'defers installation with %s and keeps Settings install available after session recovery',
    async (dismiss) => {
      api.getUpdateStatus.mockResolvedValueOnce({ success: true, data: downloaded })
      const { wrapper, router } = await mountShell()
      expect(wrapper.get('[data-testid="install-update"]').text()).toBe('Restart and install')
      expect(wrapper.text()).toContain('the next time you quit normally, without reopening')
      await wrapper.get(`[data-testid="${dismiss}"]`).trigger('click')
      revokeSession()
      emitStatus(downloaded)
      await flushPromises()
      expect(router.currentRoute.value.path).toBe('/login')
      expect(wrapper.find('[data-testid="update-dialog"]').exists()).toBe(false)
      expect(api.installUpdate).not.toHaveBeenCalled()

      await router.push('/settings')
      await flushPromises()
      expect(api.onUpdateStatus).toHaveBeenCalledOnce()
      expect(wrapper.get('.check-button').text()).toBe('Restart and install')
      wrapper.unmount()

      // A tray hide keeps this renderer; a reload or unsuccessful update makes a new one.
      const reopened = await mountShell()
      for (const status of [
        { state: 'available', version: downloaded.version },
        { state: 'downloading', version: downloaded.version, percent: 90 },
        downloaded
      ] satisfies UpdateStatusDTO[]) {
        emitStatus(status)
        await flushPromises()
        expect(reopened.wrapper.find('[data-testid="update-dialog"]').exists()).toBe(false)
      }
      expect(api.installUpdate).not.toHaveBeenCalled()

      await reopened.router.push('/settings')
      await flushPromises()
      await reopened.wrapper.get('.check-button').trigger('click')
      expect(api.installUpdate).toHaveBeenCalledOnce()
      reopened.wrapper.unmount()
    }
  )

  it('keeps the ready dialog visible when download finishes in the same cycle as close', async () => {
    const { wrapper } = await mountShell()
    emitStatus({ state: 'downloading', version: '1.1.0', percent: 99 })
    await flushPromises()
    const close = wrapper.get('[data-testid="close-update"]').trigger('click')
    emitStatus(downloaded)
    await close
    expect(wrapper.get('[data-testid="install-update"]').text()).toBe('Restart and install')
    wrapper.unmount()
  })

  it('shows a new version after reload even when the previous version was deferred', async () => {
    const first = await mountShell()
    emitStatus(downloaded)
    await flushPromises()
    await first.wrapper.get('[data-testid="dismiss-update"]').trigger('click')
    first.wrapper.unmount()

    api.getUpdateStatus.mockResolvedValueOnce({
      success: true,
      data: { ...downloaded, version: '1.2.0' }
    })
    const reopened = await mountShell()
    expect(reopened.wrapper.text()).toContain('Version 1.2.0 is downloaded and ready to install.')
    reopened.wrapper.unmount()
  })

  it('does not advertise automatic installation for a non-Windows restart build', async () => {
    const { wrapper } = await mountShell('restart', false)
    emitStatus(downloaded)
    await flushPromises()
    expect(wrapper.text()).toContain('will not install the update when you quit normally')
    wrapper.unmount()
  })

  it('only offers the release link on a manual-install build', async () => {
    const { wrapper } = await mountShell('manual')
    emitStatus({ state: 'available', version: '1.1.0' })
    await flushPromises()
    expect(wrapper.text()).toContain('This macOS build cannot install updates in the app.')
    expect(wrapper.find('progress').exists()).toBe(false)
    expect(wrapper.find('[data-testid="install-update"]').exists()).toBe(false)
    expect(wrapper.get('[data-testid="update-dialog"] a').attributes('href')).toBe(
      'https://github.com/Jhamtan/Mutsumi/releases/latest'
    )
  })

  it('reports an automatic download failure once even after the dialog has been hidden', async () => {
    const { wrapper } = await mountShell()
    emitStatus({ state: 'downloading', version: '1.1.0', percent: 50 })
    await flushPromises()
    await wrapper.get('[data-testid="dismiss-update"]').trigger('click')
    emitStatus({ state: 'error', message: 'raw download error' })
    emitStatus({ state: 'error', message: 'raw download error' })
    await flushPromises()
    expect(message.error).toHaveBeenCalledExactlyOnceWith(
      'The download failed. Check for updates again in Settings.'
    )
    expect(wrapper.find('[data-testid="update-dialog"]').exists()).toBe(false)
  })

  it('flushes drafts, prevents duplicate installation, and handles failure after IPC acceptance', async () => {
    const { wrapper, pinia } = await mountShell('quit')
    const flush = vi.fn()
    useUserStore(pinia).registerDraftFlusher(flush)
    emitStatus(downloaded)
    await flushPromises()
    const install = wrapper.get<HTMLButtonElement>('[data-testid="install-update"]')
    expect(install.text()).toBe('Quit and install')
    await install.trigger('click')
    await flushPromises()
    await install.trigger('click')
    expect(flush).toHaveBeenCalledBefore(api.installUpdate)
    expect(api.installUpdate).toHaveBeenCalledOnce()
    expect(install.element.disabled).toBe(true)

    const failure = { ...downloaded, message: 'raw install error' }
    emitStatus(failure)
    emitStatus(failure)
    await flushPromises()
    expect(install.element.disabled).toBe(false)
    expect(message.error).toHaveBeenCalledExactlyOnceWith(
      'Could not start installing the update. Please try again.'
    )
    expect(wrapper.text()).not.toContain('raw install error')
  })

  it('does not repeat an install failure reported by both an event and IPC', async () => {
    const pending = deferred<IpcResponse<null>>()
    api.installUpdate.mockReturnValueOnce(pending.promise)
    const { wrapper } = await mountShell()
    emitStatus(downloaded)
    await flushPromises()
    const install = wrapper.get<HTMLButtonElement>('[data-testid="install-update"]')
    await install.trigger('click')
    emitStatus({ ...downloaded, message: 'raw install failure' })
    pending.resolve({ success: false, code: 'UPDATE_INSTALL_FAILED', message: 'raw rejection' })
    await flushPromises()
    expect(install.element.disabled).toBe(false)
    expect(message.error).toHaveBeenCalledOnce()
  })

  it('reports a rejected install invoke and keeps the explicit retry available', async () => {
    api.installUpdate.mockRejectedValueOnce(new Error('unavailable'))
    const { wrapper } = await mountShell()
    emitStatus(downloaded)
    await flushPromises()
    const install = wrapper.get<HTMLButtonElement>('[data-testid="install-update"]')
    await install.trigger('click')
    await flushPromises()
    expect(install.element.disabled).toBe(false)
    expect(message.error).toHaveBeenCalledExactlyOnceWith(
      'Could not start installing the update. Please try again.'
    )
  })
})
