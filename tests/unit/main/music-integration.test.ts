import 'reflect-metadata'
import { createHash } from 'node:crypto'
import {
  access,
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
  writeFile
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Sequelize } from 'sequelize-typescript'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DiaryImage } from '../../../src/main/database/models/diary-image.model'
import { Diary } from '../../../src/main/database/models/diary.model'
import {
  MusicTrack,
  MusicTrackLyric,
  musicModels
} from '../../../src/main/database/models/music.model'
import { Notebook } from '../../../src/main/database/models/notebook.model'
import { User } from '../../../src/main/database/models/user.model'
import { AppError } from '../../../src/main/errors'
import * as audio from '../../../src/main/music/audio'
import { BilibiliClient } from '../../../src/main/music/bilibili'
import { MusicFiles } from '../../../src/main/music/files'
import type { MusicContext } from '../../../src/main/music/files'
import { MusicLibrary } from '../../../src/main/music/library'
import { MusicMedia } from '../../../src/main/music/media'
import { MusicPlayback } from '../../../src/main/music/playback'
import { MusicStorage } from '../../../src/main/music/storage'

vi.mock('../../../src/main/logger', () => ({ default: { info: vi.fn(), warn: vi.fn() } }))

function wave(seconds: number): Buffer {
  const bytes = 8_000 * seconds
  const wav = Buffer.alloc(44 + bytes, 128)
  wav.write('RIFF', 0)
  wav.writeUInt32LE(wav.length - 8, 4)
  wav.write('WAVEfmt ', 8)
  wav.writeUInt32LE(16, 16)
  wav.writeUInt16LE(1, 20)
  wav.writeUInt16LE(1, 22)
  wav.writeUInt32LE(8_000, 24)
  wav.writeUInt32LE(8_000, 28)
  wav.writeUInt16LE(1, 32)
  wav.writeUInt16LE(8, 34)
  wav.write('data', 36)
  wav.writeUInt32LE(bytes, 40)
  return wav
}

const guard = () => undefined

describe('music backend on isolated SQLite and disk storage', () => {
  let work: string
  let database: Sequelize
  let storage: MusicStorage
  let library: MusicLibrary
  let media: MusicMedia
  let files: MusicFiles
  let playback: MusicPlayback
  let account: MusicContext
  let other: MusicContext
  let a: string
  let b: string

  // Reopening the same file tests persistence independently of the playback service's memory.
  async function boot() {
    database = new Sequelize({
      dialect: 'sqlite',
      storage: join(work, 'music-integration.db'),
      logging: false,
      models: [User, Notebook, Diary, DiaryImage, ...musicModels]
    })
    await database.sync()
    storage = new MusicStorage({
      userData: join(work, 'app-data', 'mutsumi-dev'),
      appData: join(work, 'app-data'),
      isPackaged: false,
      appPath: join(work, 'app'),
      installPath: join(work, 'install')
    })
    library = new MusicLibrary(database, storage.defaultRoot)
    media = new MusicMedia()
    files = new MusicFiles(library, storage, media, new BilibiliClient())
    playback = new MusicPlayback(library, files, media)
    await files.initialize()
  }

  beforeEach(async () => {
    work = await realpath(await mkdtemp(join(tmpdir(), 'mutsumi-music-integration-')))
    await boot()
    const first = await User.create({
      name: 'Listener One',
      email: 'one@example.test',
      password: 'test-password'
    })
    const second = await User.create({
      name: 'Listener Two',
      email: 'two@example.test',
      password: 'test-password'
    })
    account = { userId: first.id, owner: {}, guard }
    other = { userId: second.id, owner: {}, guard }
    a = join(work, 'First.wav')
    b = join(work, 'Second.wav')
    await writeFile(a, wave(5))
    await writeFile(b, wave(8))
  })

  afterEach(async () => {
    await database?.close()
    await rm(work, { recursive: true, force: true })
  })

  it('copies originals, reads duration, deduplicates bytes, and reports malformed audio', async () => {
    const folder = join(work, 'selected')
    await mkdir(join(folder, 'nested'), { recursive: true })
    const identical = join(folder, 'nested', 'Renamed.wav')
    const invalid = join(folder, 'not-a-song.wav')
    await copyFile(a, identical)
    await writeFile(invalid, 'not audio')
    await writeFile(join(folder, 'ignore.txt'), 'not audio')
    const found = await audio.scanAudioFolder(folder, guard)
    expect(found.paths).toHaveLength(2)
    const first = await files.importLocal(account, [a, ...found.paths], false)
    expect(first.imported).toMatchObject([
      { title: 'First', durationSeconds: 5, source: 'local', sizeBytes: 40_044 }
    ])
    expect(first.duplicates).toEqual(first.imported)
    expect(first.issues).toEqual([{ name: 'not-a-song.wav', code: 'MUSIC_UNSUPPORTED_AUDIO' }])
    expect(await readFile(a)).toEqual(wave(5))
    expect(await readdir(join(storage.defaultRoot, 'tracks'))).toHaveLength(1)
    const imported = (await files.importLocal(other, [a], false)).imported[0]
    expect(imported.id).not.toBe(first.imported[0].id)
    expect((await library.listTracks(account.userId, {})).items).toEqual(first.imported)
    expect(first.imported[0]).not.toHaveProperty('filePath')
  })

  it('searches and removes only owned tracks, pruning playback without autoplay', async () => {
    const {
      imported: [first, second]
    } = await files.importLocal(account, [a, b], false)
    const {
      imported: [foreign]
    } = await files.importLocal(other, [a], false)
    expect(await library.listTracks(account.userId, { query: 'FIRST' })).toMatchObject({
      items: [{ id: first.id }]
    })
    expect((await library.listTracks(account.userId, { query: '%' })).items).toEqual([])
    expect(
      (await library.getTracks(account.userId, [second.id, foreign.id, first.id])).map(
        ({ id }) => id
      )
    ).toEqual([second.id, first.id])
    await expect(files.removeTracks(account, [first.id, foreign.id])).rejects.toMatchObject({
      code: 'MUSIC_TRACK_NOT_FOUND'
    })
    expect(await library.getTracks(account.userId, [first.id, second.id])).toHaveLength(2)
    const { filePath } = await files.resolveTrack(account.userId, first.id)
    const [favorites] = await library.listPlaylists(account.userId, guard)
    await library.write(guard, (transaction) =>
      library.editPlaylist(account.userId, favorites.id, [first.id, second.id], 'add', transaction)
    )
    const playing = await playback.control(account, { action: 'play', playlistId: favorites.id })
    await playback.control(account, { action: 'started', revision: playing.state.revision })
    expect(await files.removeTracks(account, [first.id])).toEqual({ removed: 1, filesRetained: 0 })
    expect(await playback.get(account)).toMatchObject({
      isPlaying: false,
      state: { trackId: null, queueTrackIds: [second.id], revision: playing.state.revision + 1 }
    })
    expect(await library.listPlaylists(account.userId, guard)).toMatchObject([
      { trackIds: [second.id] }
    ])
    expect((await library.listHistory(account.userId, {})).items).toEqual([])
    await expect(access(filePath)).rejects.toMatchObject({ code: 'ENOENT' })
    expect(await readFile(a)).toEqual(wave(5))
    expect(await library.getTracks(other.userId, [foreign.id])).toHaveLength(1)
  })

  it('clears recent plays without removing tracks or another account’s history', async () => {
    const {
      imported: [first]
    } = await files.importLocal(account, [a], false)
    const {
      imported: [second]
    } = await files.importLocal(other, [b], false)
    for (const [actor, trackId] of [
      [account, first.id],
      [other, second.id]
    ] as const) {
      const playing = await playback.control(actor, { action: 'play', trackId })
      await playback.control(actor, { action: 'started', revision: playing.state.revision })
    }
    await library.clearHistory(account.userId, guard)
    expect((await library.listHistory(account.userId, {})).items).toEqual([])
    expect((await library.listHistory(other.userId, {})).items).toMatchObject([
      { track: { id: second.id }, playCount: 1 }
    ])
    expect(await library.getTracks(account.userId, [first.id])).toHaveLength(1)
  })

  it('rejects compressed WAVE codecs and non-MP4 AAC mislabeled as M4A', async () => {
    const compressed = join(work, 'compressed.wav')
    const mislabeled = join(work, 'mislabeled.m4a')
    const wav = wave(1)
    wav.writeUInt16LE(0x0011, 20) // WAVE_FORMAT_DVI_ADPCM, not PCM
    await writeFile(compressed, wav)
    wav.writeUInt16LE(0x00ff, 20) // WAVE_FORMAT_RAW_AAC1, still a RIFF container
    await writeFile(mislabeled, wav)
    const result = await files.importLocal(account, [compressed, mislabeled], false)
    expect(result.imported).toEqual([])
    expect(result.issues).toEqual([
      { name: 'compressed.wav', code: 'MUSIC_UNSUPPORTED_AUDIO' },
      { name: 'mislabeled.m4a', code: 'MUSIC_UNSUPPORTED_AUDIO' }
    ])
    expect(await readdir(join(storage.defaultRoot, 'tracks'))).toEqual([])
  })

  it('persists default and custom playlist order, queue, progress, history and playback preferences', async () => {
    const {
      imported: [first, second]
    } = await files.importLocal(account, [a, b], false)
    const [favorite] = await library.listPlaylists(account.userId, guard)
    expect(favorite.kind).toBe('favorites')
    await expect(library.deletePlaylist(account.userId, favorite.id, guard)).rejects.toMatchObject({
      code: 'MUSIC_DEFAULT_PLAYLIST'
    })
    const playlist = await library.createPlaylist(account.userId, 'Commute', guard)
    const edit = (ids: number[], action: 'add' | 'remove' | 'reorder') =>
      library.write(guard, (tx) =>
        library.editPlaylist(account.userId, playlist.id, ids, action, tx)
      )
    const foreign = (await files.importLocal(other, [a], false)).imported[0]
    await expect(edit([first.id, foreign.id], 'add')).rejects.toMatchObject({
      code: 'MUSIC_TRACK_NOT_FOUND'
    })
    expect((await library.listPlaylists(account.userId, guard))[1].trackIds).toEqual([])
    await edit([first.id, second.id, first.id], 'add')
    await expect(edit([first.id], 'reorder')).rejects.toMatchObject({
      code: 'MUSIC_PLAYLIST_ORDER'
    })
    expect((await edit([second.id, first.id], 'reorder')).trackIds).toEqual([second.id, first.id])
    await library.renamePlaylist(account.userId, playlist.id, 'Road music', guard)
    await expect(
      library.renamePlaylist(other.userId, playlist.id, 'Foreign', guard)
    ).rejects.toMatchObject({ code: 'MUSIC_PLAYLIST_NOT_FOUND' })
    const playing = await playback.control(account, { action: 'play', playlistId: playlist.id })
    expect(playing).toMatchObject({ isPlaying: true, state: { trackId: second.id } })
    const started = { action: 'started', revision: playing.state.revision } as const
    await playback.control(account, started)
    await playback.control(account, started)
    const seek = await playback.control(account, { action: 'seek', positionSeconds: 2.5 })
    expect(seek.media).toEqual(playing.media)
    await playback.control(account, {
      action: 'progress',
      revision: playing.state.revision,
      positionSeconds: 1
    })
    await playback.control(account, { action: 'mode', mode: 'repeat-one' })
    await playback.control(account, { action: 'volume', volume: 0.4 })
    await database.close()
    await boot()
    expect(await playback.get(account)).toMatchObject({
      isPlaying: false,
      state: { trackId: second.id, positionSeconds: 2.5, mode: 'repeat-one', volume: 0.4 }
    })
    expect((await library.listHistory(account.userId, {})).items).toMatchObject([
      { track: { id: second.id }, playCount: 1 }
    ])
    expect((await library.listHistory(other.userId, {})).items).toEqual([])
    expect((await library.listPlaylists(account.userId, guard))[1]).toMatchObject({
      name: 'Road music',
      trackIds: [second.id, first.id]
    })
    const resumed = await playback.control(account, { action: 'play' })
    const looped = await playback.control(account, {
      action: 'ended',
      revision: resumed.state.revision
    })
    expect(looped.state).toMatchObject({ trackId: second.id, positionSeconds: 0 })
    const skipped = await playback.control(account, { action: 'next' })
    expect(skipped.state.trackId).toBe(first.id)
    await edit([second.id], 'remove')
    expect((await library.listPlaylists(account.userId, guard))[1].trackIds).toEqual([first.id])
    await library.deletePlaylist(account.userId, playlist.id, guard)
    expect((await playback.get(account)).state.playlistId).toBeNull()
    expect((await library.listTracks(account.userId, {})).items).toHaveLength(2)
  })

  it('does not recreate an established default library when its disk contents are missing', async () => {
    const root = storage.defaultRoot
    const original = join(work, 'offline-library')
    const {
      imported: [track]
    } = await files.importLocal(account, [a], false)
    await rename(root, original)
    await database.close()
    await boot()
    expect(await files.getStorage()).toMatchObject({ root, isDefault: true, available: false })
    await expect(files.migrateStorage(null, 'move', guard, vi.fn())).rejects.toMatchObject({
      code: 'MUSIC_STORAGE_UNAVAILABLE'
    })
    await expect(access(root)).rejects.toMatchObject({ code: 'ENOENT' })
    await rename(original, root)
    expect(await readFile((await files.resolveTrack(account.userId, track.id)).filePath)).toEqual(
      wave(5)
    )
  })

  it('keeps favorites first even if custom playlists were created before the first listing', async () => {
    const custom = await library.createPlaylist(account.userId, 'Commute', guard)
    const first = await library.listPlaylists(account.userId, guard)
    expect(first).toMatchObject([{ kind: 'favorites' }, { id: custom.id }])
    expect(await library.listPlaylists(account.userId, guard)).toEqual(first)
  })

  it('moves all accounts together, and keeps the old root if a DB reference cannot migrate', async () => {
    await files.importLocal(account, [a], false)
    const foreign = (await files.importLocal(other, [b], false)).imported[0]
    const oldRoot = storage.defaultRoot
    const dest = join(work, 'volume')
    await mkdir(dest)
    const progress = vi.fn()
    const move = await files.migrateStorage(dest, 'move', guard, progress)
    expect(move).toMatchObject({ phase: 'done', total: 2, copied: 2, removed: 2, failed: 0 })
    expect(progress.mock.calls.map(([event]) => event.phase)).toEqual(
      expect.arrayContaining(['copying', 'committing', 'cleaning', 'done'])
    )
    expect(await readdir(join(oldRoot, 'tracks'))).toEqual([])
    await expect(
      readFile((await files.resolveTrack(other.userId, foreign.id)).filePath)
    ).resolves.toEqual(wave(8))
    const missing = await MusicTrack.findByPk(foreign.id)
    await rm(missing!.filePath)
    const rollback = await files.migrateStorage(null, 'move', guard, progress)
    expect(rollback).toMatchObject({ phase: 'failed', removed: 0, root: move.root })
    expect(await library.root()).toBe(move.root)
    expect(await readdir(join(move.root, 'tracks'))).toHaveLength(1)
    await database.close()
    await boot()
    expect(await files.getStorage()).toMatchObject({
      root: move.root,
      available: true,
      isDefault: false
    })
  })

  it('keeps preview bytes out of the library until scoped, idempotent playlist confirmation', async () => {
    const bvid = 'BV1GJ411x7h7'
    const sourceUrl = `https://www.bilibili.com/video/${bvid}?p=2`
    const content = Buffer.from('isolated audio fixture')
    const download = vi
      .spyOn(BilibiliClient.prototype, 'download')
      .mockImplementation(async ({ page = 1 }, path) => {
        await writeFile(path, content, { flag: 'wx' })
        return {
          candidate: {
            bvid,
            page,
            cid: 42,
            title: 'Test audio',
            rawTitle: 'Test audio',
            originalTitle: 'Test audio',
            translatedTitle: 'Test audio',
            artist: 'Artist',
            metadataSource: 'fallback',
            album: 'Album',
            coverUrl: null,
            durationSeconds: 3,
            sourceUrl: `https://www.bilibili.com/video/${bvid}?p=${page}`
          },
          sizeBytes: content.length,
          sha256: createHash('sha256').update(content).digest('hex'),
          codec: 'mp4a.40.2',
          bitrate: 100_000
        }
      })
    vi.spyOn(audio, 'inspectAudio').mockResolvedValue({
      title: 'Test audio',
      artist: null,
      album: null,
      durationSeconds: 3,
      mimeType: 'audio/mp4',
      codec: 'MPEG-4/AAC',
      bitrate: 98_000,
      sampleRate: 48_000,
      channels: 2
    })
    const preview = await files.preview(account, { bvid, page: 2 })
    expect(download).toHaveBeenCalledOnce()
    expect((await library.listTracks(account.userId, {})).items).toEqual([])
    const [favorite] = await library.listPlaylists(account.userId, guard)
    const foreign = await library.createPlaylist(other.userId, 'Foreign', guard)
    await expect(
      files.confirm(other, { previewId: preview.previewId, playlistId: foreign.id })
    ).rejects.toMatchObject({
      code: 'MUSIC_PREVIEW_EXPIRED'
    })
    await expect(
      files.confirm(account, { previewId: preview.previewId, playlistId: foreign.id })
    ).rejects.toMatchObject({
      code: 'MUSIC_PLAYLIST_NOT_FOUND'
    })
    const cached = download.mock.calls[0][1]
    await writeFile(cached, Buffer.alloc(content.length))
    await expect(
      files.confirm(account, { previewId: preview.previewId, playlistId: favorite.id })
    ).rejects.toMatchObject({
      code: 'MUSIC_FILE_INVALID'
    })
    expect(await readdir(join(storage.defaultRoot, 'tracks'))).toEqual([])
    expect((await library.listTracks(account.userId, {})).items).toEqual([])
    await writeFile(cached, content)
    const result = await files.confirm(account, {
      previewId: preview.previewId,
      playlistId: favorite.id
    })
    expect(result).toMatchObject({
      bvid,
      sourceUrl,
      cid: 42,
      page: 2,
      source: 'bilibili',
      codec: 'mp4a.40.2'
    })
    expect(
      (await library.listTracks(account.userId, { query: bvid.toLowerCase() })).items
    ).toMatchObject([{ id: result.id }])
    expect(
      (await files.confirm(account, { previewId: preview.previewId, playlistId: favorite.id })).id
    ).toBe(result.id)
    expect(await library.listPlaylists(account.userId, guard)).toMatchObject([
      { id: favorite.id, trackIds: [result.id] }
    ])
    expect(await readdir(join(storage.defaultRoot, 'tracks'))).toHaveLength(1)
    const dest = join(work, 'disk')
    await mkdir(dest)
    expect(await files.migrateStorage(dest, 'copy', guard, () => undefined)).toMatchObject({
      phase: 'done',
      copied: 2,
      removed: 0
    })
    const streamed = await media.serve(new Request(preview.media.url))
    expect(await streamed.text()).toBe('isolated audio fixture')
    const reordered = await files.preview(account, { bvid, page: 1 })
    expect(
      await files.confirm(account, { previewId: reordered.previewId, playlistId: favorite.id })
    ).toMatchObject({
      id: result.id,
      page: 1,
      sourceUrl: `https://www.bilibili.com/video/${bvid}?p=1`
    })
    expect(await readdir(join(await library.root(), 'tracks'))).toHaveLength(1)
  })

  it('serves only authorized byte ranges and reports missing managed audio', async () => {
    let active = true
    account.guard = () => {
      if (!active) throw new AppError('Revoked', 'OPERATION_CANCELLED')
    }
    const {
      imported: [track]
    } = await files.importLocal(account, [a], false)
    const playing = await playback.control(account, { action: 'play', trackId: track.id })
    const url = playing.media!.url
    expect(url).toMatch(/^mutsumi-audio:\/\/media\/[a-f0-9]{64}$/)
    const range = await media.serve(new Request(url, { headers: { Range: 'bytes=0-3' } }))
    expect(range.status).toBe(206)
    expect(range.headers.get('content-range')).toBe(`bytes 0-3/${track.sizeBytes}`)
    expect(await range.text()).toBe('RIFF')
    expect(
      (await media.serve(new Request(url, { headers: { Range: 'bytes=0-3,10-12' } }))).status
    ).toBe(416)
    expect((await media.serve(new Request(`${url}?path=private`))).status).toBe(404)
    const head = await media.serve(new Request(url, { method: 'HEAD' }))
    expect(head.headers.get('content-length')).toBe(String(track.sizeBytes))
    expect(await head.text()).toBe('')
    active = false
    expect((await media.serve(new Request(url))).status).toBe(403)
    expect(await playback.get(other)).toMatchObject({ isPlaying: false, media: null })
    const storedFile = (await files.resolveTrack(account.userId, track.id)).filePath
    await access(storedFile)
    await rm(storedFile)
    active = true
    expect(await playback.get(account)).toMatchObject({
      isPlaying: false,
      media: null,
      mediaError: 'MUSIC_FILE_MISSING'
    })
    await expect(playback.control(account, { action: 'play' })).rejects.toMatchObject({
      code: 'MUSIC_FILE_MISSING'
    })
  })

  it('keeps cached lyrics attached across local deduplication and Bilibili part reordering', async () => {
    const {
      imported: [local]
    } = await files.importLocal(account, [a], false)
    const {
      imported: [otherLocal]
    } = await files.importLocal(other, [a], false)
    await MusicTrackLyric.create({
      userId: account.userId,
      trackId: local.id,
      source: 'manual',
      providerTrackId: null,
      lrcText: '[00:01.00]Owner lyric',
      translatedLrcText: null,
      status: 'matched',
      errorCode: null,
      matchedAt: new Date(),
      retryAfter: null
    })
    const duplicate = await files.importLocal(account, [a], false)
    expect(duplicate.duplicates[0].id).toBe(local.id)
    expect(
      await MusicTrackLyric.findOne({ where: { userId: account.userId, trackId: local.id } })
    ).toMatchObject({ source: 'manual', lrcText: '[00:01.00]Owner lyric' })
    expect(
      await MusicTrackLyric.count({ where: { userId: other.userId, trackId: otherLocal.id } })
    ).toBe(0)

    // Missing managed file re-import keeps the track id and its lyric row.
    const storedLocal = (await files.resolveTrack(account.userId, local.id)).filePath
    await rm(storedLocal)
    const restored = await files.importLocal(account, [a], false)
    expect(restored.duplicates[0].id).toBe(local.id)
    expect(
      await MusicTrackLyric.findOne({ where: { userId: account.userId, trackId: local.id } })
    ).toMatchObject({ source: 'manual', lrcText: '[00:01.00]Owner lyric' })

    const bvid = 'BV1GJ411x7h8'
    const content = Buffer.from('dedup bilibili audio')
    vi.spyOn(BilibiliClient.prototype, 'download').mockImplementation(
      async ({ page = 1 }, path) => {
        await writeFile(path, content, { flag: 'wx' })
        return {
          candidate: {
            bvid,
            page,
            cid: 99,
            title: 'Bili song',
            rawTitle: 'Bili song',
            originalTitle: 'Bili song',
            translatedTitle: 'Bili song',
            artist: 'Uploader',
            metadataSource: 'fallback',
            album: null,
            coverUrl: null,
            durationSeconds: 3,
            sourceUrl: `https://www.bilibili.com/video/${bvid}?p=${page}`
          },
          sizeBytes: content.length,
          sha256: createHash('sha256').update(content).digest('hex'),
          codec: 'mp4a.40.2',
          bitrate: 100_000
        }
      }
    )
    vi.spyOn(audio, 'inspectAudio').mockResolvedValue({
      title: 'Bili song',
      artist: null,
      album: null,
      durationSeconds: 3,
      mimeType: 'audio/mp4',
      codec: 'MPEG-4/AAC',
      bitrate: 98_000,
      sampleRate: 48_000,
      channels: 2
    })
    const [favorite] = await library.listPlaylists(account.userId, guard)
    const firstPreview = await files.preview(account, { bvid, page: 2 })
    const savedTrack = await files.confirm(account, {
      previewId: firstPreview.previewId,
      playlistId: favorite.id
    })
    await MusicTrackLyric.create({
      userId: account.userId,
      trackId: savedTrack.id,
      source: 'netease',
      providerTrackId: 'n-99',
      lrcText: '[00:01.00]Bili lyric',
      translatedLrcText: null,
      status: 'matched',
      errorCode: null,
      matchedAt: new Date(),
      retryAfter: null
    })
    const reorderedPreview = await files.preview(account, { bvid, page: 1 })
    const mergedTrack = await files.confirm(account, {
      previewId: reorderedPreview.previewId,
      playlistId: favorite.id
    })
    expect(mergedTrack.id).toBe(savedTrack.id)
    expect(mergedTrack.page).toBe(1)
    expect(
      await MusicTrackLyric.findOne({ where: { userId: account.userId, trackId: savedTrack.id } })
    ).toMatchObject({ source: 'netease', lrcText: '[00:01.00]Bili lyric' })
  })
})
