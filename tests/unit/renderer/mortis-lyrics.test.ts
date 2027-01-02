import { mount } from '@vue/test-utils'
import { createPinia, disposePinia, setActivePinia } from 'pinia'
import type { Pinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  BilibiliCandidateDTO,
  BilibiliPreviewDTO,
  LyricRequestResultDTO,
  LyricSearchResultDTO,
  MusicApi,
  MusicTrackDTO,
  PlaybackControlInput,
  PlaybackSnapshotDTO,
  TrackLyricDTO
} from '../../../src/common/music'
import type { IpcResponse } from '../../../src/common/types'
import { useMusicStore } from '../../../src/renderer/src/store/music'
import { useI18nStore } from '../../../src/renderer/src/i18n'
import { useUserStore } from '../../../src/renderer/src/store/user'
import LyricsPanel from '../../../src/renderer/src/components/mortis/LyricsPanel.vue'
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

const lyric = (trackId: number, overrides: Partial<TrackLyricDTO> = {}): TrackLyricDTO => ({
  trackId,
  source: 'lrclib',
  providerTrackId: `provider-${trackId}`,
  lrcText: '[00:01.00]First line\n[00:05.00]Second line\n[00:09.00]Third line',
  translatedLrcText: null,
  status: 'matched',
  errorCode: null,
  matchedAt: '2026-03-05T10:00:00.000Z',
  retryAfter: null,
  updatedAt: '2026-03-05T10:00:00.000Z',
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

function snapshot(trackId: number | null = 1, positionSeconds = 0): PlaybackSnapshotDTO {
  return {
    state: {
      playlistId: null,
      queueTrackIds: trackId === null ? [] : [1, 2],
      trackId,
      positionSeconds,
      volume: 0.8,
      mode: 'sequential',
      revision: 1
    },
    isPlaying: false,
    media: trackId === null ? null : { url: mediaUrl(trackId), mimeType: 'audio/wav' },
    mediaError: null
  }
}

// Minimal audio element: the store only needs metadata, listeners and a media URL for these tests.
class FakeAudio {
  src = ''
  preload = ''
  volume = 1
  paused = true
  ended = false
  currentTime = 0
  duration = 100
  readyState = 1
  play = vi.fn(async () => undefined)
  pause = vi.fn()
  load = vi.fn()
  addEventListener = vi.fn()
  removeEventListener = vi.fn()
  getAttribute(name: string): string | null {
    return name === 'src' && this.src ? this.src : null
  }
  hasAttribute(name: string): boolean {
    return name === 'src' && !!this.src
  }
  removeAttribute(name: string): void {
    if (name === 'src') this.src = ''
  }
}

function mockApi(initial = snapshot(), tracks = [track(1), track(2)]) {
  let cursor = initial
  const playbackListeners = new Set<(data: PlaybackSnapshotDTO) => void>()
  const lyricListeners = new Set<(data: TrackLyricDTO) => void>()
  const getPlayback = vi.fn(async () => success(cursor))
  const getTracks = vi.fn(async ({ trackIds }: { trackIds: number[] }) =>
    success(tracks.filter(({ id }) => trackIds.includes(id)))
  )
  const controlPlayback = vi.fn(async (input: PlaybackControlInput) => {
    let { state, isPlaying, media } = cursor
    state = { ...state, queueTrackIds: [...state.queueTrackIds] }
    if (input.action === 'play') {
      if (input.trackId !== undefined) {
        state.trackId = input.trackId
        state.positionSeconds = 0
        state.revision++
        media = { url: mediaUrl(input.trackId), mimeType: 'audio/wav' }
      }
      isPlaying = true
    } else if (input.action === 'pause') {
      isPlaying = false
    } else if (input.action === 'seek') {
      state.positionSeconds = input.positionSeconds
      state.revision++
    } else if (input.action === 'queue') {
      state.queueTrackIds = input.trackIds
      state.trackId = input.startTrackId ?? input.trackIds[0] ?? null
      state.positionSeconds = 0
      state.revision++
      media =
        state.trackId === null ? null : { url: mediaUrl(state.trackId), mimeType: 'audio/wav' }
      isPlaying = false
    }
    cursor = { ...cursor, state, isPlaying, media }
    for (const listener of playbackListeners) listener(cursor)
    return success(cursor)
  })
  const getLyrics = vi.fn<MusicApi['getLyrics']>(async () => success(null))
  const requestLyrics = vi.fn<MusicApi['requestLyrics']>(async () =>
    success<LyricRequestResultDTO>({ lyric: null, searching: false })
  )
  const searchLyrics = vi.fn<MusicApi['searchLyrics']>(async () =>
    success<LyricSearchResultDTO>({
      lyric: null,
      outcome: 'not_found',
      errorCode: null,
      preserved: false
    })
  )
  const markLyricsInstrumental = vi.fn<MusicApi['markLyricsInstrumental']>(async ({ trackId }) =>
    success(
      lyric(trackId, {
        source: 'manual',
        providerTrackId: null,
        lrcText: null,
        translatedLrcText: null,
        status: 'instrumental'
      })
    )
  )
  const saveLyrics = vi.fn<MusicApi['saveLyrics']>(async (input) =>
    success(
      lyric(input.trackId, {
        source: 'manual',
        lrcText: input.lrcText,
        translatedLrcText: input.translatedLrcText ?? null
      })
    )
  )
  const onPlaybackChanged = vi.fn((callback: (data: PlaybackSnapshotDTO) => void) => {
    playbackListeners.add(callback)
    return () => {
      playbackListeners.delete(callback)
    }
  })
  const onLyricsChanged = vi.fn((callback: (data: TrackLyricDTO) => void) => {
    lyricListeners.add(callback)
    return () => {
      lyricListeners.delete(callback)
    }
  })
  vi.stubGlobal('api', {
    music: {
      getPlayback,
      getTracks,
      controlPlayback,
      onPlaybackChanged,
      getLyrics,
      requestLyrics,
      searchLyrics,
      markLyricsInstrumental,
      saveLyrics,
      onLyricsChanged
    }
  })
  return {
    getPlayback,
    getTracks,
    controlPlayback,
    onPlaybackChanged,
    getLyrics,
    requestLyrics,
    searchLyrics,
    markLyricsInstrumental,
    saveLyrics,
    onLyricsChanged,
    playbackListeners,
    lyricListeners,
    pushLyric(value: TrackLyricDTO) {
      for (const listener of lyricListeners) listener(value)
    },
    read: () => cursor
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

function mountPanel(pinia: Pinia) {
  useI18nStore().locale = 'en'
  return mount(LyricsPanel, {
    props: { modelValue: true },
    global: {
      plugins: [pinia],
      stubs: {
        ElDrawer: {
          props: ['modelValue', 'title'],
          template: '<div v-if="modelValue" role="dialog" :aria-label="title"><slot /></div>'
        }
      }
    }
  })
}

const settle = () => vi.advanceTimersByTimeAsync(0)
const scrollIntoView = vi.fn()
const originalScrollIntoView = HTMLElement.prototype.scrollIntoView

let pinia: Pinia | undefined
beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('Audio', FakeAudio)
  HTMLElement.prototype.scrollIntoView = scrollIntoView
})
afterEach(() => {
  if (pinia) disposePinia(pinia)
  pinia = undefined
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  scrollIntoView.mockReset()
  if (originalScrollIntoView) {
    HTMLElement.prototype.scrollIntoView = originalScrollIntoView
  } else {
    delete (HTMLElement.prototype as { scrollIntoView?: unknown }).scrollIntoView
  }
})

describe('Music store lyrics', () => {
  it('paints cached lyrics first and then applies the request round-trip', async () => {
    const backend = mockApi()
    const cached = lyric(1)
    const pending = delayed<IpcResponse<LyricRequestResultDTO>>()
    backend.getLyrics.mockResolvedValue(success(cached))
    backend.requestLyrics.mockReturnValue(pending.promise)
    const context = setup()
    pinia = context.pinia
    const { music } = context
    await settle()
    expect(backend.getLyrics).toHaveBeenCalledExactlyOnceWith({ trackId: 1 })
    expect(backend.requestLyrics).toHaveBeenCalledExactlyOnceWith({ trackId: 1 })
    expect(music.lyrics).toEqual(cached)
    expect(music.lyricTrackId).toBe(1)
    expect(music.lyricLoading).toBe(true)
    expect(music.lyricSearching).toBe(false)
    pending.resolve(success({ lyric: cached, searching: false }))
    await settle()
    expect(music.lyricLoading).toBe(false)
    expect(music.lyricSearching).toBe(false)
    expect(music.lyricError).toBeNull()
    expect(backend.searchLyrics).not.toHaveBeenCalled()
  })

  it('tracks background searching and only accepts events for the current track', async () => {
    const backend = mockApi()
    backend.getLyrics.mockResolvedValue(success(null))
    backend.requestLyrics.mockResolvedValue(success({ lyric: null, searching: true }))
    const context = setup()
    pinia = context.pinia
    const { music } = context
    await settle()
    expect(music.lyrics).toBeNull()
    expect(music.lyricTrackId).toBe(1)
    expect(music.lyricSearching).toBe(true)
    expect(music.lyricLoading).toBe(false)
    backend.pushLyric(lyric(2, { status: 'instrumental', lrcText: null }))
    expect(music.lyrics).toBeNull()
    backend.pushLyric(lyric(1, { status: 'not_found', lrcText: null, retryAfter: null }))
    expect(music.lyrics?.status).toBe('not_found')
    expect(music.lyricSearching).toBe(true)
    const matched = lyric(1)
    backend.pushLyric(matched)
    expect(music.lyrics).toEqual(matched)
    expect(music.lyricSearching).toBe(false)
  })

  it('clears searching for instrumental events and retry cooldowns', async () => {
    vi.setSystemTime(new Date('2026-03-05T10:00:00.000Z'))
    const backend = mockApi()
    backend.getLyrics.mockResolvedValue(success(null))
    backend.requestLyrics.mockResolvedValue(success({ lyric: null, searching: true }))
    const context = setup()
    pinia = context.pinia
    const { music } = context
    await settle()
    backend.pushLyric(
      lyric(1, { source: null, lrcText: null, retryAfter: null, status: 'instrumental' })
    )
    expect(music.lyrics?.status).toBe('instrumental')
    expect(music.lyricSearching).toBe(false)
    backend.getLyrics.mockResolvedValue(success(null))
    backend.requestLyrics.mockResolvedValue(success({ lyric: null, searching: true }))
    await music.playQueuedTrack(2)
    await settle()
    expect(music.lyricSearching).toBe(true)
    const cooldown = lyric(2, {
      status: 'error',
      errorCode: 'LYRIC_TIMEOUT',
      lrcText: null,
      retryAfter: '2026-03-05T12:00:00.000Z'
    })
    backend.pushLyric(cooldown)
    expect(music.lyrics).toEqual(cooldown)
    expect(music.lyricSearching).toBe(false)
  })

  it('keeps lyrics bound to the library track during preview and blocks lyric writes', async () => {
    const backend = mockApi()
    const cached = lyric(1)
    backend.getLyrics.mockResolvedValue(success(cached))
    backend.requestLyrics.mockResolvedValue(success({ lyric: cached, searching: false }))
    const context = setup()
    pinia = context.pinia
    const { music } = context
    await settle()
    const reads = backend.getLyrics.mock.calls.length
    const requests = backend.requestLyrics.mock.calls.length
    music.preview = preview()
    await settle()
    expect(backend.getLyrics).toHaveBeenCalledTimes(reads)
    expect(backend.requestLyrics).toHaveBeenCalledTimes(requests)
    expect(music.lyrics).toEqual(cached)
    expect(music.lyricTrackId).toBe(1)
    await expect(music.searchLyrics({ source: 'auto', title: 'Anything' })).resolves.toBe(false)
    await expect(music.saveLyrics({ lrcText: '[00:01.00]New line' })).resolves.toBe(false)
    await expect(music.markLyricsInstrumental()).resolves.toBe(false)
    await expect(music.refreshLyrics()).resolves.toBe(false)
    expect(backend.searchLyrics).not.toHaveBeenCalled()
    expect(backend.saveLyrics).not.toHaveBeenCalled()
    expect(backend.markLyricsInstrumental).not.toHaveBeenCalled()
    expect(backend.getLyrics).toHaveBeenCalledTimes(reads)
    expect(backend.requestLyrics).toHaveBeenCalledTimes(requests)

    music.exitPreview()
    await settle()
    music.previewPending = true
    await expect(music.refreshLyrics()).resolves.toBe(false)
    expect(backend.getLyrics).toHaveBeenCalledTimes(reads)
    expect(backend.requestLyrics).toHaveBeenCalledTimes(requests)
    expect(music.lyrics).toEqual(cached)
  })

  it('saves manual lyrics, trims fields and rejects empty text without IPC', async () => {
    const backend = mockApi()
    backend.getLyrics.mockResolvedValue(success(null))
    backend.requestLyrics.mockResolvedValue(success({ lyric: null, searching: false }))
    const saved = lyric(1, {
      source: 'manual',
      lrcText: '[00:01.00]Hello',
      translatedLrcText: 'Line one'
    })
    backend.saveLyrics.mockResolvedValue(success(saved))
    const context = setup()
    pinia = context.pinia
    const { music } = context
    await settle()
    await expect(music.saveLyrics({ lrcText: '   ' })).resolves.toBe(false)
    expect(backend.saveLyrics).not.toHaveBeenCalled()
    expect(music.lyricError).toBe('MUSIC_LYRIC_INVALID')
    await expect(
      music.saveLyrics({ lrcText: '  [00:01.00]Hello  ', translatedLrcText: '  Line one  ' })
    ).resolves.toBe(true)
    expect(backend.saveLyrics).toHaveBeenCalledExactlyOnceWith({
      trackId: 1,
      lrcText: '[00:01.00]Hello',
      translatedLrcText: 'Line one'
    })
    expect(music.lyrics).toEqual(saved)
    expect(music.lyricError).toBeNull()
    expect(music.lyricSearching).toBe(false)
    expect(music.lyricPending).toBe(false)
    await expect(
      music.saveLyrics({ lrcText: '[00:02.00]No translation', translatedLrcText: null })
    ).resolves.toBe(true)
    expect(backend.saveLyrics).toHaveBeenLastCalledWith({
      trackId: 1,
      lrcText: '[00:02.00]No translation',
      translatedLrcText: null
    })
  })

  it('preserves existing lyrics when a search fails and exposes the error code', async () => {
    const backend = mockApi()
    const cached = lyric(1)
    backend.getLyrics.mockResolvedValue(success(cached))
    backend.requestLyrics.mockResolvedValue(success({ lyric: cached, searching: false }))
    const context = setup()
    pinia = context.pinia
    const { music } = context
    await settle()
    backend.searchLyrics.mockResolvedValueOnce({ success: false, code: 'LYRIC_TIMEOUT' })
    await expect(
      music.searchLyrics({ source: 'netease', title: '  Edited title ', artist: '   ' })
    ).resolves.toBe(false)
    expect(backend.searchLyrics).toHaveBeenCalledExactlyOnceWith({
      trackId: 1,
      source: 'netease',
      title: 'Edited title'
    })
    expect(music.lyrics).toEqual(cached)
    expect(music.lyricError).toBe('LYRIC_TIMEOUT')
    expect(music.lyricPending).toBe(false)

    backend.searchLyrics.mockResolvedValueOnce(
      success({
        lyric: cached,
        outcome: 'error',
        errorCode: 'LYRIC_TIMEOUT',
        preserved: true
      })
    )
    await expect(music.searchLyrics({})).resolves.toBe(true)
    expect(backend.searchLyrics).toHaveBeenLastCalledWith({ trackId: 1 })
    expect(music.lyrics).toEqual(cached)
    expect(music.lyricError).toBe('LYRIC_TIMEOUT')
    expect(music.lyricSearchPreserved).toBe(true)
    expect(music.lyricPending).toBe(false)

    const replacement = lyric(1, { source: 'qqmusic', lrcText: '[00:01.00]Replacement' })
    backend.searchLyrics.mockResolvedValueOnce(
      success({ lyric: replacement, outcome: 'matched', errorCode: null, preserved: false })
    )
    await expect(music.searchLyrics({ source: 'qqmusic' })).resolves.toBe(true)
    expect(music.lyrics).toEqual(replacement)
    expect(music.lyricSearching).toBe(false)
    expect(music.lyricSearchPreserved).toBe(false)
  })

  it('clears the searching flag when an explicit action supersedes a background lookup', async () => {
    const backend = mockApi()
    backend.getLyrics.mockResolvedValue(success(null))
    backend.requestLyrics.mockResolvedValue(success({ lyric: null, searching: true }))
    const context = setup()
    pinia = context.pinia
    const { music } = context
    await settle()
    expect(music.lyricSearching).toBe(true)
    backend.searchLyrics.mockResolvedValueOnce({ success: false, code: 'LYRIC_TIMEOUT' })
    await expect(music.searchLyrics({ source: 'netease' })).resolves.toBe(false)
    expect(music.lyricSearching).toBe(false)
    expect(music.lyricPending).toBe(false)
    expect(music.lyricError).toBe('LYRIC_TIMEOUT')
    backend.saveLyrics.mockResolvedValueOnce({ success: false, code: 'LYRIC_UNAVAILABLE' })
    await expect(music.saveLyrics({ lrcText: '[00:01.00]x' })).resolves.toBe(false)
    expect(music.lyricSearching).toBe(false)
  })

  it('keeps searching visible when a retry cooldown has already expired', async () => {
    vi.setSystemTime(new Date('2026-03-05T12:00:00.000Z'))
    const backend = mockApi()
    const expired = lyric(1, {
      status: 'not_found',
      lrcText: null,
      retryAfter: '2026-03-05T11:30:00.000Z'
    })
    backend.getLyrics.mockResolvedValue(success(expired))
    backend.requestLyrics.mockResolvedValue(success({ lyric: expired, searching: true }))
    const context = setup()
    pinia = context.pinia
    const { music } = context
    await settle()
    expect(music.lyrics?.status).toBe('not_found')
    expect(music.lyricSearching).toBe(true)
  })

  it('marks the current track as instrumental', async () => {
    const backend = mockApi()
    backend.getLyrics.mockResolvedValue(success(null))
    backend.requestLyrics.mockResolvedValue(success({ lyric: null, searching: false }))
    const instrumental = lyric(1, {
      source: 'manual',
      providerTrackId: null,
      lrcText: null,
      translatedLrcText: null,
      status: 'instrumental'
    })
    backend.markLyricsInstrumental.mockResolvedValue(success(instrumental))
    const context = setup()
    pinia = context.pinia
    const { music } = context
    await settle()
    await expect(music.markLyricsInstrumental()).resolves.toBe(true)
    expect(backend.markLyricsInstrumental).toHaveBeenCalledExactlyOnceWith({ trackId: 1 })
    expect(music.lyrics).toEqual(instrumental)
    expect(music.lyricPending).toBe(false)
    expect(music.lyricError).toBeNull()
  })

  it('clears lyric state and unsubscribes when the session ends', async () => {
    const backend = mockApi()
    const cached = lyric(1)
    backend.getLyrics.mockResolvedValue(success(cached))
    backend.requestLyrics.mockResolvedValue(success({ lyric: cached, searching: false }))
    const context = setup()
    pinia = context.pinia
    const { music, users } = context
    await settle()
    expect(backend.lyricListeners.size).toBe(1)
    users.beginLogout()
    expect(music.lyrics).toBeNull()
    expect(music.lyricTrackId).toBeNull()
    expect(music.lyricLoading).toBe(false)
    expect(music.lyricSearching).toBe(false)
    expect(music.lyricPending).toBe(false)
    expect(music.lyricError).toBeNull()
    expect(backend.lyricListeners.size).toBe(0)
    backend.pushLyric(lyric(1, { status: 'instrumental' }))
    expect(music.lyrics).toBeNull()
  })

  it('clears old lyrics on a track change and ignores events for the previous track', async () => {
    const backend = mockApi()
    const first = lyric(1)
    backend.getLyrics.mockImplementation(async ({ trackId }) =>
      success(trackId === 1 ? first : null)
    )
    backend.requestLyrics.mockImplementation(async ({ trackId }) =>
      success<LyricRequestResultDTO>({
        lyric: trackId === 1 ? first : null,
        searching: false
      })
    )
    const context = setup()
    pinia = context.pinia
    const { music } = context
    await settle()
    expect(music.lyrics).toEqual(first)
    const second = lyric(2, { lrcText: '[00:02.00]Track two line' })
    backend.getLyrics.mockResolvedValue(success(null))
    const lateRequest = delayed<IpcResponse<LyricRequestResultDTO>>()
    backend.requestLyrics.mockImplementation(({ trackId }) =>
      trackId === 2
        ? lateRequest.promise
        : Promise.resolve(success<LyricRequestResultDTO>({ lyric: first, searching: false }))
    )
    await music.playQueuedTrack(2)
    expect(music.lyrics).toBeNull()
    expect(music.lyricTrackId).toBe(2)
    expect(music.lyricLoading).toBe(true)
    expect(backend.getLyrics).toHaveBeenLastCalledWith({ trackId: 2 })
    await settle()
    expect(music.lyricLoading).toBe(true)
    backend.pushLyric(lyric(1, { status: 'instrumental' }))
    expect(music.lyrics).toBeNull()
    lateRequest.resolve(success({ lyric: second, searching: false }))
    await settle()
    expect(music.lyrics).toEqual(second)
    expect(music.lyricLoading).toBe(false)
  })

  it('ignores a late request reply from the previous track', async () => {
    const backend = mockApi()
    const first = lyric(1)
    const second = lyric(2, { lrcText: '[00:02.00]Track two line' })
    backend.getLyrics.mockResolvedValue(success(null))
    const lateFirst = delayed<IpcResponse<LyricRequestResultDTO>>()
    backend.requestLyrics.mockImplementation(({ trackId }) =>
      trackId === 1
        ? lateFirst.promise
        : Promise.resolve(success<LyricRequestResultDTO>({ lyric: second, searching: false }))
    )
    const context = setup()
    pinia = context.pinia
    const { music } = context
    await settle()
    expect(music.lyricLoading).toBe(true)
    await music.playQueuedTrack(2)
    await settle()
    expect(music.lyrics).toEqual(second)
    lateFirst.resolve(success({ lyric: first, searching: true }))
    await settle()
    expect(music.lyrics).toEqual(second)
    expect(music.lyricSearching).toBe(false)
  })

  it('refreshes lyrics for the current library track', async () => {
    const backend = mockApi()
    backend.getLyrics.mockResolvedValue(success(null))
    backend.requestLyrics.mockResolvedValue(success({ lyric: null, searching: false }))
    const context = setup()
    pinia = context.pinia
    const { music } = context
    await settle()
    expect(music.lyrics).toBeNull()
    const fresh = lyric(1, { lrcText: '[00:03.00]Fresh line' })
    backend.getLyrics.mockResolvedValue(success(fresh))
    backend.requestLyrics.mockResolvedValue(success({ lyric: fresh, searching: false }))
    await expect(music.refreshLyrics()).resolves.toBe(true)
    await settle()
    expect(backend.getLyrics).toHaveBeenCalledTimes(2)
    expect(backend.requestLyrics).toHaveBeenCalledTimes(2)
    expect(music.lyrics).toEqual(fresh)
    expect(music.lyricLoading).toBe(false)
  })
})

describe('Lyrics panel', () => {
  it('renders matched lyrics with translations, active line highlighting and click-to-seek', async () => {
    const backend = mockApi(snapshot(1, 5.5))
    const matched = lyric(1, {
      translatedLrcText: '[00:05.00]Second translation'
    })
    backend.getLyrics.mockResolvedValue(success(matched))
    backend.requestLyrics.mockResolvedValue(success({ lyric: matched, searching: false }))
    const context = setup()
    pinia = context.pinia
    const wrapper = mountPanel(context.pinia)
    await settle()
    await wrapper.vm.$nextTick()
    expect(wrapper.get('[data-testid="mortis-lyrics-source-badge"]').text()).toBe('LRCLIB')
    expect(wrapper.text()).toContain('First line')
    expect(wrapper.text()).toContain('Second translation')
    expect(wrapper.text()).toContain('Third line')
    expect(wrapper.text()).toContain('3 lines')
    expect(wrapper.get('[data-index="1"]').attributes('aria-current')).toBe('true')
    expect(wrapper.get('[data-index="0"]').attributes('aria-current')).toBeUndefined()
    expect(scrollIntoView).toHaveBeenCalled()
    await wrapper.get('[data-index="0"]').trigger('click')
    expect(context.music.positionSeconds).toBe(1)
    await wrapper.vm.$nextTick()
    expect(wrapper.get('[data-index="0"]').attributes('aria-current')).toBe('true')
    expect(scrollIntoView).toHaveBeenLastCalledWith({ block: 'center', behavior: 'smooth' })
    await vi.advanceTimersByTimeAsync(200)
    expect(backend.controlPlayback).toHaveBeenCalledWith({
      action: 'seek',
      positionSeconds: 1
    })
    await wrapper.get('[data-testid="mortis-lyrics-close"]').trigger('click')
    expect(wrapper.emitted('update:modelValue')).toEqual([[false]])
  })

  it('renders instrumental and not found states', async () => {
    const backend = mockApi()
    const instrumental = lyric(1, {
      source: null,
      providerTrackId: null,
      lrcText: null,
      translatedLrcText: null,
      status: 'instrumental'
    })
    backend.getLyrics.mockResolvedValue(success(instrumental))
    backend.requestLyrics.mockResolvedValue(success({ lyric: instrumental, searching: false }))
    const context = setup()
    pinia = context.pinia
    let wrapper = mountPanel(context.pinia)
    await settle()
    expect(wrapper.get('[data-testid="mortis-lyrics-instrumental"]').text()).toContain(
      'Instrumental track, no lyrics.'
    )
    expect(
      wrapper.get('[data-testid="mortis-lyrics-instrumental-action"]').attributes('disabled')
    ).toBeDefined()
    wrapper.unmount()

    const missing = lyric(1, {
      source: null,
      providerTrackId: null,
      lrcText: null,
      status: 'not_found',
      retryAfter: '2026-03-05T12:00:00.000Z'
    })
    backend.getLyrics.mockResolvedValue(success(missing))
    backend.requestLyrics.mockResolvedValue(success({ lyric: missing, searching: false }))
    const second = setup()
    pinia = second.pinia
    wrapper = mountPanel(second.pinia)
    await settle()
    const notice = wrapper.get('[data-testid="mortis-lyrics-not-found"]').text()
    expect(notice).toContain('No lyrics were found for this track yet.')
    expect(notice).toContain('Next automatic attempt after')
  })

  it('shows a loading notice while the cache read is pending', async () => {
    const backend = mockApi()
    const pending = delayed<IpcResponse<TrackLyricDTO | null>>()
    backend.getLyrics.mockReturnValue(pending.promise)
    const context = setup()
    pinia = context.pinia
    const wrapper = mountPanel(context.pinia)
    await settle()
    expect(wrapper.get('[data-testid="mortis-lyrics-loading"]').text()).toContain('Loading lyrics…')
    pending.resolve(success(lyric(1)))
    await settle()
    expect(wrapper.find('[data-testid="mortis-lyrics-loading"]').exists()).toBe(false)
    expect(wrapper.text()).toContain('First line')
  })

  it('maps lyric error codes and shows retry guidance', async () => {
    const backend = mockApi()
    const failed = lyric(1, {
      source: null,
      providerTrackId: null,
      lrcText: null,
      status: 'error',
      errorCode: 'LYRIC_RATE_LIMITED',
      retryAfter: '2026-03-05T12:00:00.000Z'
    })
    backend.getLyrics.mockResolvedValue(success(failed))
    backend.requestLyrics.mockResolvedValue(success({ lyric: failed, searching: false }))
    const context = setup()
    pinia = context.pinia
    const wrapper = mountPanel(context.pinia)
    await settle()
    const notice = wrapper.get('[data-testid="mortis-lyrics-error"]').text()
    expect(notice).toContain('Lyrics could not be loaded.')
    expect(notice).toContain('The lyric service is busy right now.')
    expect(notice).toContain('Try refreshing, searching with different keywords')
  })

  it('keeps matched lyrics and shows the mapped error when a search fails', async () => {
    const backend = mockApi()
    const matched = lyric(1)
    backend.getLyrics.mockResolvedValue(success(matched))
    backend.requestLyrics.mockResolvedValue(success({ lyric: matched, searching: false }))
    backend.searchLyrics.mockResolvedValue({ success: false, code: 'LYRIC_TIMEOUT' })
    const context = setup()
    pinia = context.pinia
    const wrapper = mountPanel(context.pinia)
    await settle()
    await wrapper.get('[data-testid="mortis-lyrics-search"]').trigger('submit')
    await settle()
    expect(wrapper.get('[data-testid="mortis-lyrics-error-message"]').text()).toContain(
      'The lyric lookup timed out.'
    )
    expect(wrapper.get('[data-testid="mortis-lyrics-preserved"]').text()).toContain(
      'Your existing lyrics were kept.'
    )
    expect(wrapper.text()).toContain('First line')
  })

  it('shows the preserved hint and a mapped error when a cutover search fails', async () => {
    const backend = mockApi()
    const matched = lyric(1)
    backend.getLyrics.mockResolvedValue(success(matched))
    backend.requestLyrics.mockResolvedValue(success({ lyric: matched, searching: false }))
    backend.searchLyrics.mockResolvedValue(
      success({ lyric: matched, outcome: 'error', errorCode: 'LYRIC_TIMEOUT', preserved: true })
    )
    const context = setup()
    pinia = context.pinia
    const wrapper = mountPanel(context.pinia)
    await settle()
    await wrapper.get('[data-testid="mortis-lyrics-search"]').trigger('submit')
    await settle()
    expect(wrapper.get('[data-testid="mortis-lyrics-error-message"]').text()).toContain(
      'The lyric lookup timed out.'
    )
    expect(wrapper.get('[data-testid="mortis-lyrics-preserved"]').text()).toContain(
      'Your existing lyrics were kept.'
    )
    expect(wrapper.text()).toContain('First line')
  })

  it('prefills search keywords from the track and sends the chosen source', async () => {
    const backend = mockApi()
    const found = lyric(1, { source: 'netease', lrcText: '[00:01.00]Found line' })
    backend.getLyrics.mockResolvedValue(success(null))
    backend.requestLyrics.mockResolvedValue(success({ lyric: null, searching: false }))
    backend.searchLyrics.mockResolvedValue(
      success({ lyric: found, outcome: 'matched', errorCode: null, preserved: false })
    )
    const context = setup()
    pinia = context.pinia
    const wrapper = mountPanel(context.pinia)
    await settle()
    const title = wrapper.get('[data-testid="mortis-lyrics-search-title"]')
    const artist = wrapper.get('[data-testid="mortis-lyrics-search-artist"]')
    expect((title.element as HTMLInputElement).value).toBe('Track 1')
    expect((artist.element as HTMLInputElement).value).toBe('Artist')
    await wrapper.get('[data-testid="mortis-lyrics-source"]').setValue('netease')
    await title.setValue('Edited title')
    await artist.setValue('Edited artist')
    await wrapper.get('[data-testid="mortis-lyrics-search"]').trigger('submit')
    await settle()
    expect(backend.searchLyrics).toHaveBeenCalledExactlyOnceWith({
      trackId: 1,
      source: 'netease',
      title: 'Edited title',
      artist: 'Edited artist'
    })
    expect(wrapper.text()).toContain('Found line')
    expect(wrapper.get('[data-testid="mortis-lyrics-source-badge"]').text()).toBe(
      'NetEase Cloud Music'
    )
  })

  it('syncs search fields with same-track metadata edits without overwriting manual input', async () => {
    const backend = mockApi()
    backend.getLyrics.mockResolvedValue(success(null))
    backend.requestLyrics.mockResolvedValue(success({ lyric: null, searching: false }))
    const context = setup()
    pinia = context.pinia
    const wrapper = mountPanel(context.pinia)
    await settle()
    const title = () => wrapper.get('[data-testid="mortis-lyrics-search-title"]')
    const artist = () => wrapper.get('[data-testid="mortis-lyrics-search-artist"]')
    const source = () => wrapper.get('[data-testid="mortis-lyrics-source"]')
    const inputValue = (selector: ReturnType<typeof title>) =>
      (selector.element as HTMLInputElement).value
    expect(inputValue(title())).toBe('Track 1')
    expect(inputValue(artist())).toBe('Artist')

    context.music.rememberTracks([
      track(1, {
        originalTitle: 'Original title',
        translatedTitle: 'Translated title',
        artist: 'New artist'
      })
    ])
    await wrapper.vm.$nextTick()
    expect(inputValue(title())).toBe('Original title')
    expect(inputValue(artist())).toBe('New artist')

    context.music.rememberTracks([
      track(1, {
        originalTitle: null,
        translatedTitle: 'Translated title',
        artist: 'New artist'
      })
    ])
    await wrapper.vm.$nextTick()
    expect(inputValue(title())).toBe('Translated title')

    await title().setValue('Custom title')
    await source().setValue('netease')
    context.music.rememberTracks([
      track(1, {
        originalTitle: 'Updated original',
        translatedTitle: 'Updated translation',
        artist: 'Updated artist'
      })
    ])
    await wrapper.vm.$nextTick()
    expect(inputValue(title())).toBe('Custom title')
    expect(inputValue(artist())).toBe('Updated artist')

    await context.music.playQueuedTrack(2)
    await settle()
    expect(inputValue(title())).toBe('Track 2')
    expect(inputValue(artist())).toBe('Artist')
    expect((source().element as HTMLSelectElement).value).toBe('auto')
  })

  it('validates the manual editor, saves pasted lyrics and rejects oversized files', async () => {
    const backend = mockApi()
    backend.getLyrics.mockResolvedValue(success(null))
    backend.requestLyrics.mockResolvedValue(success({ lyric: null, searching: false }))
    const saved = lyric(1, {
      source: 'manual',
      lrcText: '[00:01.00]Pasted line',
      translatedLrcText: '[00:01.00]Pasted translation'
    })
    backend.saveLyrics.mockResolvedValue(success(saved))
    const context = setup()
    pinia = context.pinia
    const wrapper = mountPanel(context.pinia)
    await settle()
    await wrapper.get('[data-testid="mortis-lyrics-manual-toggle"]').trigger('click')
    await wrapper.get('[data-testid="mortis-lyrics-save"]').trigger('click')
    expect(wrapper.get('[data-testid="mortis-lyrics-manual-error"]').text()).toContain(
      'Enter or import lyric text first.'
    )
    expect(backend.saveLyrics).not.toHaveBeenCalled()
    const input = wrapper.get('[data-testid="mortis-lyrics-file"]')
    const big = new File(['x'.repeat(200 * 1024 + 1)], 'big.lrc', { type: 'text/plain' })
    Object.defineProperty(input.element, 'files', { value: [big], configurable: true })
    await input.trigger('change')
    expect(wrapper.get('[data-testid="mortis-lyrics-manual-error"]').text()).toContain(
      'The lyric file is too large.'
    )
    await wrapper.get('[data-testid="mortis-lyrics-lrc"]').setValue('  [00:01.00]Pasted line  ')
    await wrapper
      .get('[data-testid="mortis-lyrics-translated"]')
      .setValue('  [00:01.00]Pasted translation  ')
    await wrapper.get('[data-testid="mortis-lyrics-save"]').trigger('click')
    await settle()
    expect(backend.saveLyrics).toHaveBeenCalledExactlyOnceWith({
      trackId: 1,
      lrcText: '[00:01.00]Pasted line',
      translatedLrcText: '[00:01.00]Pasted translation'
    })
    expect(context.music.lyrics).toEqual(saved)
    expect(wrapper.find('[data-testid="mortis-lyrics-manual"]').exists()).toBe(false)
    expect(wrapper.get('[data-testid="mortis-lyrics-saved"]').text()).toContain('Lyrics saved.')
    expect(wrapper.text()).toContain('Pasted line')
  })

  it('enforces the lyric text character limit when importing and saving', async () => {
    const backend = mockApi()
    backend.getLyrics.mockResolvedValue(success(null))
    backend.requestLyrics.mockResolvedValue(success({ lyric: null, searching: false }))
    const saved = lyric(1, {
      source: 'manual',
      lrcText: 'a'.repeat(100_000),
      translatedLrcText: null
    })
    backend.saveLyrics.mockResolvedValue(success(saved))
    const context = setup()
    pinia = context.pinia
    const wrapper = mountPanel(context.pinia)
    await settle()
    await wrapper.get('[data-testid="mortis-lyrics-manual-toggle"]').trigger('click')
    expect(wrapper.find('[data-testid="mortis-lyrics-manual-error"]').exists()).toBe(false)

    // FileReader uses real asynchronous tasks in jsdom; advancing fake timers is not a completion signal.
    vi.useRealTimers()
    const input = wrapper.get('[data-testid="mortis-lyrics-file"]')
    const tooLong = new File(['a'.repeat(100_001)], 'long.lrc', { type: 'text/plain' })
    Object.defineProperty(input.element, 'files', { value: [tooLong], configurable: true })
    await input.trigger('change')
    await vi.waitFor(() =>
      expect(wrapper.get('[data-testid="mortis-lyrics-manual-error"]').text()).toContain(
        'Lyrics text cannot exceed 100,000 characters.'
      )
    )
    expect(
      (wrapper.get('[data-testid="mortis-lyrics-lrc"]').element as HTMLTextAreaElement).value
    ).toBe('')
    vi.useFakeTimers()

    await wrapper.get('[data-testid="mortis-lyrics-lrc"]').setValue('b'.repeat(100_001))
    await wrapper.get('[data-testid="mortis-lyrics-save"]').trigger('click')
    await settle()
    expect(wrapper.get('[data-testid="mortis-lyrics-manual-error"]').text()).toContain(
      'Lyrics text cannot exceed 100,000 characters.'
    )
    expect(backend.saveLyrics).not.toHaveBeenCalled()

    await wrapper.get('[data-testid="mortis-lyrics-lrc"]').setValue('a'.repeat(100_000))
    await wrapper.get('[data-testid="mortis-lyrics-translated"]').setValue('c'.repeat(100_001))
    await wrapper.get('[data-testid="mortis-lyrics-save"]').trigger('click')
    await settle()
    expect(wrapper.get('[data-testid="mortis-lyrics-manual-error"]').text()).toContain(
      'Lyrics text cannot exceed 100,000 characters.'
    )
    expect(backend.saveLyrics).not.toHaveBeenCalled()

    await wrapper.get('[data-testid="mortis-lyrics-translated"]').setValue('')
    await wrapper.get('[data-testid="mortis-lyrics-save"]').trigger('click')
    await settle()
    expect(backend.saveLyrics).toHaveBeenCalledExactlyOnceWith({
      trackId: 1,
      lrcText: 'a'.repeat(100_000),
      translatedLrcText: null
    })
    expect(wrapper.get('[data-testid="mortis-lyrics-saved"]').text()).toContain('Lyrics saved.')
  })

  it('shows the preview notice instead of library lyrics while previewing', async () => {
    const backend = mockApi()
    const cached = lyric(1)
    backend.getLyrics.mockResolvedValue(success(cached))
    backend.requestLyrics.mockResolvedValue(success({ lyric: cached, searching: false }))
    const context = setup()
    pinia = context.pinia
    await settle()
    context.music.preview = preview()
    const wrapper = mountPanel(context.pinia)
    await wrapper.vm.$nextTick()
    expect(wrapper.get('[data-testid="mortis-lyrics-preview"]').text()).toContain(
      'Lyrics are not available while previewing.'
    )
    expect(wrapper.find('[data-testid="mortis-lyrics-synced"]').exists()).toBe(false)
    expect(
      wrapper.get('[data-testid="mortis-lyrics-search-submit"]').attributes('disabled')
    ).toBeDefined()
  })

  it('shows the no-track notice and skips lyric requests without a library track', async () => {
    const backend = mockApi(snapshot(null), [])
    const context = setup()
    pinia = context.pinia
    const wrapper = mountPanel(context.pinia)
    await settle()
    expect(wrapper.get('[data-testid="mortis-lyrics-empty"]').text()).toContain(
      'Play a saved track to see its lyrics.'
    )
    expect(backend.getLyrics).not.toHaveBeenCalled()
    expect(backend.requestLyrics).not.toHaveBeenCalled()
  })

  it('opens the lyrics drawer from the player bar and closes it on session change', async () => {
    const backend = mockApi()
    const matched = lyric(1)
    backend.getLyrics.mockResolvedValue(success(matched))
    backend.requestLyrics.mockResolvedValue(success({ lyric: matched, searching: false }))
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
            props: ['modelValue', 'title'],
            template: '<div v-if="modelValue" role="dialog" :aria-label="title"><slot /></div>'
          }
        }
      }
    })
    await wrapper.get('[data-testid="mortis-player-lyrics"]').trigger('click')
    await settle()
    const dialog = wrapper.get('[role="dialog"]')
    expect(dialog.attributes('aria-label')).toBe('Lyrics')
    expect(dialog.text()).toContain('First line')
    context.users.setUser(user(2))
    await wrapper.vm.$nextTick()
    expect(wrapper.find('[role="dialog"]').exists()).toBe(false)
  })

  it('keeps the Manual badge and anti-overwrite state when an explicit source switch fails', async () => {
    const backend = mockApi()
    const manual = lyric(1, {
      source: 'manual',
      providerTrackId: null,
      lrcText: '[00:01.00]Manual line'
    })
    backend.getLyrics.mockResolvedValue(success(manual))
    backend.requestLyrics.mockResolvedValue(success({ lyric: manual, searching: false }))
    const context = setup()
    pinia = context.pinia
    const wrapper = mountPanel(context.pinia)
    await settle()
    expect(wrapper.get('[data-testid="mortis-lyrics-source-badge"]').text()).toBe('Manual')

    backend.searchLyrics.mockResolvedValueOnce(
      success({ lyric: manual, outcome: 'not_found', errorCode: null, preserved: true })
    )
    await wrapper.get('select[data-testid="mortis-lyrics-source"]').setValue('qqmusic')
    await wrapper.get('[data-testid="mortis-lyrics-search"]').trigger('submit')
    await settle()
    expect(context.music.lyrics).toEqual(manual)
    expect(context.music.lyricSearching).toBe(false)
    expect(context.music.lyricError).toBeNull()
    expect(context.music.lyricSearchPreserved).toBe(true)
    expect(wrapper.get('[data-testid="mortis-lyrics-source-badge"]').text()).toBe('Manual')
    expect(wrapper.get('[data-testid="mortis-lyrics-preserved"]').text()).toContain(
      'Your existing lyrics were kept.'
    )

    backend.searchLyrics.mockResolvedValueOnce(
      success({ lyric: manual, outcome: 'error', errorCode: 'LYRIC_UNAVAILABLE', preserved: true })
    )
    await wrapper.get('[data-testid="mortis-lyrics-search"]').trigger('submit')
    await settle()
    expect(context.music.lyrics).toEqual(manual)
    expect(context.music.lyricSearching).toBe(false)
    expect(context.music.lyricError).toBe('LYRIC_UNAVAILABLE')
    expect(context.music.lyricSearchPreserved).toBe(true)
    expect(wrapper.get('[data-testid="mortis-lyrics-source-badge"]').text()).toBe('Manual')
  })

  it('converges loading and drops stale replies across rapid track switches', async () => {
    const backend = mockApi(snapshot(1), [track(1), track(2), track(3)])
    const state = backend.read()
    state.state.queueTrackIds = [1, 2, 3]
    const firstGet = delayed<IpcResponse<TrackLyricDTO | null>>()
    const secondReq = delayed<IpcResponse<LyricRequestResultDTO>>()
    const third = lyric(3, { lrcText: '[00:01.00]Track three' })
    backend.getLyrics.mockImplementation(({ trackId }) => {
      if (trackId === 1) return firstGet.promise
      if (trackId === 2) return Promise.resolve(success(null))
      return Promise.resolve(success(third))
    })
    backend.requestLyrics.mockImplementation(({ trackId }) => {
      if (trackId === 2) return secondReq.promise
      return Promise.resolve(
        success<LyricRequestResultDTO>({ lyric: trackId === 3 ? third : null, searching: false })
      )
    })
    const context = setup()
    pinia = context.pinia
    const { music } = context
    await settle()
    await music.playQueuedTrack(2)
    await music.playQueuedTrack(3)
    await settle()
    expect(music.lyricTrackId).toBe(3)
    expect(music.lyrics).toEqual(third)
    expect(music.lyricLoading).toBe(false)
    expect(music.lyricSearching).toBe(false)

    firstGet.resolve(success(lyric(1)))
    secondReq.resolve(success({ lyric: lyric(2), searching: true }))
    backend.pushLyric(lyric(1, { status: 'instrumental' }))
    backend.pushLyric(lyric(2, { status: 'instrumental' }))
    await settle()
    expect(music.lyrics).toEqual(third)
    expect(music.lyricLoading).toBe(false)
    expect(music.lyricSearching).toBe(false)
  })

  it('converges loading and searching when requestLyrics rejects without cached lyrics', async () => {
    const backend = mockApi()
    backend.getLyrics.mockResolvedValue(success(null))
    backend.requestLyrics.mockRejectedValue(new Error('IPC destroyed'))
    const context = setup()
    pinia = context.pinia
    const { music } = context
    await settle()
    expect(music.lyrics).toBeNull()
    expect(music.lyricLoading).toBe(false)
    expect(music.lyricSearching).toBe(false)
    expect(music.lyricError).toBe('MUSIC_REQUEST_FAILED')
  })

  it('restores the underlying library lyrics without refetching after exiting preview', async () => {
    const backend = mockApi()
    const cached = lyric(1)
    backend.getLyrics.mockResolvedValue(success(cached))
    backend.requestLyrics.mockResolvedValue(success({ lyric: cached, searching: false }))
    const context = setup()
    pinia = context.pinia
    const { music } = context
    await settle()
    const reads = backend.getLyrics.mock.calls.length
    const requests = backend.requestLyrics.mock.calls.length
    music.preview = preview()
    await settle()
    music.exitPreview()
    await settle()
    expect(music.lyrics).toEqual(cached)
    expect(music.lyricTrackId).toBe(1)
    expect(backend.getLyrics).toHaveBeenCalledTimes(reads)
    expect(backend.requestLyrics).toHaveBeenCalledTimes(requests)
  })

  it('resets pending lyric operations and ignores late replies on disconnect', async () => {
    const backend = mockApi()
    const pendingRequest = delayed<IpcResponse<LyricRequestResultDTO>>()
    const pendingSearch = delayed<IpcResponse<LyricSearchResultDTO>>()
    backend.getLyrics.mockResolvedValue(success(null))
    backend.requestLyrics.mockReturnValue(pendingRequest.promise)
    backend.searchLyrics.mockReturnValue(pendingSearch.promise)
    const context = setup()
    pinia = context.pinia
    const { music } = context
    await settle()
    expect(music.lyricLoading).toBe(true)
    const searchPromise = music.searchLyrics({ source: 'netease' })
    expect(music.lyricPending).toBe(true)
    music.disconnect()
    expect(music.lyricLoading).toBe(false)
    expect(music.lyricSearching).toBe(false)
    expect(music.lyricPending).toBe(false)
    expect(music.lyrics).toBeNull()
    pendingRequest.resolve(success({ lyric: lyric(1), searching: true }))
    pendingSearch.resolve(
      success({ lyric: lyric(1), outcome: 'matched', errorCode: null, preserved: false })
    )
    await expect(searchPromise).resolves.toBe(false)
    await settle()
    expect(music.lyrics).toBeNull()
    expect(music.lyricLoading).toBe(false)
    expect(music.lyricSearching).toBe(false)
    expect(music.lyricPending).toBe(false)
  })
})
