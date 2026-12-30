import 'reflect-metadata'
import { Sequelize } from 'sequelize-typescript'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Mock } from 'vitest'
import type { TrackLyricDTO } from '../../../src/common/music'
import { DiaryImage } from '../../../src/main/database/models/diary-image.model'
import { Diary } from '../../../src/main/database/models/diary.model'
import {
  MusicTrack,
  MusicTrackLyric,
  musicModels
} from '../../../src/main/database/models/music.model'
import { Notebook } from '../../../src/main/database/models/notebook.model'
import { User } from '../../../src/main/database/models/user.model'
import type { LyricEngineResult, LyricSearchEngine } from '../../../src/main/music/lyrics/types'
import { LyricService, lyricDto } from '../../../src/main/music/lyrics/service'
import { MusicLibrary } from '../../../src/main/music/library'
import logger from '../../../src/main/logger'

vi.mock('../../../src/main/logger', () => ({ default: { info: vi.fn(), warn: vi.fn() } }))

const guard = (): void => undefined

const matched: LyricEngineResult = {
  status: 'matched',
  source: 'lrclib',
  providerTrackId: 'provider-1',
  lrcText: '[00:01.00]Found line',
  translatedLrcText: '[00:01.00]Translated line'
}

const notFound: LyricEngineResult = { status: 'not_found', source: null }

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((res) => {
    resolve = res
  })
  return { promise, resolve }
}

function pause(ms = 75): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

describe('lyric cache, background lookup and manual overrides', () => {
  let database: Sequelize
  let library: MusicLibrary
  let service: LyricService
  let engine: { search: ReturnType<typeof vi.fn> }
  let onChange: Mock<(userId: number, lyric: TrackLyricDTO) => void>
  let now: Date
  let listenerId: number
  let otherId: number
  let trackId: number

  beforeEach(async () => {
    database = new Sequelize({
      dialect: 'sqlite',
      storage: ':memory:',
      logging: false,
      models: [User, Notebook, Diary, DiaryImage, ...musicModels]
    })
    await database.sync()
    library = new MusicLibrary(database, '')
    const listener = await User.create({
      name: 'Listener One',
      email: 'lyrics-one@example.test',
      password: 'test-password'
    })
    const other = await User.create({
      name: 'Listener Two',
      email: 'lyrics-two@example.test',
      password: 'test-password'
    })
    listenerId = listener.id
    otherId = other.id
    const track = await MusicTrack.create({
      userId: listenerId,
      title: 'Fallback title',
      originalTitle: 'Original title',
      translatedTitle: 'Translated title',
      rawTitle: 'Raw title',
      artist: 'Artist',
      durationSeconds: 215,
      source: 'local',
      sourceKey: 'lyric-fixture',
      mimeType: 'audio/wav',
      filePath: 'missing.wav',
      sizeBytes: 44
    })
    trackId = track.id
    now = new Date('2026-01-01T00:00:00.000Z')
    engine = { search: vi.fn() }
    onChange = vi.fn<(userId: number, lyric: TrackLyricDTO) => void>()
    service = new LyricService(database, library, engine as unknown as LyricSearchEngine, {
      now: () => now,
      onChange
    })
  })

  afterEach(async () => {
    await database.close()
  })

  it('returns a cached matched row without calling the engine', async () => {
    const row = await MusicTrackLyric.create({
      userId: listenerId,
      trackId,
      source: 'lrclib',
      providerTrackId: 'cached-1',
      lrcText: '[00:01.00]Cached',
      translatedLrcText: null,
      status: 'matched',
      errorCode: null,
      matchedAt: now,
      retryAfter: null
    })
    const result = await service.request(listenerId, trackId, guard)
    expect(result).toEqual({ lyric: lyricDto(row), searching: false })
    expect(engine.search).not.toHaveBeenCalled()
    expect(await service.read(listenerId, trackId)).toEqual(result.lyric)
  })

  it('persists a background matched result and notifies the requesting context', async () => {
    engine.search.mockResolvedValueOnce(matched)
    const notified = deferred<TrackLyricDTO>()
    const result = await service.request(listenerId, trackId, guard, (lyric) =>
      notified.resolve(lyric)
    )
    expect(result).toEqual({ lyric: null, searching: true })
    expect(engine.search).toHaveBeenCalledExactlyOnceWith(
      {
        originalTitle: 'Original title',
        translatedTitle: 'Translated title',
        rawTitle: 'Raw title',
        artist: 'Artist',
        durationSeconds: 215
      },
      { source: 'auto' },
      guard
    )
    const lyric = await notified.promise
    expect(lyric).toMatchObject({
      trackId,
      source: 'lrclib',
      providerTrackId: 'provider-1',
      lrcText: '[00:01.00]Found line',
      translatedLrcText: '[00:01.00]Translated line',
      status: 'matched',
      errorCode: null,
      matchedAt: now.toISOString(),
      retryAfter: null
    })
    expect(lyric.updatedAt).toEqual(expect.any(String))
    expect(onChange).not.toHaveBeenCalled()
    expect(await service.read(listenerId, trackId)).toEqual(lyric)
    await expect(service.request(listenerId, trackId, guard)).resolves.toEqual({
      lyric,
      searching: false
    })
    expect(engine.search).toHaveBeenCalledTimes(1)
  })

  it('persists a not-found cooldown and does not refetch inside it', async () => {
    engine.search.mockResolvedValue(notFound)
    const notified = deferred<TrackLyricDTO>()
    const first = await service.request(listenerId, trackId, guard, (lyric) =>
      notified.resolve(lyric)
    )
    expect(first).toEqual({ lyric: null, searching: true })
    const lyric = await notified.promise
    expect(lyric).toMatchObject({
      trackId,
      source: null,
      providerTrackId: null,
      lrcText: null,
      translatedLrcText: null,
      status: 'not_found',
      errorCode: null,
      matchedAt: null,
      retryAfter: new Date(now.getTime() + 30 * 60_000).toISOString()
    })
    await expect(service.request(listenerId, trackId, guard)).resolves.toEqual({
      lyric,
      searching: false
    })
    expect(engine.search).toHaveBeenCalledTimes(1)
    now = new Date(now.getTime() + 30 * 60_000 + 1)
    engine.search.mockResolvedValueOnce(matched)
    const retried = deferred<TrackLyricDTO>()
    await expect(
      service.request(listenerId, trackId, guard, (next) => retried.resolve(next))
    ).resolves.toEqual({ lyric, searching: true })
    await expect(retried.promise).resolves.toMatchObject({
      status: 'matched',
      source: 'lrclib',
      retryAfter: null
    })
    expect(engine.search).toHaveBeenCalledTimes(2)
  })

  it('persists engine errors with a short retry window and logs only normalized fields', async () => {
    engine.search.mockResolvedValueOnce({
      status: 'error',
      source: 'netease',
      errorCode: 'LYRIC_RATE_LIMITED'
    })
    const notified = deferred<TrackLyricDTO>()
    await service.request(listenerId, trackId, guard, (lyric) => notified.resolve(lyric))
    const lyric = await notified.promise
    expect(lyric).toMatchObject({
      source: null,
      providerTrackId: null,
      lrcText: null,
      translatedLrcText: null,
      status: 'error',
      errorCode: 'LYRIC_RATE_LIMITED',
      matchedAt: null,
      retryAfter: new Date(now.getTime() + 2 * 60_000).toISOString()
    })
    expect(logger.warn).toHaveBeenCalledWith('[Lyrics] Lookup failed.', {
      trackId,
      provider: 'netease',
      code: 'LYRIC_RATE_LIMITED'
    })
    await expect(service.request(listenerId, trackId, guard)).resolves.toEqual({
      lyric,
      searching: false
    })
    expect(engine.search).toHaveBeenCalledTimes(1)
    now = new Date(now.getTime() + 2 * 60_000 + 1)
    engine.search.mockResolvedValueOnce(matched)
    const retried = deferred<TrackLyricDTO>()
    await service.request(listenerId, trackId, guard, (next) => retried.resolve(next))
    await expect(retried.promise).resolves.toMatchObject({
      status: 'matched',
      errorCode: null
    })
    expect(engine.search).toHaveBeenCalledTimes(2)
  })

  it('normalizes unexpected engine failures into an error row', async () => {
    engine.search.mockRejectedValueOnce(new Error('upstream exploded'))
    const notified = deferred<TrackLyricDTO>()
    await service.request(listenerId, trackId, guard, (lyric) => notified.resolve(lyric))
    const lyric = await notified.promise
    expect(lyric).toMatchObject({
      status: 'error',
      errorCode: 'LYRIC_UNAVAILABLE',
      source: null
    })
    expect(logger.warn).toHaveBeenCalledWith('[Lyrics] Lookup failed.', {
      trackId,
      provider: null,
      code: 'LYRIC_UNAVAILABLE'
    })
  })

  it('persists an automatic instrumental result and treats it as cache', async () => {
    engine.search.mockResolvedValueOnce({
      status: 'instrumental',
      source: 'qqmusic',
      providerTrackId: 'instrumental-1'
    })
    const notified = deferred<TrackLyricDTO>()
    await service.request(listenerId, trackId, guard, (lyric) => notified.resolve(lyric))
    const lyric = await notified.promise
    expect(lyric).toMatchObject({
      source: 'qqmusic',
      providerTrackId: 'instrumental-1',
      lrcText: null,
      translatedLrcText: null,
      status: 'instrumental',
      errorCode: null,
      matchedAt: now.toISOString(),
      retryAfter: null
    })
    await expect(service.request(listenerId, trackId, guard)).resolves.toEqual({
      lyric,
      searching: false
    })
    expect(engine.search).toHaveBeenCalledTimes(1)
  })

  it('deduplicates concurrent background lookups for the same user and track', async () => {
    const pending = deferred<LyricEngineResult>()
    engine.search.mockReturnValueOnce(pending.promise)
    const first = vi.fn()
    const second = deferred<TrackLyricDTO>()
    await expect(service.request(listenerId, trackId, guard, first)).resolves.toEqual({
      lyric: null,
      searching: true
    })
    await expect(
      service.request(listenerId, trackId, guard, (lyric) => second.resolve(lyric))
    ).resolves.toEqual({ lyric: null, searching: true })
    expect(engine.search).toHaveBeenCalledTimes(1)
    pending.resolve(matched)
    await expect(second.promise).resolves.toMatchObject({ status: 'matched' })
    expect(first).toHaveBeenCalledTimes(1)
  })

  it('never lets a pending automatic lookup overwrite a manual save', async () => {
    const pending = deferred<LyricEngineResult>()
    engine.search.mockReturnValueOnce(pending.promise)
    const notify = vi.fn()
    await expect(service.request(listenerId, trackId, guard, notify)).resolves.toEqual({
      lyric: null,
      searching: true
    })
    const saved = await service.save(
      listenerId,
      { trackId, lrcText: '  [00:01.00]Manual line  ', translatedLrcText: '   ' },
      guard
    )
    expect(saved).toMatchObject({
      source: 'manual',
      providerTrackId: null,
      lrcText: '[00:01.00]Manual line',
      translatedLrcText: null,
      status: 'matched',
      errorCode: null,
      retryAfter: null,
      matchedAt: now.toISOString()
    })
    expect(onChange).toHaveBeenLastCalledWith(listenerId, saved)
    pending.resolve(matched)
    await pause()
    expect(notify).not.toHaveBeenCalled()
    expect(await service.read(listenerId, trackId)).toEqual(saved)
  })

  it('drops a pending automatic result after an explicit search commits', async () => {
    const pending = deferred<LyricEngineResult>()
    engine.search.mockReturnValueOnce(pending.promise).mockResolvedValueOnce({
      status: 'matched',
      source: 'netease',
      providerTrackId: 'explicit-1',
      lrcText: '[00:01.00]Explicit',
      translatedLrcText: null
    })
    const notify = vi.fn()
    await service.request(listenerId, trackId, guard, notify)
    const result = await service.search(listenerId, { trackId }, guard)
    expect(result.lyric).toMatchObject({ source: 'netease', lrcText: '[00:01.00]Explicit' })
    pending.resolve(matched)
    await pause()
    expect(notify).not.toHaveBeenCalled()
    expect(await service.read(listenerId, trackId)).toEqual(result.lyric)
  })

  it('lets an explicit search replace manual lyrics and pass trimmed overrides', async () => {
    await service.save(listenerId, { trackId, lrcText: '[00:01.00]Manual' }, guard)
    engine.search.mockResolvedValueOnce({
      status: 'matched',
      source: 'qqmusic',
      providerTrackId: 'explicit-2',
      lrcText: '[00:01.00]Found',
      translatedLrcText: '[00:01.00]Translated'
    })
    onChange.mockClear()
    const result = await service.search(
      listenerId,
      { trackId, source: 'qqmusic', title: '  Custom title  ', artist: '  Custom artist  ' },
      guard
    )
    expect(engine.search).toHaveBeenCalledExactlyOnceWith(
      {
        originalTitle: 'Original title',
        translatedTitle: 'Translated title',
        rawTitle: 'Raw title',
        artist: 'Artist',
        durationSeconds: 215
      },
      { source: 'qqmusic', override: { title: 'Custom title', artist: 'Custom artist' } },
      guard
    )
    expect(result).toMatchObject({ outcome: 'matched', errorCode: null, preserved: false })
    expect(result.lyric).toMatchObject({
      source: 'qqmusic',
      providerTrackId: 'explicit-2',
      lrcText: '[00:01.00]Found',
      translatedLrcText: '[00:01.00]Translated',
      status: 'matched'
    })
    expect(onChange).toHaveBeenCalledExactlyOnceWith(listenerId, result.lyric)
    expect(await service.read(listenerId, trackId)).toEqual(result.lyric)
  })

  it('preserves manual matched lyrics when an explicit search errors', async () => {
    const manual = await service.save(listenerId, { trackId, lrcText: '[00:01.00]Manual' }, guard)
    engine.search.mockResolvedValueOnce({
      status: 'error',
      source: 'lrclib',
      errorCode: 'LYRIC_TIMEOUT'
    })
    onChange.mockClear()
    const result = await service.search(listenerId, { trackId }, guard)
    expect(result).toEqual({
      lyric: manual,
      outcome: 'error',
      errorCode: 'LYRIC_TIMEOUT',
      preserved: true
    })
    expect(onChange).not.toHaveBeenCalled()
    expect(await service.read(listenerId, trackId)).toEqual(manual)
  })

  it('preserves manual instrumental lyrics when an explicit search finds nothing', async () => {
    const manual = await service.markInstrumental(listenerId, trackId, guard)
    engine.search.mockResolvedValueOnce(notFound)
    onChange.mockClear()
    const result = await service.search(listenerId, { trackId }, guard)
    expect(result).toEqual({
      lyric: manual,
      outcome: 'not_found',
      errorCode: null,
      preserved: true
    })
    expect(onChange).not.toHaveBeenCalled()
    expect(await service.read(listenerId, trackId)).toEqual(manual)
  })

  it('persists failed explicit lookups when no usable lyrics exist', async () => {
    engine.search.mockResolvedValueOnce(notFound)
    const missing = await service.search(listenerId, { trackId }, guard)
    expect(missing).toMatchObject({
      outcome: 'not_found',
      errorCode: null,
      preserved: false,
      lyric: {
        status: 'not_found',
        source: null,
        lrcText: null,
        retryAfter: new Date(now.getTime() + 30 * 60_000).toISOString()
      }
    })
    engine.search.mockResolvedValueOnce({
      status: 'error',
      source: 'lrclib',
      errorCode: 'LYRIC_UNAVAILABLE'
    })
    const failed = await service.search(listenerId, { trackId }, guard)
    expect(failed).toMatchObject({
      outcome: 'error',
      errorCode: 'LYRIC_UNAVAILABLE',
      preserved: false,
      lyric: {
        status: 'error',
        errorCode: 'LYRIC_UNAVAILABLE',
        retryAfter: new Date(now.getTime() + 2 * 60_000).toISOString()
      }
    })
  })

  it('marks a track instrumental as manual content', async () => {
    await service.save(
      listenerId,
      {
        trackId,
        lrcText: '[00:01.00]Manual',
        translatedLrcText: '[00:01.00]Translated'
      },
      guard
    )
    onChange.mockClear()
    const lyric = await service.markInstrumental(listenerId, trackId, guard)
    expect(lyric).toMatchObject({
      source: 'manual',
      status: 'instrumental',
      providerTrackId: null,
      lrcText: null,
      translatedLrcText: null,
      errorCode: null,
      retryAfter: null,
      matchedAt: now.toISOString()
    })
    expect(onChange).toHaveBeenCalledExactlyOnceWith(listenerId, lyric)
    await expect(service.request(listenerId, trackId, guard)).resolves.toEqual({
      lyric,
      searching: false
    })
    expect(engine.search).not.toHaveBeenCalled()
  })

  it('rejects empty manual lyrics and normalizes stored text', async () => {
    await expect(
      service.save(listenerId, { trackId, lrcText: '   ' }, guard)
    ).rejects.toMatchObject({ code: 'MUSIC_LYRIC_INVALID' })
    expect(await MusicTrackLyric.count()).toBe(0)
    const saved = await service.save(
      listenerId,
      {
        trackId,
        lrcText: '  [00:01.00]Original  ',
        translatedLrcText: '  [00:01.00]Translated  '
      },
      guard
    )
    expect(saved).toMatchObject({
      source: 'manual',
      status: 'matched',
      lrcText: '[00:01.00]Original',
      translatedLrcText: '[00:01.00]Translated',
      providerTrackId: null,
      errorCode: null,
      retryAfter: null,
      matchedAt: now.toISOString()
    })
    expect(onChange).toHaveBeenCalledExactlyOnceWith(listenerId, saved)
  })

  it('drops a background result when its requesting guard is cancelled', async () => {
    const pending = deferred<LyricEngineResult>()
    engine.search.mockReturnValueOnce(pending.promise)
    let active = true
    const guarded = (): void => {
      if (!active) throw new Error('cancelled')
    }
    const notify = vi.fn()
    await expect(service.request(listenerId, trackId, guarded, notify)).resolves.toEqual({
      lyric: null,
      searching: true
    })
    active = false
    pending.resolve(matched)
    await pause()
    expect(notify).not.toHaveBeenCalled()
    expect(await MusicTrackLyric.count()).toBe(0)
  })

  it('does not persist an explicit result after its guard is cancelled', async () => {
    const pending = deferred<LyricEngineResult>()
    engine.search.mockReturnValueOnce(pending.promise)
    let active = true
    const guarded = (): void => {
      if (!active) throw new Error('cancelled')
    }
    const search = service.search(listenerId, { trackId }, guarded)
    active = false
    pending.resolve(matched)
    await expect(search).rejects.toThrow('cancelled')
    expect(await MusicTrackLyric.count()).toBe(0)
  })

  it('removes the lyric row together with its track', async () => {
    await service.save(listenerId, { trackId, lrcText: '[00:01.00]Manual' }, guard)
    await library.removeTracks(listenerId, [trackId], guard)
    expect(await MusicTrackLyric.count({ where: { trackId } })).toBe(0)
    await expect(service.read(listenerId, trackId)).rejects.toMatchObject({
      code: 'MUSIC_TRACK_NOT_FOUND'
    })
  })

  it('rejects cross-user access without calling the engine', async () => {
    await service.save(listenerId, { trackId, lrcText: '[00:01.00]Manual' }, guard)
    await expect(service.read(otherId, trackId)).rejects.toMatchObject({
      code: 'MUSIC_TRACK_NOT_FOUND'
    })
    await expect(service.request(otherId, trackId, guard)).rejects.toMatchObject({
      code: 'MUSIC_TRACK_NOT_FOUND'
    })
    await expect(service.search(otherId, { trackId }, guard)).rejects.toMatchObject({
      code: 'MUSIC_TRACK_NOT_FOUND'
    })
    await expect(
      service.save(otherId, { trackId, lrcText: '[00:01.00]Foreign' }, guard)
    ).rejects.toMatchObject({ code: 'MUSIC_TRACK_NOT_FOUND' })
    await expect(service.markInstrumental(otherId, trackId, guard)).rejects.toMatchObject({
      code: 'MUSIC_TRACK_NOT_FOUND'
    })
    expect(engine.search).not.toHaveBeenCalled()
  })
})
