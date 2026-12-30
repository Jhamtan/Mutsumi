import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { defineComponent, h, reactive } from 'vue'
import { createMemoryHistory, createRouter, RouterView } from 'vue-router'
import type {
  BilibiliCandidateDTO,
  BilibiliPageDTO,
  BilibiliPreviewDTO,
  MusicApi,
  MusicPlaylistDTO,
  MusicTrackDTO
} from '@common/music'
import type { IpcResponse, UserDTO } from '@common/types'
import { useI18nStore } from '@renderer/i18n'
import { useUserStore } from '@renderer/store/user'
import Discover from '@renderer/views/mortis/Discover.vue'
import Library from '@renderer/views/mortis/Library.vue'
import Playlists from '@renderer/views/mortis/Playlists.vue'
import PlaylistDetail from '@renderer/views/mortis/PlaylistDetail.vue'
import History from '@renderer/views/mortis/History.vue'

const shared = vi.hoisted(() => ({
  refreshPlaylists: vi.fn(),
  refreshPlayback: vi.fn(),
  rememberTracks: vi.fn(),
  playTracks: vi.fn(),
  playPreview: vi.fn()
}))
let music: typeof shared & { playlists: MusicPlaylistDTO[]; preview: BilibiliPreviewDTO | null }
vi.mock('@renderer/store/music', () => ({ useMusicStore: () => music }))
const confirm = vi.fn()
const close = vi.fn()
const api = {
  searchBilibili: vi.fn<MusicApi['searchBilibili']>(),
  resolveBilibili: vi.fn<MusicApi['resolveBilibili']>(),
  confirmBilibili: vi.fn<MusicApi['confirmBilibili']>(),
  openBilibiliSource: vi.fn<MusicApi['openBilibiliSource']>(),
  listTracks: vi.fn<MusicApi['listTracks']>(),
  updateMetadata: vi.fn<MusicApi['updateMetadata']>(),
  importTracks: vi.fn<MusicApi['importTracks']>(),
  removeTracks: vi.fn<MusicApi['removeTracks']>(),
  listPlaylists: vi.fn<MusicApi['listPlaylists']>(),
  getTracks: vi.fn<MusicApi['getTracks']>(),
  createPlaylist: vi.fn<MusicApi['createPlaylist']>(),
  renamePlaylist: vi.fn<MusicApi['renamePlaylist']>(),
  reorderPlaylist: vi.fn<MusicApi['reorderPlaylist']>(),
  removeFromPlaylist: vi.fn<MusicApi['removeFromPlaylist']>(),
  deletePlaylist: vi.fn<MusicApi['deletePlaylist']>(),
  listHistory: vi.fn<MusicApi['listHistory']>(),
  clearHistory: vi.fn<MusicApi['clearHistory']>(),
  getLyrics: vi.fn<MusicApi['getLyrics']>(),
  requestLyrics: vi.fn<MusicApi['requestLyrics']>(),
  searchLyrics: vi.fn<MusicApi['searchLyrics']>(),
  markLyricsInstrumental: vi.fn<MusicApi['markLyricsInstrumental']>(),
  saveLyrics: vi.fn<MusicApi['saveLyrics']>(),
  onLyricsChanged: vi.fn<MusicApi['onLyricsChanged']>()
}

const date = '2026-03-05T10:00:00.000Z'
const user: UserDTO = {
  id: 7,
  name: 'Mortis Listener',
  email: 'mortis@example.test',
  createdAt: date,
  updatedAt: date
}
const bvid = 'BV1GJ411x7h7'
const candidate: BilibiliCandidateDTO = {
  bvid,
  cid: 10,
  page: 1,
  title: 'Wind rehearsal',
  rawTitle: 'Wind rehearsal',
  originalTitle: 'Wind rehearsal',
  translatedTitle: 'Wind rehearsal',
  artist: 'Band',
  metadataSource: 'fallback',
  album: null,
  durationSeconds: 120,
  coverUrl: null,
  sourceUrl: 'https://www.bilibili.com/video/BV1GJ411x7h7?p=1'
}
function track(
  id: number,
  title: string,
  source: MusicTrackDTO['source'] = 'local'
): MusicTrackDTO {
  return {
    id,
    title,
    rawTitle: source === 'bilibili' ? candidate.rawTitle : null,
    originalTitle: null,
    translatedTitle: null,
    metadataSource: null,
    source,
    artist: 'Test Artist',
    album: null,
    durationSeconds: 121,
    sourceUrl: source === 'bilibili' ? candidate.sourceUrl : null,
    bvid: source === 'bilibili' ? bvid : null,
    cid: source === 'bilibili' ? 10 : null,
    page: source === 'bilibili' ? 1 : null,
    coverUrl: null,
    sizeBytes: 123,
    codec: null,
    bitrate: null,
    sampleRate: null,
    channels: null,
    createdAt: date,
    updatedAt: date
  }
}
const first = track(1, 'Quiet Room')
const second = track(2, 'City Lights', 'bilibili')
const favorites: MusicPlaylistDTO = {
  id: 7,
  name: 'Built-in value',
  kind: 'favorites',
  trackIds: [2]
}
const custom: MusicPlaylistDTO = { id: 8, name: 'Evening', kind: 'custom', trackIds: [1, 2] }
const emptyPage = defineComponent({ setup: () => () => h('div') })
function reply<T>(data: T): IpcResponse<T> {
  return { success: true, data }
}
function candidates(items: BilibiliCandidateDTO[], page = 1, hasMore = false) {
  return reply({ items, page, hasMore })
}
function deferred<T>() {
  let resolve!: (result: T) => void
  const promise = new Promise<T>((done) => {
    resolve = done
  })
  return { promise, resolve }
}
function selector(testId: string) {
  return `[data-testid="${testId}"]`
}

async function open(path: string) {
  const pinia = createPinia()
  setActivePinia(pinia)
  const session = useUserStore(pinia)
  session.setUser(user)
  useI18nStore(pinia).locale = 'en'
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/mortis/discover', name: 'MortisDiscover', component: Discover },
      { path: '/mortis/library', name: 'MortisLibrary', component: Library },
      { path: '/mortis/playlists', name: 'MortisPlaylists', component: Playlists },
      {
        path: '/mortis/playlists/:playlistId',
        name: 'MortisPlaylist',
        component: PlaylistDetail,
        props: true
      },
      { path: '/mortis/history', name: 'MortisHistory', component: History },
      { path: '/login', component: emptyPage }
    ]
  })
  await router.push(path)
  await router.isReady()
  const wrapper = mount(RouterView, {
    global: { plugins: [pinia, router], stubs: { Teleport: true } }
  })
  await flushPromises()
  return { wrapper, router, session }
}

beforeEach(() => {
  for (const mock of Object.values(api)) mock.mockReset()
  confirm.mockReset().mockResolvedValue('confirm')
  for (const mock of Object.values(shared)) mock.mockReset()
  music = reactive({ ...shared, playlists: [favorites, custom], preview: null })
  shared.refreshPlaylists.mockResolvedValue(undefined)
  shared.refreshPlayback.mockResolvedValue(undefined)
  shared.playTracks.mockResolvedValue(true)
  api.listTracks.mockResolvedValue(reply({ items: [first, second], nextOffset: null }))
  api.listPlaylists.mockResolvedValue(reply([favorites, custom]))
  api.openBilibiliSource.mockResolvedValue(reply(null))
  vi.stubGlobal('api', { music: api })
  vi.stubGlobal('ElMessageBox', { confirm, close })
})
afterEach(() => vi.unstubAllGlobals())

describe('Mortis content views', () => {
  it('uses inclusive keyword filters and ignores a superseded response', async () => {
    const old = deferred<IpcResponse<BilibiliPageDTO>>()
    api.searchBilibili
      .mockReturnValueOnce(old.promise)
      .mockResolvedValueOnce(candidates([candidate]))
    const { wrapper } = await open('/mortis/discover')
    const form = wrapper.get(selector('mortis-discover-form'))
    await wrapper.get(selector('mortis-duration-min')).setValue('120')
    await wrapper.get(selector('mortis-duration-max')).setValue('120')
    await wrapper.get(selector('mortis-discover-input')).setValue('winter')
    await form.trigger('submit')
    await wrapper.get(selector('mortis-discover-input')).setValue('spring')
    await form.trigger('submit')
    await flushPromises()
    old.resolve(candidates([{ ...candidate, title: 'Previous query result' }]))
    await flushPromises()
    expect(api.searchBilibili).toHaveBeenLastCalledWith({
      keyword: 'spring',
      minSeconds: 120,
      maxSeconds: 120,
      page: 1
    })
    expect(wrapper.text()).toContain(candidate.title)
    expect(wrapper.text()).not.toContain('Previous query result')
    await wrapper.get(selector('mortis-candidate-source')).trigger('click')
    expect(api.openBilibiliSource).toHaveBeenCalledExactlyOnceWith({ bvid, page: 1 })
  })

  it('keeps pagination when filtering a whole page and resolves multipart rows before previewing', async () => {
    const unpaged = { ...candidate, page: null, cid: null }
    const longer = {
      ...candidate,
      page: 2,
      cid: 11,
      title: 'Longer part',
      rawTitle: 'Longer part',
      originalTitle: 'Longer part',
      translatedTitle: 'Longer part',
      durationSeconds: 130
    }
    api.resolveBilibili
      .mockResolvedValueOnce(candidates([{ ...unpaged, durationSeconds: 10 }], 1, true))
      .mockResolvedValueOnce(candidates([unpaged], 2, true))
      .mockResolvedValueOnce(candidates([candidate, longer]))
    const { wrapper } = await open('/mortis/discover')
    await wrapper.get(selector('mortis-mode-collection')).trigger('click')
    await wrapper.get(selector('mortis-discover-input')).setValue('335')
    await wrapper.get(selector('mortis-duration-min')).setValue('20')
    await wrapper.get(selector('mortis-discover-form')).trigger('submit')
    await flushPromises()
    expect(wrapper.text()).toContain('More upstream results are available')
    await wrapper.get(selector('mortis-discover-more')).trigger('click')
    await flushPromises()
    expect(api.resolveBilibili).toHaveBeenLastCalledWith({
      kind: 'collection',
      input: '335',
      page: 2
    })
    await wrapper.get(selector('mortis-preview')).trigger('click')
    await flushPromises()
    expect(api.resolveBilibili).toHaveBeenLastCalledWith({ kind: 'video', input: bvid })
    expect(shared.playPreview).not.toHaveBeenCalled()
    expect(wrapper.find(selector('mortis-discover-more')).exists()).toBe(true)
    expect(wrapper.text()).toContain('Longer part')
    await wrapper.findAll(selector('mortis-preview'))[1].trigger('click')
    expect(shared.playPreview).toHaveBeenCalledExactlyOnceWith(longer, expect.any(Function))
  })

  it('requires a preview and explicit playlist confirmation to save a candidate', async () => {
    api.searchBilibili.mockResolvedValue(candidates([candidate]))
    api.confirmBilibili.mockResolvedValue(reply(second))
    shared.playPreview.mockImplementation(async () => {
      music.preview = {
        previewId: 'test-preview',
        candidate,
        media: { url: 'mutsumi-audio://test', mimeType: 'audio/mp4' },
        expiresAt: '2099-05-01T00:00:00.000Z'
      }
      return music.preview
    })
    const { wrapper } = await open('/mortis/discover')
    await wrapper.get(selector('mortis-discover-input')).setValue('Wind')
    await wrapper.get(selector('mortis-discover-form')).trigger('submit')
    await flushPromises()
    await wrapper.get(selector('mortis-save-candidate')).trigger('click')
    expect(wrapper.text()).toContain('Preview this track before saving')
    await wrapper.get(selector('mortis-preview')).trigger('click')
    await flushPromises()
    await wrapper.get(selector('mortis-save-candidate')).trigger('click')
    await flushPromises()
    expect(api.confirmBilibili).not.toHaveBeenCalled()
    const select = wrapper.get(selector('mortis-playlist-destination'))
    await select.setValue(String(custom.id))
    await wrapper.get('form:has(select)').trigger('submit')
    await flushPromises()
    expect(api.confirmBilibili).toHaveBeenCalledExactlyOnceWith({
      previewId: 'test-preview',
      playlistId: custom.id
    })
    expect(shared.rememberTracks).toHaveBeenCalledWith([second])
  })

  it('surfaces cancelled and partial imports and refreshes after confirmed batch removal', async () => {
    api.importTracks
      .mockResolvedValueOnce(
        reply({ imported: [], duplicates: [], issues: [], cancelled: true, truncated: false })
      )
      .mockResolvedValueOnce(
        reply({
          imported: [first],
          duplicates: [second],
          issues: [{ name: 'unreadable.wav', code: 'MUSIC_UNSUPPORTED_AUDIO' }],
          cancelled: false,
          truncated: true
        })
      )
    api.removeTracks.mockResolvedValue(reply({ removed: 2, filesRetained: 1 }))
    const { wrapper } = await open('/mortis/library')
    await wrapper.get(selector('mortis-import-files')).trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('Import cancelled')
    expect(api.listTracks).toHaveBeenCalledTimes(1)
    await wrapper.get(selector('mortis-import-folder')).trigger('click')
    await flushPromises()
    expect(api.importTracks).toHaveBeenLastCalledWith({ kind: 'folder' })
    expect(wrapper.text()).toContain('1 imported · 1 already saved · 1 skipped or failed')
    expect(wrapper.text()).toContain('unreadable.wav')
    expect(wrapper.text()).toContain('Local file')
    expect(wrapper.text()).toContain('Bilibili')
    await wrapper.get(selector('mortis-library-query')).setValue('  city  ')
    await wrapper.get(selector('mortis-library-search')).trigger('submit')
    await flushPromises()
    expect(api.listTracks).toHaveBeenLastCalledWith({ limit: 50, offset: 0, query: 'city' })
    await wrapper.get(selector('mortis-select-loaded')).setValue(true)
    await wrapper.get(selector('mortis-play-selected')).trigger('click')
    await flushPromises()
    expect(shared.playTracks).toHaveBeenCalledExactlyOnceWith(
      [first, second],
      1,
      undefined,
      expect.any(Function)
    )
    confirm.mockRejectedValueOnce(new Error('cancel'))
    await wrapper.get(selector('mortis-remove-selected')).trigger('click')
    await flushPromises()
    expect(api.removeTracks).not.toHaveBeenCalled()
    api.listTracks.mockResolvedValueOnce(reply({ items: [], nextOffset: null }))
    await wrapper.get(selector('mortis-remove-selected')).trigger('click')
    await flushPromises()
    expect(api.removeTracks).toHaveBeenCalledExactlyOnceWith({ trackIds: [1, 2] })
    expect(shared.refreshPlayback).toHaveBeenCalledOnce()
    expect(shared.refreshPlaylists).toHaveBeenCalledOnce()
    expect(wrapper.text()).toContain('1 managed file was retained on disk')
  })

  it('creates a playlist and sends complete ordered membership when reordering', async () => {
    api.createPlaylist.mockResolvedValue(
      reply({ id: 10, name: 'Work', kind: 'custom', trackIds: [] })
    )
    api.getTracks.mockResolvedValue(reply([second, first]))
    api.reorderPlaylist.mockResolvedValue(reply({ ...custom, trackIds: [2, 1] }))
    api.removeFromPlaylist.mockResolvedValue(reply({ ...custom, trackIds: [1] }))
    api.renamePlaylist.mockResolvedValue(reply({ ...custom, name: 'Late night', trackIds: [1] }))
    api.deletePlaylist.mockResolvedValue(reply(null))
    const { wrapper, router } = await open('/mortis/playlists')
    expect(wrapper.text()).toContain('Favorites')
    await wrapper.get(selector('mortis-playlist-name')).setValue('  Work  ')
    await wrapper.get(selector('mortis-create-playlist')).trigger('submit')
    await flushPromises()
    expect(api.createPlaylist).toHaveBeenCalledExactlyOnceWith({ name: 'Work' })
    expect(wrapper.find('a[href="/mortis/playlists/10"]').exists()).toBe(true)
    await router.push('/mortis/playlists/8')
    await flushPromises()
    expect(api.getTracks).toHaveBeenCalledWith({ trackIds: [1, 2] })
    expect(wrapper.findAll(selector('mortis-playlist-track'))[0].text()).toContain(first.title)
    await wrapper.get(selector('mortis-track-down')).trigger('click')
    await flushPromises()
    expect(api.reorderPlaylist).toHaveBeenCalledExactlyOnceWith({ playlistId: 8, trackIds: [2, 1] })
    expect(wrapper.findAll(selector('mortis-playlist-track'))[0].text()).toContain(second.title)
    await wrapper.get(selector('mortis-playlist-play-all')).trigger('click')
    await flushPromises()
    expect(shared.playTracks).toHaveBeenCalledExactlyOnceWith(
      [second, first],
      2,
      8,
      expect.any(Function)
    )
    await wrapper.get(selector('mortis-playlist-remove-track')).trigger('click')
    await flushPromises()
    expect(api.removeFromPlaylist).toHaveBeenCalledExactlyOnceWith({ playlistId: 8, trackIds: [2] })
    await wrapper.get(selector('mortis-playlist-rename')).trigger('click')
    const form = wrapper.get(selector('mortis-rename-playlist-form'))
    await form.get('input').setValue('Late night')
    await form.trigger('submit')
    await flushPromises()
    expect(wrapper.get('h1').text()).toBe('Late night')
    await wrapper.get(selector('mortis-playlist-delete')).trigger('click')
    await flushPromises()
    expect(api.deletePlaylist).toHaveBeenCalledExactlyOnceWith({ playlistId: 8 })
    expect(router.currentRoute.value.name).toBe('MortisPlaylists')
  })

  it('ignores a prior detail response when the same route component changes playlist', async () => {
    const old = deferred<IpcResponse<MusicTrackDTO[]>>()
    api.getTracks.mockReturnValueOnce(old.promise).mockResolvedValueOnce(reply([second]))
    const { wrapper, router } = await open('/mortis/playlists/8')
    await router.push('/mortis/playlists/7')
    await flushPromises()
    old.resolve(reply([first, second]))
    await flushPromises()
    expect(wrapper.get('h1').text()).toBe('Favorites')
    expect(wrapper.text()).not.toContain(first.title)
    expect(wrapper.find(selector('mortis-playlist-rename')).exists()).toBe(false)
    expect(wrapper.find(selector('mortis-playlist-delete')).exists()).toBe(false)
  })

  it('replays history and does not dispatch clear after a confirmation crosses logout', async () => {
    api.listHistory.mockResolvedValue(
      reply({ items: [{ track: second, playCount: 3, lastPlayedAt: date }], nextOffset: null })
    )
    const pending = deferred<string>()
    confirm.mockReturnValueOnce(pending.promise)
    const { wrapper, session } = await open('/mortis/history')
    expect(wrapper.text()).toContain('3 plays')
    await wrapper.get(selector('mortis-history-replay')).trigger('click')
    await flushPromises()
    expect(shared.playTracks).toHaveBeenCalledExactlyOnceWith(
      [second],
      2,
      undefined,
      expect.any(Function)
    )
    await wrapper.get(selector('mortis-clear-history')).trigger('click')
    session.logout()
    pending.resolve('confirm')
    await flushPromises()
    expect(api.clearHistory).not.toHaveBeenCalled()
    expect(wrapper.text()).not.toContain(second.title)
  })

  it('shows standardized titles with the raw title link and saves manual metadata', async () => {
    const normalized: MusicTrackDTO = {
      ...second,
      title: 'Alter Ego',
      originalTitle: 'Alter Ego',
      translatedTitle: '顔',
      rawTitle: 'Ave Mujica - 顔（Alter Ego）(Official Music Video)',
      artist: 'Ave Mujica',
      metadataSource: 'auto'
    }
    api.listTracks.mockResolvedValue(reply({ items: [normalized], nextOffset: null }))
    const saved: MusicTrackDTO = {
      ...normalized,
      title: 'Edited Original',
      originalTitle: 'Edited Original',
      translatedTitle: 'Edited Translation',
      artist: 'Edited Artist',
      metadataSource: 'manual'
    }
    api.updateMetadata.mockResolvedValue(reply(saved))
    const { wrapper } = await open('/mortis/library')
    const row = wrapper.get(selector('mortis-library-track'))
    expect(row.text()).toContain('Alter Ego')
    expect(row.text()).toContain('Ave Mujica')
    expect(row.text()).toContain('顔')
    expect(row.text()).toContain('Auto-normalized')
    const rawLink = row.get(selector('mortis-raw-title-link'))
    expect(rawLink.attributes('title')).toContain(normalized.rawTitle!)
    await rawLink.trigger('click')
    await flushPromises()
    expect(api.openBilibiliSource).toHaveBeenCalledExactlyOnceWith({ trackId: second.id })

    await row.get(selector('mortis-track-edit')).trigger('click')
    const dialog = wrapper.get(selector('mortis-metadata-dialog'))
    expect(dialog.text()).toContain(normalized.rawTitle!)
    expect(dialog.text()).toContain('Automatic recognition may be inaccurate')
    const field = (testId: string) =>
      (
        wrapper.get(`${selector('mortis-metadata-dialog')} ${selector(testId)}`)
          .element as HTMLInputElement
      ).value
    expect(field('mortis-metadata-original')).toBe('Alter Ego')
    expect(field('mortis-metadata-translated')).toBe('顔')
    expect(field('mortis-metadata-artist')).toBe('Ave Mujica')
    await wrapper.get(selector('mortis-metadata-sync-translated')).trigger('click')
    await flushPromises()
    expect(field('mortis-metadata-original')).toBe('顔')
    await wrapper.get(selector('mortis-metadata-sync-original')).trigger('click')
    await flushPromises()
    expect(field('mortis-metadata-translated')).toBe('顔')
    await wrapper.get(selector('mortis-metadata-original')).setValue('  Edited Original  ')
    await wrapper.get(selector('mortis-metadata-translated')).setValue('  Edited Translation  ')
    await wrapper.get(selector('mortis-metadata-artist')).setValue('  Edited Artist  ')
    await wrapper.get(selector('mortis-metadata-dialog')).trigger('submit')
    await flushPromises()
    expect(api.updateMetadata).toHaveBeenCalledExactlyOnceWith({
      trackId: normalized.id,
      originalTitle: 'Edited Original',
      translatedTitle: 'Edited Translation',
      artist: 'Edited Artist'
    })
    expect(wrapper.find(selector('mortis-metadata-dialog')).exists()).toBe(false)
    expect(shared.rememberTracks).toHaveBeenCalledWith([saved])
    expect(wrapper.get(selector('mortis-library-track')).text()).toContain('Edited Original')
  })

  it('validates metadata before saving and keeps the dialog open on a backend failure', async () => {
    api.updateMetadata.mockResolvedValue({ success: false, code: 'MUSIC_TRACK_NOT_FOUND' })
    const { wrapper } = await open('/mortis/library')
    await wrapper
      .get(selector('mortis-library-track'))
      .find(selector('mortis-track-edit'))
      .trigger('click')
    expect(wrapper.find(selector('mortis-metadata-dialog')).exists()).toBe(true)
    await wrapper.get(selector('mortis-metadata-original')).setValue('   ')
    await wrapper.get(selector('mortis-metadata-translated')).setValue('   ')
    await wrapper.get(selector('mortis-metadata-dialog')).trigger('submit')
    await flushPromises()
    expect(api.updateMetadata).not.toHaveBeenCalled()
    expect(wrapper.get(selector('mortis-metadata-error')).text()).toContain(
      'original or translated'
    )
    await wrapper.get(selector('mortis-metadata-original')).setValue('Retry')
    await wrapper.get(selector('mortis-metadata-dialog')).trigger('submit')
    await flushPromises()
    expect(api.updateMetadata).toHaveBeenCalledOnce()
    expect(wrapper.get(selector('mortis-metadata-dialog')).text()).toContain(
      'Could not save the metadata'
    )
  })

  it('edits a search candidate before preview and saving it to a playlist', async () => {
    api.searchBilibili.mockResolvedValue(candidates([candidate]))
    api.confirmBilibili.mockResolvedValue(
      reply({
        ...second,
        title: 'Edited Original',
        originalTitle: 'Edited Original',
        translatedTitle: 'Edited Translation',
        rawTitle: candidate.rawTitle,
        artist: 'Edited Artist',
        metadataSource: 'manual'
      })
    )
    shared.playPreview.mockImplementation(async () => {
      music.preview = {
        previewId: 'edited-preview',
        candidate,
        media: { url: 'mutsumi-audio://test', mimeType: 'audio/mp4' },
        expiresAt: '2099-05-01T00:00:00.000Z'
      }
      return music.preview
    })
    const { wrapper } = await open('/mortis/discover')
    await wrapper.get(selector('mortis-discover-input')).setValue('Wind')
    await wrapper.get(selector('mortis-discover-form')).trigger('submit')
    await flushPromises()
    expect(wrapper.text()).toContain('Automatic recognition may be inaccurate')
    await wrapper.get(selector('mortis-candidate-edit')).trigger('click')
    expect(wrapper.get(selector('mortis-metadata-dialog')).text()).toContain(candidate.rawTitle)
    await wrapper.get(selector('mortis-metadata-original')).setValue('  Edited Original  ')
    await wrapper.get(selector('mortis-metadata-translated')).setValue('  Edited Translation  ')
    await wrapper.get(selector('mortis-metadata-artist')).setValue('  Edited Artist  ')
    await wrapper.get(selector('mortis-metadata-dialog')).trigger('submit')
    await flushPromises()
    expect(wrapper.find(selector('mortis-metadata-dialog')).exists()).toBe(false)
    expect(wrapper.text()).toContain('Edited Original')
    expect(wrapper.text()).toContain('Edited Artist')
    expect(wrapper.text()).toContain('Manually corrected')
    await wrapper.get(selector('mortis-preview')).trigger('click')
    await flushPromises()
    expect(shared.playPreview).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        originalTitle: 'Edited Original',
        translatedTitle: 'Edited Translation',
        artist: 'Edited Artist',
        metadataSource: 'manual'
      }),
      expect.any(Function),
      {
        originalTitle: 'Edited Original',
        translatedTitle: 'Edited Translation',
        artist: 'Edited Artist'
      }
    )
    await wrapper.get(selector('mortis-save-candidate')).trigger('click')
    await flushPromises()
    const select = wrapper.get(selector('mortis-playlist-destination'))
    await select.setValue(String(custom.id))
    await wrapper.get('form:has(select)').trigger('submit')
    await flushPromises()
    expect(api.confirmBilibili).toHaveBeenCalledExactlyOnceWith({
      previewId: 'edited-preview',
      playlistId: custom.id,
      metadata: {
        originalTitle: 'Edited Original',
        translatedTitle: 'Edited Translation',
        artist: 'Edited Artist'
      }
    })
    expect(wrapper.text()).toContain('Saved to the playlist')
  })
})
