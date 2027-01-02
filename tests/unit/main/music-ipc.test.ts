import type { IpcMainInvokeEvent } from 'electron'
import fs, { mkdir, mkdtemp, opendir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { MusicModule } from '../../../src/main/music'
import { registerMusicHandlers } from '../../../src/main/ipc/handlers/music-handlers'
import { setSession, clearSession } from '../../../src/main/ipc/security'
import { createIpcEvent } from '../helpers/ipc-event'
import '../../../src/preload/index'

const mocks = vi.hoisted(() => ({
  bridge: new Map<string, unknown>(),
  handlers: new Map<string, (event: IpcMainInvokeEvent, data?: unknown) => Promise<unknown>>(),
  invoke: vi.fn(),
  on: vi.fn(),
  removeListener: vi.fn(),
  dialog: vi.fn(),
  openExternal: vi.fn(),
  getStorage: vi.fn(),
  migrateStorage: vi.fn(),
  listTracks: vi.fn(),
  updateTrackMetadata: vi.fn(),
  requireTrack: vi.fn(),
  control: vi.fn(),
  search: vi.fn(),
  importLocal: vi.fn(),
  getLyrics: vi.fn(),
  requestLyrics: vi.fn(),
  searchLyrics: vi.fn(),
  markLyricsInstrumental: vi.fn(),
  saveLyrics: vi.fn()
}))
vi.mock(import('node:fs/promises'), async (importOriginal) => {
  const original = await importOriginal()
  return { ...original, opendir: vi.fn(original.opendir) }
})
// Replace Electron transport while keeping the actual preload, validators, and session checks.
vi.mock('electron', () => ({
  BrowserWindow: { fromWebContents: vi.fn() },
  dialog: { showOpenDialog: mocks.dialog },
  shell: { openExternal: mocks.openExternal },
  ipcMain: { handle: mocks.handlers.set.bind(mocks.handlers) },
  contextBridge: { exposeInMainWorld: mocks.bridge.set.bind(mocks.bridge) },
  ipcRenderer: { invoke: mocks.invoke, on: mocks.on, removeListener: mocks.removeListener }
}))
vi.mock('../../../src/main/logger', () => ({ default: { error: vi.fn(), warn: vi.fn() } }))

function call(channel: string, event: IpcMainInvokeEvent, data?: unknown) {
  return mocks.handlers.get(`music:${channel}`)!(event, data)
}

describe('music IPC boundary and preload', () => {
  beforeEach(() => {
    mocks.handlers.clear()
    registerMusicHandlers({
      files: {
        getStorage: mocks.getStorage,
        migrateStorage: mocks.migrateStorage,
        importLocal: mocks.importLocal
      },
      library: {
        listTracks: mocks.listTracks,
        updateTrackMetadata: mocks.updateTrackMetadata,
        requireTrack: mocks.requireTrack
      },
      playback: { control: mocks.control },
      bilibili: { search: mocks.search },
      lyrics: {
        read: mocks.getLyrics,
        request: mocks.requestLyrics,
        search: mocks.searchLyrics,
        markInstrumental: mocks.markLyricsInstrumental,
        save: mocks.saveLyrics
      }
    } as unknown as MusicModule)
  })

  it('rejects untrusted or unauthenticated senders and derives ownership from the session', async () => {
    const { event } = createIpcEvent()
    await expect(call('tracks:list', event)).resolves.toMatchObject({
      success: false,
      code: 'AUTH_REQUIRED'
    })
    const foreign = createIpcEvent('https://invalid.example/').event
    await expect(call('storage:get', foreign)).resolves.toMatchObject({
      success: false,
      code: 'IPC_FORBIDDEN'
    })
    setSession(event, 42)
    await expect(call('tracks:list', event, { userId: 1 })).resolves.toMatchObject({
      success: false,
      code: 'INVALID_INPUT'
    })
    expect(mocks.listTracks).not.toHaveBeenCalled()
    await expect(call('tracks:list', event, { limit: 5 })).resolves.toMatchObject({ success: true })
    expect(mocks.listTracks).toHaveBeenCalledWith(42, { limit: 5 })
    await expect(
      call('tracks:import', event, { kind: 'files', paths: ['C:\\private.wav'] })
    ).resolves.toMatchObject({ success: false, code: 'INVALID_INPUT' })
    expect(mocks.dialog).not.toHaveBeenCalled()
  })

  it('imports readable siblings but reports a failed subfolder without disclosing its path', async () => {
    const folder = await mkdtemp(join(tmpdir(), 'mutsumi-import-scan-'))
    try {
      const song = join(folder, 'Song.mp3')
      await mkdir(join(folder, 'offline'))
      await writeFile(song, '')
      vi.mocked(opendir)
        .mockImplementationOnce(fs.opendir)
        .mockRejectedValueOnce(new Error('Access denied'))
      const { event } = createIpcEvent()
      setSession(event, 3)
      mocks.dialog.mockResolvedValue({ canceled: false, filePaths: [folder] })
      mocks.importLocal.mockResolvedValue({
        imported: [],
        duplicates: [],
        issues: [],
        truncated: false,
        cancelled: false
      })
      await expect(call('tracks:import', event, { kind: 'folder' })).resolves.toMatchObject({
        success: true,
        data: { issues: [{ name: 'offline', code: 'MUSIC_SCAN_FAILED' }], truncated: false }
      })
      expect(mocks.importLocal).toHaveBeenCalledWith(
        expect.objectContaining({ userId: 3 }),
        [song],
        false
      )
      mocks.dialog.mockResolvedValue({ canceled: false, filePaths: [join(folder, 'missing')] })
      await expect(call('tracks:import', event, { kind: 'folder' })).resolves.toMatchObject({
        success: false,
        code: 'MUSIC_SCAN_FAILED'
      })
      expect(mocks.importLocal).toHaveBeenCalledOnce()
    } finally {
      await rm(folder, { recursive: true, force: true })
    }
  })

  it('requires a native directory selection in the current session and sends only scoped progress', async () => {
    const { event, sender } = createIpcEvent()
    const send = vi.fn()
    Object.assign(sender, { send })
    const parent = 'D:\\Audio'
    const payload = { parent, mode: 'move' }
    setSession(event, 10)
    await expect(call('storage:migrate', event, payload)).resolves.toMatchObject({
      success: false,
      code: 'MUSIC_STORAGE_SELECTION_REQUIRED'
    })
    mocks.dialog.mockResolvedValue({ canceled: false, filePaths: [parent] })
    await expect(call('storage:choose', event)).resolves.toMatchObject({
      success: true,
      data: parent
    })
    const progress = { phase: 'copying', copied: 1, total: 3, skipped: 0, removed: 0, failed: 0 }
    mocks.migrateStorage.mockImplementation((_parent, _mode, _guard, onProgress) => {
      onProgress(progress)
      return Promise.resolve({ phase: 'done' })
    })
    await expect(call('storage:migrate', event, payload)).resolves.toMatchObject({ success: true })
    expect(send).toHaveBeenCalledWith('music:storage:progress', progress)
    clearSession(event)
    setSession(event, 10)
    await expect(call('storage:migrate', event, payload)).resolves.toMatchObject({
      success: false,
      code: 'OPERATION_CANCELLED'
    })
    expect(mocks.migrateStorage).toHaveBeenCalledTimes(1)
  })

  it('rebuilds a candidate source URL without allowing a renderer-supplied URL', async () => {
    const { event } = createIpcEvent()
    const candidate = { bvid: 'bV1GJ411x7h7', page: 3 }
    await expect(call('bilibili:open-source', event, candidate)).resolves.toMatchObject({
      success: false,
      code: 'AUTH_REQUIRED'
    })
    setSession(event, 9)
    await expect(
      call('bilibili:open-source', event, { ...candidate, url: 'https://example.com/' })
    ).resolves.toMatchObject({ success: false, code: 'INVALID_INPUT' })
    expect(mocks.openExternal).not.toHaveBeenCalled()
    mocks.openExternal.mockResolvedValue(undefined)
    await expect(call('bilibili:open-source', event, candidate)).resolves.toMatchObject({
      success: true
    })
    expect(mocks.openExternal).toHaveBeenCalledExactlyOnceWith(
      'https://www.bilibili.com/video/BV1GJ411x7h7?p=3'
    )
  })

  it('validates duration ranges and opens only a persisted canonical video URL', async () => {
    const { event } = createIpcEvent()
    setSession(event, 9)
    await expect(
      call('bilibili:search', event, { keyword: 'Song', minSeconds: 120, maxSeconds: 119 })
    ).resolves.toMatchObject({ success: false, code: 'INVALID_INPUT' })
    expect(mocks.search).not.toHaveBeenCalled()
    mocks.requireTrack.mockResolvedValue({
      source: 'bilibili',
      bvid: 'BV1GJ411x7h7',
      page: 2,
      sourceUrl: 'https://untrusted.example/'
    })
    await expect(call('bilibili:open-source', event, { trackId: 2 })).resolves.toMatchObject({
      success: false,
      code: 'MUSIC_NO_SOURCE'
    })
    expect(mocks.openExternal).not.toHaveBeenCalled()
    const canonical = 'https://www.bilibili.com/video/BV1GJ411x7h7?p=2'
    mocks.requireTrack.mockResolvedValue({
      source: 'bilibili',
      bvid: 'BV1GJ411x7h7',
      page: 2,
      sourceUrl: canonical
    })
    mocks.openExternal.mockResolvedValue(undefined)
    await expect(call('bilibili:open-source', event, { trackId: 2 })).resolves.toMatchObject({
      success: true
    })
    expect(mocks.requireTrack).toHaveBeenCalledWith(9, 2)
    expect(mocks.openExternal).toHaveBeenCalledWith(canonical)
  })

  it('exposes only fixed invoke methods and unsubscribes without handing out the Electron event', async () => {
    const { music: musicApi } = mocks.bridge.get('api') as IAppApi
    await musicApi.controlPlayback({ action: 'volume', volume: 0.7 })
    expect(mocks.invoke).toHaveBeenCalledWith('music:playback:control', {
      action: 'volume',
      volume: 0.7
    })
    const callback = vi.fn()
    const unsubscribe = musicApi.onPlaybackChanged(callback)
    const [channel, listener] = mocks.on.mock.calls[0]
    const data = { isPlaying: true }
    listener({ sender: 'private Electron event' }, data)
    expect(callback).toHaveBeenCalledWith(data)
    unsubscribe()
    expect(mocks.removeListener).toHaveBeenCalledWith(channel, listener)
  })

  it('updates owned metadata through the validated IPC channel and fixed preload method', async () => {
    const { event } = createIpcEvent()
    setSession(event, 17)
    const saved = {
      id: 4,
      title: 'Alter Ego',
      rawTitle: 'Raw title',
      originalTitle: 'Alter Ego',
      translatedTitle: '顔',
      artist: 'Ave Mujica',
      metadataSource: 'manual'
    }
    mocks.updateTrackMetadata.mockResolvedValue(saved)
    await expect(
      call('update-metadata', event, {
        trackId: 4,
        originalTitle: ' Alter Ego ',
        translatedTitle: ' 顔 ',
        artist: ' Ave Mujica '
      })
    ).resolves.toMatchObject({ success: true, data: saved })
    expect(mocks.updateTrackMetadata).toHaveBeenCalledExactlyOnceWith(
      17,
      {
        trackId: 4,
        originalTitle: 'Alter Ego',
        translatedTitle: '顔',
        artist: 'Ave Mujica'
      },
      expect.any(Function)
    )
    await expect(
      call('update-metadata', event, {
        trackId: 4,
        originalTitle: '',
        translatedTitle: '   ',
        artist: null
      })
    ).resolves.toMatchObject({ success: false, code: 'INVALID_INPUT' })
    await expect(
      call('update-metadata', event, {
        trackId: 4,
        originalTitle: 'Edited',
        translatedTitle: 'Edited',
        artist: null,
        userId: 1
      })
    ).resolves.toMatchObject({ success: false, code: 'INVALID_INPUT' })
    const { event: foreign } = createIpcEvent()
    await expect(
      call('update-metadata', foreign, {
        trackId: 4,
        originalTitle: 'Edited',
        translatedTitle: 'Edited',
        artist: null
      })
    ).resolves.toMatchObject({ success: false, code: 'AUTH_REQUIRED' })
    const { music: musicApi } = mocks.bridge.get('api') as IAppApi
    await musicApi.updateMetadata({
      trackId: 4,
      originalTitle: 'Alter Ego',
      translatedTitle: '顔',
      artist: 'Ave Mujica'
    })
    expect(mocks.invoke).toHaveBeenLastCalledWith('music:update-metadata', {
      trackId: 4,
      originalTitle: 'Alter Ego',
      translatedTitle: '顔',
      artist: 'Ave Mujica'
    })
  })

  it('validates lyric channels and leaves change broadcasts to LyricService listeners', async () => {
    mocks.getLyrics.mockReset()
    mocks.requestLyrics.mockReset()
    mocks.searchLyrics.mockReset()
    mocks.saveLyrics.mockReset()
    mocks.markLyricsInstrumental.mockReset()
    const { event, sender } = createIpcEvent()
    const send = vi.fn()
    Object.assign(sender, { send })
    const dto = {
      trackId: 4,
      source: 'manual',
      providerTrackId: null,
      lrcText: '[00:01.00]Line',
      translatedLrcText: null,
      status: 'matched',
      errorCode: null,
      matchedAt: '2026-01-01T00:00:00.000Z',
      retryAfter: null,
      updatedAt: '2026-01-01T00:00:00.000Z'
    }
    await expect(call('lyrics:get', event, { trackId: 4 })).resolves.toMatchObject({
      success: false,
      code: 'AUTH_REQUIRED'
    })
    setSession(event, 21)
    mocks.getLyrics.mockResolvedValue(dto)
    await expect(call('lyrics:get', event, { trackId: 4 })).resolves.toMatchObject({
      success: true,
      data: dto
    })
    expect(mocks.getLyrics).toHaveBeenCalledWith(21, 4)
    await expect(call('lyrics:get', event, { trackId: 4, userId: 1 })).resolves.toMatchObject({
      success: false,
      code: 'INVALID_INPUT'
    })
    await expect(call('lyrics:search', event, { trackId: 4, title: '   ' })).resolves.toMatchObject(
      { success: false, code: 'INVALID_INPUT' }
    )
    expect(mocks.searchLyrics).not.toHaveBeenCalled()

    mocks.requestLyrics.mockImplementation(async (_userId, _trackId, _guard, notify) => {
      notify?.(dto)
      return { lyric: dto, searching: true }
    })
    await expect(call('lyrics:request', event, { trackId: 4 })).resolves.toMatchObject({
      success: true,
      data: { lyric: dto, searching: true }
    })
    expect(send).toHaveBeenCalledWith('music:lyrics:changed', dto)

    send.mockClear()
    mocks.searchLyrics.mockResolvedValueOnce({
      lyric: dto,
      outcome: 'matched',
      errorCode: null,
      preserved: false
    })
    await expect(
      call('lyrics:search', event, {
        trackId: 4,
        source: 'qqmusic',
        title: '  Custom  ',
        artist: '  Singer  '
      })
    ).resolves.toMatchObject({ success: true, data: { preserved: false } })
    expect(mocks.searchLyrics).toHaveBeenCalledWith(
      21,
      { trackId: 4, source: 'qqmusic', title: 'Custom', artist: 'Singer' },
      expect.any(Function)
    )
    expect(send).not.toHaveBeenCalled()
    send.mockClear()
    mocks.searchLyrics.mockResolvedValueOnce({
      lyric: dto,
      outcome: 'error',
      errorCode: 'LYRIC_TIMEOUT',
      preserved: true
    })
    await expect(call('lyrics:search', event, { trackId: 4 })).resolves.toMatchObject({
      success: true,
      data: { preserved: true }
    })
    expect(send).not.toHaveBeenCalled()

    send.mockClear()
    mocks.saveLyrics.mockResolvedValue(dto)
    await expect(
      call('lyrics:save', event, { trackId: 4, lrcText: '[00:01.00]Line', translatedLrcText: null })
    ).resolves.toMatchObject({ success: true, data: dto })
    expect(mocks.saveLyrics).toHaveBeenCalledWith(
      21,
      { trackId: 4, lrcText: '[00:01.00]Line', translatedLrcText: null },
      expect.any(Function)
    )
    expect(send).not.toHaveBeenCalled()
    await expect(
      call('lyrics:save', event, { trackId: 4, lrcText: '', translatedLrcText: null })
    ).resolves.toMatchObject({ success: false, code: 'INVALID_INPUT' })
    await expect(
      call('lyrics:save', event, { trackId: 4, lrcText: 'Line', providerTrackId: 'x' })
    ).resolves.toMatchObject({ success: false, code: 'INVALID_INPUT' })
    send.mockClear()
    mocks.markLyricsInstrumental.mockResolvedValue({
      ...dto,
      status: 'instrumental',
      lrcText: null
    })
    await expect(call('lyrics:instrumental', event, { trackId: 4 })).resolves.toMatchObject({
      success: true
    })
    expect(mocks.markLyricsInstrumental).toHaveBeenCalledWith(21, 4, expect.any(Function))
    expect(send).not.toHaveBeenCalled()
  })

  it('rate limits explicit lyric searches per window', async () => {
    mocks.searchLyrics.mockReset()
    const { event } = createIpcEvent()
    setSession(event, 22)
    mocks.searchLyrics.mockResolvedValue({
      lyric: null,
      outcome: 'not_found',
      errorCode: null,
      preserved: false
    })
    for (let attempt = 0; attempt < 10; attempt++) {
      await expect(call('lyrics:search', event, { trackId: 4 })).resolves.toMatchObject({
        success: true
      })
    }
    await expect(call('lyrics:search', event, { trackId: 4 })).resolves.toMatchObject({
      success: false,
      code: 'RATE_LIMITED'
    })
    expect(mocks.searchLyrics).toHaveBeenCalledTimes(10)
  })

  it('enforces 100k-character lyric save limits inside the 1 MiB IPC payload budget', async () => {
    mocks.saveLyrics.mockReset()
    const { event, sender } = createIpcEvent()
    Object.assign(sender, { send: vi.fn() })
    setSession(event, 23)
    const maxText = '\u6b4c'.repeat(100_000)
    mocks.saveLyrics.mockResolvedValue({
      trackId: 4,
      source: 'manual',
      providerTrackId: null,
      lrcText: maxText,
      translatedLrcText: maxText,
      status: 'matched',
      errorCode: null,
      matchedAt: '2026-01-01T00:00:00.000Z',
      retryAfter: null,
      updatedAt: '2026-01-01T00:00:00.000Z'
    })
    await expect(
      call('lyrics:save', event, {
        trackId: 4,
        lrcText: maxText,
        translatedLrcText: maxText
      })
    ).resolves.toMatchObject({ success: true })
    expect(mocks.saveLyrics).toHaveBeenCalledTimes(1)

    await expect(
      call('lyrics:save', event, {
        trackId: 4,
        lrcText: `${maxText}x`,
        translatedLrcText: null
      })
    ).resolves.toMatchObject({ success: false, code: 'INVALID_INPUT' })
    expect(mocks.saveLyrics).toHaveBeenCalledTimes(1)
  })

  it('ignores destroyed senders and skips revoked background pushes', async () => {
    mocks.requestLyrics.mockReset()
    mocks.searchLyrics.mockReset()
    mocks.saveLyrics.mockReset()
    mocks.markLyricsInstrumental.mockReset()
    const { event, sender } = createIpcEvent()
    const send = vi.fn(() => {
      throw new Error('Object has been destroyed')
    })
    Object.assign(sender, { send })
    setSession(event, 24)
    const dto = {
      trackId: 4,
      source: 'manual',
      providerTrackId: null,
      lrcText: '[00:01.00]Line',
      translatedLrcText: null,
      status: 'matched',
      errorCode: null,
      matchedAt: '2026-01-01T00:00:00.000Z',
      retryAfter: null,
      updatedAt: '2026-01-01T00:00:00.000Z'
    }
    mocks.saveLyrics.mockResolvedValueOnce(dto)
    await expect(
      call('lyrics:save', event, { trackId: 4, lrcText: '[00:01.00]Line' })
    ).resolves.toMatchObject({ success: true, data: dto })
    mocks.searchLyrics.mockResolvedValueOnce({
      lyric: dto,
      outcome: 'matched',
      errorCode: null,
      preserved: false
    })
    await expect(call('lyrics:search', event, { trackId: 4 })).resolves.toMatchObject({
      success: true
    })
    mocks.markLyricsInstrumental.mockResolvedValueOnce({
      ...dto,
      status: 'instrumental',
      lrcText: null
    })
    await expect(call('lyrics:instrumental', event, { trackId: 4 })).resolves.toMatchObject({
      success: true
    })
    expect(send).not.toHaveBeenCalled()

    let deferredNotify: ((lyric: typeof dto) => void) | undefined
    mocks.requestLyrics.mockImplementationOnce(async (_userId, _trackId, _guard, notify) => {
      deferredNotify = notify
      return { lyric: null, searching: true }
    })
    await expect(call('lyrics:request', event, { trackId: 4 })).resolves.toMatchObject({
      success: true,
      data: { lyric: null, searching: true }
    })
    send.mockClear()
    clearSession(event)
    // Once the session is revoked, the late background callback must not send to the sender.
    deferredNotify?.(dto)
    expect(send).not.toHaveBeenCalled()
  })
})
