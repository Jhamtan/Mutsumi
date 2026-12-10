import 'reflect-metadata'
import { mkdtemp, open, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Sequelize } from 'sequelize-typescript'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DiaryImage } from '../../../src/main/database/models/diary-image.model'
import { Diary } from '../../../src/main/database/models/diary.model'
import { MusicTrack, musicModels } from '../../../src/main/database/models/music.model'
import { Notebook } from '../../../src/main/database/models/notebook.model'
import { User } from '../../../src/main/database/models/user.model'
import { AppError } from '../../../src/main/errors'
import * as audio from '../../../src/main/music/audio'
import type { MusicContext } from '../../../src/main/music/files'
import { MusicLibrary } from '../../../src/main/music/library'
import { byteRange, MusicMedia } from '../../../src/main/music/media'
import { MusicPlayback } from '../../../src/main/music/playback'

const mimeType = 'audio/wav'

describe('playback snapshots and renderer acknowledgments', () => {
  let database: Sequelize
  let library: MusicLibrary
  let playback: MusicPlayback
  let context: MusicContext
  let track: MusicTrack
  const files = {
    checkTrack: vi.fn(async ({ filePath }: MusicTrack) => ({ filePath, mimeType })),
    resolveTrack: vi.fn(async () => ({ filePath: 'test.wav', mimeType }))
  }

  beforeEach(async () => {
    database = new Sequelize({
      dialect: 'sqlite',
      storage: ':memory:',
      logging: false,
      models: [User, Notebook, Diary, DiaryImage, ...musicModels]
    })
    await database.sync()
    const user = await User.create({
      name: 'Listener',
      email: 'one@example.test',
      password: 'test-password'
    })
    context = { owner: {}, userId: user.id, guard: () => undefined }
    track = await MusicTrack.create({
      userId: user.id,
      title: 'Test',
      source: 'local',
      sourceKey: 'fixture',
      durationSeconds: 30,
      mimeType,
      filePath: 'test.wav',
      sizeBytes: 44
    })
    files.checkTrack.mockReset().mockResolvedValue({ filePath: track.filePath, mimeType })
    library = new MusicLibrary(database, '')
    playback = new MusicPlayback(library, files, new MusicMedia())
  })

  afterEach(async () => {
    await database.close()
  })

  it('applies overlapping calls from a window in order even after a rejected command', async () => {
    const invalid = playback
      .control(context, { action: 'play' })
      .catch((error: AppError) => error.code)
    const play = playback.control(context, { action: 'play', trackId: track.id })
    const read = playback.get(context)
    const pause = playback.control(context, { action: 'pause' })
    const [failure, started, observed, stopped] = await Promise.all([invalid, play, read, pause])
    expect(failure).toBe('MUSIC_QUEUE_EMPTY')
    expect(started.isPlaying).toBe(true)
    expect(observed).toEqual(started)
    expect(stopped.isPlaying).toBe(false)
    expect(await playback.get(context)).toEqual(stopped)
  })

  it('preserves an unavailable track across settings and rechecks before issuing a fresh lease', async () => {
    await playback.control(context, { action: 'play', trackId: track.id })
    files.checkTrack.mockRejectedValue(new AppError('Missing', 'MUSIC_FILE_MISSING'))
    const stopped = { media: null, mediaError: 'MUSIC_FILE_MISSING', isPlaying: false }
    expect(await playback.get(context)).toMatchObject(stopped)
    expect(await playback.control(context, { action: 'volume', volume: 0.5 })).toMatchObject(
      stopped
    )
    expect(await playback.control(context, { action: 'seek', positionSeconds: 3 })).toMatchObject(
      stopped
    )

    // The first IPC after a restart need not be getPlayback().
    const reopened = new MusicPlayback(library, files, new MusicMedia())
    expect(await reopened.control(context, { action: 'mode', mode: 'shuffle' })).toMatchObject(
      stopped
    )
    files.checkTrack.mockResolvedValue({ filePath: track.filePath, mimeType })
    expect(await reopened.control(context, { action: 'play' })).toMatchObject({
      media: { mimeType },
      mediaError: null,
      isPlaying: true,
      state: { positionSeconds: 3 }
    })
  })

  it('ignores progress while paused and events queued before resuming without recounting the play', async () => {
    const playing = await playback.control(context, { action: 'play', trackId: track.id })
    const { revision } = playing.state
    await playback.control(context, { action: 'started', revision })
    await playback.control(context, { action: 'progress', positionSeconds: 4, revision })
    const paused = await playback.control(context, { action: 'pause' })
    expect(paused.state.revision).not.toBe(revision)
    await playback.control(context, {
      action: 'progress',
      revision: paused.state.revision,
      positionSeconds: 0
    })
    const resumed = await playback.control(context, { action: 'play' })
    expect(resumed).toMatchObject({
      media: playing.media,
      isPlaying: true,
      state: { positionSeconds: 4 }
    })
    expect(await playback.control(context, { action: 'ended', revision })).toEqual(resumed)
    expect(
      await playback.control(context, { action: 'progress', revision, positionSeconds: 0 })
    ).toEqual(resumed)
    await playback.control(context, { action: 'started', revision: resumed.state.revision })
    expect((await library.listHistory(context.userId, {})).items).toMatchObject([{ playCount: 1 }])

    // No explicit pause was saved when the old process closed.
    const reopened = new MusicPlayback(library, files, new MusicMedia())
    const restarted = await reopened.control(context, { action: 'play' })
    expect(restarted.state.revision).not.toBe(resumed.state.revision)
    expect(
      await reopened.control(context, { action: 'ended', revision: resumed.state.revision })
    ).toEqual(restarted)
  })
})

describe('audio protocol ranges and descriptors', () => {
  it('accepts case-insensitive byte units and clamps arbitrary decimal endpoints without overflow', () => {
    const huge = '9'.repeat(400)
    expect(byteRange('Bytes=2-', 10)).toEqual({ start: 2, end: 9, partial: true })
    expect(byteRange(`bytes=3-${huge}`, 10)).toEqual({ start: 3, end: 9, partial: true })
    expect(byteRange(`bytes=-${huge}`, 10)).toEqual({ start: 0, end: 9, partial: true })
    expect(byteRange(`bytes=${huge}-`, 10)).toBeNull()
    expect(byteRange('bytes=-0', 10)).toBeNull()
    expect(byteRange('items=2-4', 10)).toEqual({ start: 0, end: 9, partial: false })
  })

  it('releases files on HEAD, unsatisfiable ranges, aborted requests and cancelled bodies', async () => {
    const scratch = await mkdtemp(join(tmpdir(), 'mutsumi-playback-'))
    try {
      const filePath = join(scratch, 'fixture.wav')
      const size = 8 * 1024 * 1024
      const fixture = await open(filePath, 'wx')
      try {
        await fixture.truncate(size)
      } finally {
        await fixture.close()
      }
      const media = new MusicMedia()
      const { url } = media.issue(
        mimeType,
        () => undefined,
        async () => ({ filePath, mimeType })
      )
      const opened = vi.spyOn(audio, 'openAudioFile')
      const lastHandle = () => opened.mock.results[opened.mock.results.length - 1].value!
      const head = await media.serve(
        new Request(url, { method: 'HEAD', headers: { Range: 'bytes=4-7' } })
      )
      expect(head.status).toBe(200)
      expect(head.headers.get('content-length')).toBe(String(size))
      expect(head.headers.get('content-range')).toBeNull()
      expect(head.body).toBeNull()
      expect((await lastHandle()).fd).toBe(-1)
      const invalid = await media.serve(new Request(url, { headers: { Range: `bytes=${size}-` } }))
      expect(invalid.status).toBe(416)
      expect(invalid.headers.get('content-range')).toBe(`bytes */${size}`)
      expect((await lastHandle()).fd).toBe(-1)

      const controller = new AbortController()
      const abandoned = await media.serve(new Request(url, { signal: controller.signal }))
      const abortedFile = await lastHandle()
      controller.abort()
      await expect(abandoned.arrayBuffer()).rejects.toMatchObject({ name: 'AbortError' })
      await vi.waitFor(() => expect(abortedFile.fd).toBe(-1))
      const next = await media.serve(new Request(url))
      const cancelledFile = await lastHandle()
      await next.body!.cancel()
      await vi.waitFor(() => expect(cancelledFile.fd).toBe(-1))
    } finally {
      await rm(scratch, { recursive: true, force: true })
    }
  })
})
