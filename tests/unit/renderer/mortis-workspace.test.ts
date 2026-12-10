import { createPinia } from 'pinia'
import { defineComponent, h } from 'vue'
import { createMemoryHistory, RouterView } from 'vue-router'
import { flushPromises, mount } from '@vue/test-utils'
import { describe, expect, it, vi } from 'vitest'
import type {
  MusicMigrationProgress,
  MusicMigrationResult,
  PlaybackSnapshotDTO
} from '@common/music'
import type { IpcResponse } from '@common/types'
import createRouter from '@renderer/config/router'

const ok = <T>(data: T): IpcResponse<T> => ({ success: true, data })
const user = { id: 7, name: 'Listener', email: 'music@example.test', createdAt: '', updatedAt: '' }
const favorites = { id: 12, name: 'Favorites', kind: 'favorites', trackIds: [] }
const initialStorage = {
  root: 'C:\\Music',
  defaultRoot: 'C:\\Music',
  isDefault: true,
  available: true
}

function setupBridge(queueTrackIds: number[]) {
  let report: ((progress: MusicMigrationProgress) => void) | undefined
  const snapshot: PlaybackSnapshotDTO = {
    state: {
      trackId: null,
      playlistId: null,
      queueTrackIds,
      positionSeconds: 0,
      volume: 1,
      mode: 'sequential',
      revision: 1
    },
    isPlaying: false,
    media: null,
    mediaError: null
  }
  const unsubscribe = vi.fn()
  const api = {
    getCurrentUser: vi.fn().mockResolvedValue(ok(user)),
    getCloseBehavior: vi.fn().mockResolvedValue(ok({ action: 'tray', remember: false })),
    getUpdateSettings: vi.fn().mockResolvedValue(ok({ autoCheck: false })),
    music: {
      getPlayback: vi.fn().mockResolvedValue(ok(snapshot)),
      controlPlayback: vi.fn().mockResolvedValue(ok(snapshot)),
      listPlaylists: vi.fn().mockResolvedValue(ok([favorites])),
      getTracks: vi.fn().mockResolvedValue(ok([])),
      onPlaybackChanged: vi.fn(() => () => undefined),
      getStorage: vi.fn().mockResolvedValue(ok(initialStorage)),
      chooseStorage: vi.fn().mockResolvedValue(ok('D:\\Audio')),
      migrateStorage: vi.fn(),
      onStorageProgress: vi.fn((listener: (progress: MusicMigrationProgress) => void) => {
        report = listener
        return unsubscribe
      })
    }
  }
  const message = { success: vi.fn(), warning: vi.fn(), error: vi.fn() }
  vi.stubGlobal('ElMessage', message)
  ;(window as unknown as { api: unknown }).api = api
  return {
    api,
    message,
    unsubscribe,
    progress: (update: MusicMigrationProgress) => report?.(update)
  }
}

async function mountWorkspace(start: string, queue: number[] = []) {
  const bridge = setupBridge(queue)
  const pinia = createPinia()
  const router = createRouter(pinia, createMemoryHistory())
  await router.push(start)
  await router.isReady()
  const wrapper = mount(defineComponent({ render: () => h(RouterView) }), {
    global: {
      plugins: [pinia, router],
      stubs: {
        PlayerBar: true,
        ElTooltip: { template: '<span><slot /></span>' },
        ElRadioGroup: true,
        ElRadio: true,
        ElSwitch: true
      }
    }
  })
  await flushPromises()
  return { ...bridge, router, wrapper }
}

describe('Mortis workspace routing and storage settings', () => {
  it('guards the independent music routes with the existing sign-in flow', async () => {
    const { api } = setupBridge([])
    api.getCurrentUser.mockResolvedValue({ success: false, code: 'AUTH_REQUIRED' })
    const router = createRouter(createPinia(), createMemoryHistory())
    await router.push('/mortis/history')
    expect(router.currentRoute.value).toMatchObject({
      name: 'Login',
      query: { redirect: '/mortis/history' }
    })
  })

  it('switches modes from Home and Settings without placing the player in the scrolling content', async () => {
    const { router, wrapper } = await mountWorkspace('/home', [9])
    const player = () => wrapper.find('[data-testid="workspace-player"]')
    expect(player().exists()).toBe(true)
    expect(wrapper.find('main [data-testid="workspace-player"]').exists()).toBe(false)
    const entry = wrapper.get('main a[href="/mortis"]')
    expect(entry.text()).toContain('切换到Mortis')
    await entry.trigger('click')
    await vi.waitFor(() => expect(router.currentRoute.value.name).toBe('MortisDiscover'))
    const sidebar = wrapper.get('aside')
    expect(sidebar.text()).toContain('Mortis')
    expect(sidebar.find('nav a[href="/home"]').exists()).toBe(false)
    expect(sidebar.get('nav a[href="/mortis/discover"]').classes()).toContain('bg-nav-active')
    expect(sidebar.get('nav a[href="/mortis/playlists/12"]').text()).toContain('我喜欢')
    expect(sidebar.get('[data-testid="workspace-bottom-nav"]').findAll('a')).toHaveLength(1)
    await sidebar.get('.collapse-toggle').trigger('click')
    expect(sidebar.classes()).toContain('collapsed')
    expect(sidebar.get('nav a[href="/mortis/discover"]').attributes('aria-label')).toBe(
      '发现与搜索'
    )
    await sidebar.get('a[href="/mortis/settings"]').trigger('click')
    await vi.waitFor(() => expect(router.currentRoute.value.name).toBe('MortisSettings'))
    const switchButton = () => wrapper.get('[data-testid="switch-workspace"]')
    await vi.waitFor(() => expect(switchButton().text()).toBe('现在是Mortis，切换为Mutsumi'))
    await switchButton().trigger('click')
    await vi.waitFor(() => expect(router.currentRoute.value.name).toBe('Settings'))
    await vi.waitFor(() => expect(switchButton().text()).toBe('现在是Mutsumi，切换为Mortis'))
    expect(player().exists()).toBe(true)
    await switchButton().trigger('click')
    await vi.waitFor(() => expect(router.currentRoute.value.name).toBe('MortisSettings'))
  })

  it('waits for native selection and confirmation, then reports verified migration and refreshes the root', async () => {
    const { wrapper, api, progress, message, unsubscribe, router } =
      await mountWorkspace('/mortis/settings')
    let complete!: (result: IpcResponse<MusicMigrationResult>) => void
    api.music.migrateStorage.mockReturnValue(
      new Promise<IpcResponse<MusicMigrationResult>>((resolve) => {
        complete = resolve
      })
    )
    const root = () => wrapper.get('[data-testid="music-storage-root"]').text()
    expect(root()).toBe('C:\\Music')
    await wrapper.get('[data-testid="music-storage-choose"]').trigger('click')
    await flushPromises()
    expect(api.music.migrateStorage).not.toHaveBeenCalled()
    await wrapper.get('input[value="copy"]').setValue(true)
    await wrapper.get('[data-testid="music-storage-migrate"]').trigger('click')
    expect(api.music.migrateStorage).toHaveBeenCalledExactlyOnceWith({
      parent: 'D:\\Audio',
      mode: 'copy'
    })
    const status: MusicMigrationProgress = {
      phase: 'copying',
      total: 4,
      copied: 1,
      skipped: 1,
      removed: 0,
      failed: 0
    }
    progress(status)
    await flushPromises()
    expect(wrapper.get('progress').attributes('value')).toBe('50')
    const target = 'D:\\Audio\\mutsumi-music-dev'
    api.music.getStorage.mockResolvedValue(
      ok({ ...initialStorage, root: target, isDefault: false })
    )
    complete(ok({ ...status, root: target, phase: 'done', copied: 3, issues: [] }))
    await flushPromises()
    expect(root()).toBe(target)
    expect(message.success).toHaveBeenCalledOnce()
    expect(wrapper.find('progress').exists()).toBe(false)
    await router.push('/home')
    await flushPromises()
    expect(unsubscribe).toHaveBeenCalledOnce()
  })
})
