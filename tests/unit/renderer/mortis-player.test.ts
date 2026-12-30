import { mount } from '@vue/test-utils'
import { createPinia, disposePinia, setActivePinia } from 'pinia'
import type { Pinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  BilibiliCandidateDTO,
  BilibiliPreviewDTO,
  MusicTrackDTO,
  PlaybackControlInput,
  PlaybackSnapshotDTO
} from '../../../src/common/music'
import type { IpcResponse } from '../../../src/common/types'
import { useMusicStore } from '../../../src/renderer/src/store/music'
import { useI18nStore } from '../../../src/renderer/src/i18n'
import { useUserStore } from '../../../src/renderer/src/store/user'
import PlayerBar from '../../../src/renderer/src/components/mortis/PlayerBar.vue'

const mediaUrl = (id: number) => `mutsumi-audio://media/${id.toString(16).padStart(64, '0')}`
const track = (id: number, overrides: Partial<MusicTrackDTO> = {}): MusicTrackDTO => ({
  id,
  title: `Track ${id}`,
  rawTitle: null,
  originalTitle: null,
  translatedTitle: null,
  artist: 'Artist',
  metadataSource: null,
  album: null,
  durationSeconds: 100,
  source: 'local',
  bvid: null,
  cid: null,
  page: null,
  coverUrl: null,
  sourceUrl: null,
  sizeBytes: 3,
  codec: 'PCM',
  bitrate: null,
  channels: 1,
  sampleRate: 44_100,
  createdAt: '',
  updatedAt: '',
  ...overrides
})
const candidate: BilibiliCandidateDTO = {
  bvid: 'BV1xK4y1a7AG',
  cid: 12,
  page: 1,
  title: 'Preview song',
  rawTitle: 'Preview song',
  originalTitle: 'Preview song',
  translatedTitle: 'Preview song',
  artist: 'Uploader',
  metadataSource: 'fallback',
  album: null,
  durationSeconds: 40,
  coverUrl: null,
  sourceUrl: 'https://www.bilibili.com/video/BV1xK4y1a7AG?p=1'
}
const preview = (): BilibiliPreviewDTO => ({
  previewId: 'preview-1',
  candidate,
  media: { url: mediaUrl(900), mimeType: 'audio/mp4' },
  expiresAt: new Date(Date.now() + 120_000).toISOString()
})
const user = (id = 1) => ({
  id,
  name: `Listener ${id}`,
  email: `test${id}@example.test`,
  createdAt: '',
  updatedAt: ''
})

function success<T>(data: T): IpcResponse<T> {
  return { success: true, data }
}

function delayed<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

function snapshot(trackId: number | null = 1): PlaybackSnapshotDTO {
  return {
    state: {
      playlistId: null,
      queueTrackIds: trackId === null ? [] : [1, 2],
      trackId,
      positionSeconds: trackId === null ? 0 : 12,
      volume: 0.8,
      mode: 'sequential',
      revision: 1
    },
    isPlaying: false,
    media: trackId === null ? null : { url: mediaUrl(trackId), mimeType: 'audio/wav' },
    mediaError: null
  }
}

// Real DOM events, with only Chromium's decoder and clock replaced for deterministic tests.
function mockAudio() {
  const element = document.createElement('audio')
  let ready = 0
  let time = 0
  let duration = 100
  let paused = true
  let ended = false
  Object.defineProperties(element, {
    readyState: { get: () => ready },
    duration: { get: () => duration },
    currentTime: {
      get: () => time,
      set: (value: number) => {
        time = value
        ended = false
      }
    },
    paused: { get: () => paused },
    ended: { get: () => ended }
  })
  const play = vi.spyOn(element, 'play').mockImplementation(async () => {
    paused = false
    element.dispatchEvent(new Event('playing'))
  })
  const pause = vi.spyOn(element, 'pause').mockImplementation(() => {
    paused = true
  })
  vi.spyOn(element, 'load').mockImplementation(() => {
    ready = 0
    time = 0
    ended = false
  })
  const create = vi.spyOn(globalThis, 'Audio').mockImplementation(function () {
    return element
  })
  return {
    element,
    play,
    pause,
    create,
    metadata(length = 100) {
      ready = 1
      duration = length
      element.dispatchEvent(new Event('loadedmetadata'))
    },
    time(seconds: number) {
      time = seconds
      element.dispatchEvent(new Event('timeupdate'))
    },
    end() {
      ended = true
      paused = true
      element.dispatchEvent(new Event('ended'))
    }
  }
}

function mockApi(initial = snapshot(), tracks = [track(1), track(2)]) {
  let cursor = initial
  let playlist = { id: 77, name: 'Favorites', kind: 'favorites' as const, trackIds: [] as number[] }
  const listeners = new Set<(data: PlaybackSnapshotDTO) => void>()
  const history: number[] = []
  const previewBilibili = vi.fn(async () => success(preview()))
  const getPlayback = vi.fn(async () => success(cursor))
  const getTracks = vi.fn(async ({ trackIds }: { trackIds: number[] }) =>
    success(tracks.filter(({ id }) => trackIds.includes(id)))
  )
  function push() {
    for (const listener of listeners) listener(cursor)
  }
  const controlPlayback = vi.fn(async (input: PlaybackControlInput) => {
    let { state, isPlaying, media } = cursor
    state = { ...state, queueTrackIds: [...state.queueTrackIds] }
    if (input.action === 'play') {
      if (input.trackId && input.trackId !== state.trackId) {
        state.trackId = input.trackId
        state.positionSeconds = 0
        media = { url: mediaUrl(input.trackId), mimeType: 'audio/wav' }
        state.revision++
      } else if (!isPlaying) state.revision++
      isPlaying = true
    } else if (input.action === 'pause') {
      if (isPlaying) state.revision++
      isPlaying = false
    } else if (input.action === 'queue') {
      state.queueTrackIds = input.trackIds
      state.trackId = input.startTrackId ?? input.trackIds[0] ?? null
      state.positionSeconds = 0
      state.revision++
      media = state.trackId ? { url: mediaUrl(state.trackId), mimeType: 'audio/wav' } : null
      isPlaying = false
    } else if (input.action === 'seek') {
      state.positionSeconds = input.positionSeconds
      state.revision++
    } else if (input.action === 'progress' && input.revision === state.revision && isPlaying) {
      state.positionSeconds = input.positionSeconds
    } else if (input.action === 'started' && input.revision === state.revision && isPlaying) {
      history.push(input.revision)
    } else if (input.action === 'ended' && input.revision === state.revision && isPlaying) {
      state.trackId =
        state.queueTrackIds[state.queueTrackIds.indexOf(state.trackId ?? -1) + 1] ?? null
      state.positionSeconds = 0
      state.revision++
      media = state.trackId ? { url: mediaUrl(state.trackId), mimeType: 'audio/wav' } : null
      isPlaying = !!media
    } else if (input.action === 'volume') state.volume = input.volume
    else if (input.action === 'mode') state.mode = input.mode
    cursor = { ...cursor, state, media, isPlaying }
    push()
    return success(cursor)
  })
  const listPlaylists = vi.fn(async () => success([playlist]))
  const addToPlaylist = vi.fn(async ({ trackIds }: { playlistId: number; trackIds: number[] }) => {
    playlist = { ...playlist, trackIds }
    return success(playlist)
  })
  const onPlaybackChanged = vi.fn((callback: (data: PlaybackSnapshotDTO) => void) => {
    listeners.add(callback)
    return () => {
      listeners.delete(callback)
    }
  })
  vi.stubGlobal('api', {
    music: {
      controlPlayback,
      listPlaylists,
      addToPlaylist,
      getTracks,
      getPlayback,
      onPlaybackChanged,
      previewBilibili
    }
  })
  return {
    getPlayback,
    getTracks,
    controlPlayback,
    previewBilibili,
    onPlaybackChanged,
    addToPlaylist,
    history,
    listeners,
    read: () => cursor,
    calls: () => controlPlayback.mock.calls.map(([input]) => input)
  }
}

function setup() {
  const pinia = createPinia()
  setActivePinia(pinia)
  const users = useUserStore()
  users.setUser(user())
  const music = useMusicStore()
  music.connect()
  return { pinia, users, music }
}

const settle = () => vi.advanceTimersByTimeAsync(0)

let pinia: Pinia | undefined
beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  if (pinia) disposePinia(pinia)
  pinia = undefined
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('Mortis audio player', () => {
  it('hydrates the saved queue paused, seeks after metadata, acknowledges decoder playback and throttles progress', async () => {
    const engine = mockAudio()
    const backend = mockApi()
    const context = setup()
    pinia = context.pinia
    const { music } = context
    await settle()
    expect(music.currentTrack?.title).toBe('Track 1')
    expect(music.hasQueue).toBe(true)
    expect(backend.getTracks).toHaveBeenCalledWith({ trackIds: [1, 2] })
    expect(music.positionSeconds).toBe(12)
    expect(engine.play).not.toHaveBeenCalled()
    await expect(music.togglePlayback()).resolves.toBe(true)
    expect(engine.play).not.toHaveBeenCalled()
    expect(backend.history).toEqual([])
    engine.metadata()
    await settle()
    expect(engine.element.currentTime).toBe(12)
    expect(backend.history).toEqual([2])
    for (let second = 13; second <= 29; second++) engine.time(second)
    expect(music.positionSeconds).toBe(29)
    expect(backend.calls().filter(({ action }) => action === 'progress')).toEqual([])
    await vi.advanceTimersByTimeAsync(6_100)
    expect(backend.calls().filter(({ action }) => action === 'progress')).toEqual([
      { action: 'progress', revision: 2, positionSeconds: 29 }
    ])
    engine.time(34)
    await music.togglePlayback()
    expect(backend.calls().slice(-2)).toEqual([
      { action: 'progress', revision: 2, positionSeconds: 34 },
      { action: 'pause' }
    ])
    expect(music.playing).toBe(false)
    expect(engine.create).toHaveBeenCalledTimes(1)
  })

  it('coalesces seeks and reports ended against the current revision', async () => {
    const engine = mockAudio()
    const backend = mockApi()
    const context = setup()
    pinia = context.pinia
    await settle()
    engine.metadata()
    const { music } = context
    await music.togglePlayback()
    await settle()
    music.seek(10)
    music.seek(25)
    music.seek(26)
    expect(music.positionSeconds).toBe(26)
    expect(engine.element.currentTime).toBe(12)
    await vi.advanceTimersByTimeAsync(200)
    expect(backend.calls().filter(({ action }) => action === 'seek')).toEqual([
      { action: 'seek', positionSeconds: 26 }
    ])
    expect(engine.element.currentTime).toBe(26)
    engine.end()
    await settle()
    expect(backend.calls()).toContainEqual({ action: 'ended', revision: 3 })
    expect(music.currentTrack?.id).toBe(2)
    expect(engine.element.getAttribute('src')).toBe(mediaUrl(2))
  })

  it('does not display an old seek reply or lose a newer drag while it waits for IPC', async () => {
    const engine = mockAudio()
    const backend = mockApi()
    const context = setup()
    pinia = context.pinia
    const { music } = context
    await settle()
    engine.metadata()
    const oldSeek = delayed<void>()
    const apply = backend.controlPlayback.getMockImplementation()!
    backend.controlPlayback.mockImplementationOnce(async (command) => {
      await oldSeek.promise
      return apply(command)
    })
    music.seek(31)
    await vi.advanceTimersByTimeAsync(200)
    expect(backend.calls()).toEqual([{ action: 'seek', positionSeconds: 31 }])
    music.seek(64)
    await vi.advanceTimersByTimeAsync(200)
    expect(music.positionSeconds).toBe(64)
    oldSeek.resolve()
    await settle()
    expect(backend.calls()).toEqual([
      { action: 'seek', positionSeconds: 31 },
      { action: 'seek', positionSeconds: 64 }
    ])
    expect(engine.element.currentTime).toBe(64)
    expect(music.positionSeconds).toBe(64)
  })

  it('coalesces volume changes and persists mute, unmute, and playback mode', async () => {
    const engine = mockAudio()
    const backend = mockApi()
    const context = setup()
    pinia = context.pinia
    const { music } = context
    await settle()
    music.setVolume(0.62)
    music.setVolume(0.53)
    expect(engine.element.volume).toBe(0.53)
    expect(backend.calls()).toEqual([])
    await vi.advanceTimersByTimeAsync(400)
    music.toggleMute()
    expect(engine.element.volume).toBe(0)
    await vi.advanceTimersByTimeAsync(400)
    music.toggleMute()
    expect(engine.element.volume).toBe(0.53)
    await vi.advanceTimersByTimeAsync(400)
    await music.nextMode()
    expect(backend.calls()).toEqual([
      { action: 'volume', volume: 0.53 },
      { action: 'volume', volume: 0 },
      { action: 'volume', volume: 0.53 },
      { action: 'mode', mode: 'repeat-all' }
    ])
    expect(music.state.mode).toBe('repeat-all')
  })

  it('pauses the library before preview and never reports preview progress, starts or ends', async () => {
    const engine = mockAudio()
    const backend = mockApi()
    const context = setup()
    pinia = context.pinia
    const { music } = context
    await settle()
    engine.metadata()
    await music.togglePlayback()
    await settle()
    engine.time(22)
    backend.previewBilibili.mockImplementationOnce(async () => {
      expect(backend.read().isPlaying).toBe(false)
      expect(backend.read().state.positionSeconds).toBe(22)
      return success(preview())
    })
    const item = await music.playPreview(candidate)
    expect(item?.previewId).toBe('preview-1')
    expect(music.state.queueTrackIds).toEqual([1, 2])
    const libraryCalls = backend.calls().length
    engine.metadata(40)
    await settle()
    music.seek(11)
    await vi.advanceTimersByTimeAsync(200)
    expect(engine.element.currentTime).toBe(11)
    await music.togglePlayback()
    expect(music.playing).toBe(false)
    await music.togglePlayback()
    await settle()
    engine.time(26)
    await vi.advanceTimersByTimeAsync(6_200)
    engine.end()
    await settle()
    expect(backend.calls()).toHaveLength(libraryCalls)
    music.exitPreview()
    expect(music.preview).toBeNull()
    expect(music.state.queueTrackIds).toEqual([1, 2])
    expect(music.playing).toBe(false)
    expect(engine.element.paused).toBe(true)
    expect(engine.create).toHaveBeenCalledTimes(1)
  })

  it('ignores an abandoned page preview and removes old audio and listeners synchronously on account change', async () => {
    const engine = mockAudio()
    const backend = mockApi()
    const context = setup()
    pinia = context.pinia
    const { music, users } = context
    await settle()
    const reply = delayed<IpcResponse<BilibiliPreviewDTO>>()
    backend.previewBilibili.mockReturnValueOnce(reply.promise)
    let onPage = true
    const request = music.playPreview(candidate, () => onPage)
    await settle()
    onPage = false
    reply.resolve(success(preview()))
    await expect(request).resolves.toBeNull()
    expect(music.preview).toBeNull()
    expect(engine.element.getAttribute('src')).toBe(mediaUrl(1))

    engine.metadata()
    const latePlay = delayed<void>()
    engine.play.mockReturnValueOnce(latePlay.promise)
    await music.togglePlayback()
    await settle()
    const oldPush = backend.onPlaybackChanged.mock.calls[0][0]
    backend.getPlayback.mockResolvedValueOnce(success(snapshot(null)))
    users.setUser(user(2))
    expect(music.playing).toBe(false)
    expect(music.hasQueue).toBe(false)
    expect(music.playlists).toEqual([])
    expect(engine.element.hasAttribute('src')).toBe(false)
    expect(backend.listeners.size).toBe(0)
    oldPush({ ...snapshot(), isPlaying: true })
    latePlay.resolve()
    await settle()
    expect(backend.history).toEqual([])
    expect(engine.element.hasAttribute('src')).toBe(false)
    expect(backend.listeners.size).toBe(1)
  })

  it('clears pending playback IPC and debounced work on logout, even if a reply arrives later', async () => {
    const engine = mockAudio()
    const backend = mockApi()
    const context = setup()
    pinia = context.pinia
    const { music, users } = context
    await settle()
    const reply = delayed<IpcResponse<PlaybackSnapshotDTO>>()
    backend.controlPlayback.mockReturnValueOnce(reply.promise)
    const play = music.togglePlayback()
    await settle()
    music.seek(5)
    music.setVolume(0.5)
    users.beginLogout()
    expect(engine.element.hasAttribute('src')).toBe(false)
    expect(music.hasQueue).toBe(false)
    expect(music.volume).toBe(1)
    reply.resolve(success({ ...snapshot(), isPlaying: true }))
    await expect(play).resolves.toBe(false)
    await vi.advanceTimersByTimeAsync(8_000)
    expect(backend.calls()).toEqual([{ action: 'play' }])
    expect(engine.play).not.toHaveBeenCalled()
    expect(backend.listeners.size).toBe(0)
  })

  it('reports a missing lease and never constructs audio without an authenticated playback bridge', async () => {
    const engine = mockAudio()
    vi.stubGlobal('api', {})
    const context = setup()
    pinia = context.pinia
    await settle()
    expect(context.music.hasQueue).toBe(false)
    expect(engine.create).not.toHaveBeenCalled()
    mockApi({ ...snapshot(), media: null, mediaError: 'MUSIC_FILE_MISSING' })
    context.music.connect()
    await settle()
    expect(context.music.error).toBe('MUSIC_FILE_MISSING')
    expect(context.music.hasQueue).toBe(true)
    expect(engine.create).not.toHaveBeenCalled()
  })

  it('renders the queue and favorites with guarded artwork and accessible controls', async () => {
    mockAudio()
    const backend = mockApi(snapshot(), [
      track(1, {
        source: 'bilibili',
        coverUrl: 'https://i0.hdslb.com/cover.jpg?tracking=redacted'
      }),
      track(2)
    ])
    const context = setup()
    pinia = context.pinia
    await settle()
    useI18nStore().locale = 'en'
    const wrapper = mount(PlayerBar, {
      global: {
        plugins: [context.pinia],
        stubs: {
          ElDrawer: {
            props: ['modelValue'],
            template: '<div v-if="modelValue" role="dialog"><slot/></div>'
          }
        }
      }
    })
    const img = wrapper.get('img')
    expect(img.attributes()).toMatchObject({
      src: 'https://i0.hdslb.com/cover.jpg',
      referrerpolicy: 'no-referrer'
    })
    await img.trigger('error')
    expect(wrapper.find('img').exists()).toBe(false)
    await wrapper.get('button[aria-label="Add to Favorites"]').trigger('click')
    await settle()
    expect(backend.addToPlaylist).toHaveBeenCalledWith({ playlistId: 77, trackIds: [1] })
    expect(
      wrapper.get('button[aria-label="Remove from Favorites"]').attributes('aria-pressed')
    ).toBe('true')
    await wrapper.get('button[aria-label="Playback queue"]').trigger('click')
    expect(wrapper.get('[role="dialog"]').text()).toContain('Track 2')
    expect(wrapper.get('[aria-current="true"]').text()).toContain('Track 1')
    context.users.logout()
    await wrapper.vm.$nextTick()
    expect(wrapper.find('[role="dialog"]').exists()).toBe(false)
  })

  it('displays normalized titles and saves manual metadata for the current track', async () => {
    mockAudio()
    mockApi(snapshot(), [
      track(1, {
        source: 'bilibili',
        title: 'Alter Ego',
        originalTitle: 'Alter Ego',
        translatedTitle: '顔',
        rawTitle: 'Ave Mujica - 顔（Alter Ego）(Official Music Video)',
        artist: 'Ave Mujica',
        metadataSource: 'auto',
        sourceUrl: 'https://www.bilibili.com/video/BV1xK4y1a7AG?p=1'
      }),
      track(2)
    ])
    const updateMetadata = vi.fn(
      async (input: {
        trackId: number
        originalTitle: string
        translatedTitle: string
        artist: string | null
      }) =>
        success(
          track(input.trackId, {
            source: 'bilibili',
            title: input.originalTitle,
            originalTitle: input.originalTitle,
            translatedTitle: input.translatedTitle,
            rawTitle: 'Ave Mujica - 顔（Alter Ego）(Official Music Video)',
            artist: input.artist,
            metadataSource: 'manual'
          })
        )
    )
    ;(
      window as unknown as { api: { music: { updateMetadata: typeof updateMetadata } } }
    ).api.music.updateMetadata = updateMetadata
    const context = setup()
    pinia = context.pinia
    await settle()
    useI18nStore().locale = 'en'
    const wrapper = mount(PlayerBar, {
      global: {
        plugins: [context.pinia],
        stubs: {
          Teleport: true,
          ElDrawer: {
            props: ['modelValue'],
            template: '<div v-if="modelValue" role="dialog"><slot/></div>'
          }
        }
      }
    })
    expect(wrapper.get('[data-testid="mortis-player"]').text()).toContain('Alter Ego')
    expect(wrapper.get('[data-testid="mortis-player"]').text()).toContain('顔')
    expect(wrapper.get('[data-testid="mortis-player"]').text()).toContain('Ave Mujica')
    await wrapper.get('[data-testid="mortis-player-edit-metadata"]').trigger('click')
    expect(wrapper.get('[data-testid="mortis-metadata-dialog"]').text()).toContain(
      'Automatic recognition may be inaccurate'
    )
    await wrapper.get('[data-testid="mortis-metadata-original"]').setValue('Edited Original')
    await wrapper.get('[data-testid="mortis-metadata-translated"]').setValue('Edited Translation')
    await wrapper.get('[data-testid="mortis-metadata-artist"]').setValue('Edited Artist')
    await wrapper.get('[data-testid="mortis-metadata-dialog"]').trigger('submit')
    await settle()
    expect(updateMetadata).toHaveBeenCalledExactlyOnceWith({
      trackId: 1,
      originalTitle: 'Edited Original',
      translatedTitle: 'Edited Translation',
      artist: 'Edited Artist'
    })
    expect(context.music.currentTrack?.title).toBe('Edited Original')
  })
})
