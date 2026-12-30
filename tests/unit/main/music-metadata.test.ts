import 'reflect-metadata'
import { createHash } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DataType, Sequelize } from 'sequelize-typescript'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DiaryImage } from '../../../src/main/database/models/diary-image.model'
import { Diary } from '../../../src/main/database/models/diary.model'
import { MusicTrack, musicModels } from '../../../src/main/database/models/music.model'
import { migrateMusicMetadataColumns } from '../../../src/main/database/music-metadata-migration'
import { Notebook } from '../../../src/main/database/models/notebook.model'
import { User } from '../../../src/main/database/models/user.model'
import { AppError } from '../../../src/main/errors'
import * as audio from '../../../src/main/music/audio'
import { BilibiliClient } from '../../../src/main/music/bilibili'
import { MusicFiles } from '../../../src/main/music/files'
import type { MusicContext } from '../../../src/main/music/files'
import { MusicLibrary } from '../../../src/main/music/library'
import { MusicMedia } from '../../../src/main/music/media'
import { MusicStorage } from '../../../src/main/music/storage'

vi.mock('../../../src/main/logger', () => ({ default: { info: vi.fn(), warn: vi.fn() } }))

const guard = () => undefined

describe('music metadata persistence and manual corrections', () => {
  let work: string
  let database: Sequelize
  let library: MusicLibrary
  let files: MusicFiles
  let account: MusicContext
  let other: MusicContext
  let trackId: number

  beforeEach(async () => {
    work = await mkdtemp(join(tmpdir(), 'mutsumi-metadata-'))
    database = new Sequelize({
      dialect: 'sqlite',
      storage: join(work, 'metadata.db'),
      logging: false,
      models: [User, Notebook, Diary, DiaryImage, ...musicModels]
    })
    await database.sync()
    const storage = new MusicStorage({
      userData: join(work, 'app-data', 'mutsumi-dev'),
      appData: join(work, 'app-data'),
      isPackaged: false,
      appPath: join(work, 'app'),
      installPath: join(work, 'install')
    })
    library = new MusicLibrary(database, storage.defaultRoot)
    files = new MusicFiles(library, storage, new MusicMedia(), new BilibiliClient())
    await files.initialize()
    const first = await User.create({
      name: 'Listener One',
      email: 'meta-one@example.test',
      password: 'test-password'
    })
    const second = await User.create({
      name: 'Listener Two',
      email: 'meta-two@example.test',
      password: 'test-password'
    })
    account = { userId: first.id, owner: {}, guard }
    other = { userId: second.id, owner: {}, guard }
    const track = await MusicTrack.create({
      userId: first.id,
      title: 'Wind rehearsal',
      source: 'local',
      sourceKey: 'local-fixture',
      durationSeconds: 30,
      mimeType: 'audio/wav',
      filePath: 'missing.wav',
      sizeBytes: 44
    })
    trackId = track.id
  })

  afterEach(async () => {
    await database.close()
    await rm(work, { recursive: true, force: true })
  })

  it('saves manual titles and artist, marks the source manual, and persists across reopen', async () => {
    const saved = await library.updateTrackMetadata(
      account.userId,
      {
        trackId,
        originalTitle: 'Alter Ego',
        translatedTitle: '顔',
        artist: 'Ave Mujica'
      },
      guard
    )
    expect(saved).toMatchObject({
      title: 'Alter Ego',
      originalTitle: 'Alter Ego',
      translatedTitle: '顔',
      artist: 'Ave Mujica',
      metadataSource: 'manual'
    })
    await database.close()
    database = new Sequelize({
      dialect: 'sqlite',
      storage: join(work, 'metadata.db'),
      logging: false,
      models: [User, Notebook, Diary, DiaryImage, ...musicModels]
    })
    library = new MusicLibrary(database, '')
    expect(await library.getTracks(account.userId, [trackId])).toEqual([saved])
    await expect(
      library.updateTrackMetadata(
        other.userId,
        { trackId, originalTitle: 'Foreign', translatedTitle: 'Foreign', artist: null },
        guard
      )
    ).rejects.toMatchObject({ code: 'MUSIC_TRACK_NOT_FOUND' })
  })

  it('fills a missing translated title from the original title before saving', async () => {
    const saved = await library.updateTrackMetadata(
      account.userId,
      { trackId, originalTitle: 'Colorful', translatedTitle: '', artist: null },
      guard
    )
    expect(saved).toMatchObject({
      originalTitle: 'Colorful',
      translatedTitle: 'Colorful',
      artist: null,
      metadataSource: 'manual'
    })
    const fallback = await library.updateTrackMetadata(
      account.userId,
      { trackId, originalTitle: '  ', translatedTitle: '色彩', artist: '  ' },
      guard
    )
    expect(fallback).toMatchObject({
      originalTitle: '色彩',
      translatedTitle: '色彩',
      artist: null
    })
  })

  it('stores standardized Bilibili metadata and protects manual values on re-import', async () => {
    const content = Buffer.from('metadata fixture')
    vi.spyOn(BilibiliClient.prototype, 'download').mockImplementation(
      async ({ page = 1 }, path) => {
        await writeFile(path, content, { flag: 'wx' })
        return {
          candidate: {
            bvid: 'BV1GJ411x7h7',
            page,
            cid: 42,
            title: 'Ave Mujica - 顔（Alter Ego）(Official Music Video)',
            rawTitle: 'Ave Mujica - 顔（Alter Ego）(Official Music Video)',
            originalTitle: 'Alter Ego',
            translatedTitle: '顔',
            artist: 'Ave Mujica',
            metadataSource: 'auto',
            album: null,
            coverUrl: null,
            durationSeconds: 3,
            sourceUrl: `https://www.bilibili.com/video/BV1GJ411x7h7?p=${page}`
          },
          sizeBytes: content.length,
          sha256: createHash('sha256').update(content).digest('hex'),
          codec: 'mp4a.40.2',
          bitrate: 100_000
        }
      }
    )
    await files.initialize()
    vi.spyOn(audio, 'inspectAudio').mockResolvedValue({
      title: 'ignored',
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
    const first = await files.preview(account, { bvid: 'BV1GJ411x7h7', page: 1 })
    expect(first.candidate).toMatchObject({
      rawTitle: 'Ave Mujica - 顔（Alter Ego）(Official Music Video)',
      originalTitle: 'Alter Ego',
      translatedTitle: '顔',
      artist: 'Ave Mujica',
      metadataSource: 'auto'
    })
    const added = await files.confirm(account, {
      previewId: first.previewId,
      playlistId: favorite.id
    })
    expect(added).toMatchObject({
      title: 'Alter Ego',
      rawTitle: 'Ave Mujica - 顔（Alter Ego）(Official Music Video)',
      originalTitle: 'Alter Ego',
      translatedTitle: '顔',
      artist: 'Ave Mujica',
      metadataSource: 'auto',
      sourceUrl: 'https://www.bilibili.com/video/BV1GJ411x7h7?p=1'
    })
    await library.updateTrackMetadata(
      account.userId,
      {
        trackId: added.id,
        originalTitle: 'Manual Original',
        translatedTitle: 'Manual Translation',
        artist: 'Manual Artist'
      },
      guard
    )
    const second = await files.preview(account, { bvid: 'BV1GJ411x7h7', page: 1 })
    const reconfirmed = await files.confirm(account, {
      previewId: second.previewId,
      playlistId: favorite.id
    })
    expect(reconfirmed).toMatchObject({
      id: added.id,
      originalTitle: 'Manual Original',
      translatedTitle: 'Manual Translation',
      artist: 'Manual Artist',
      metadataSource: 'manual',
      rawTitle: 'Ave Mujica - 顔（Alter Ego）(Official Music Video)'
    })
    expect(
      (await library.listTracks(account.userId, { query: 'Manual Original' })).items
    ).toMatchObject([{ id: added.id }])
    await expect(
      files.confirm(account, { previewId: second.previewId, playlistId: favorite.id })
    ).resolves.toMatchObject({ id: added.id })
    await expect(
      files.confirm(account, {
        previewId: second.previewId,
        playlistId: favorite.id,
        metadata: {
          originalTitle: 'Edited At Confirm',
          translatedTitle: 'Edited Translation',
          artist: 'Edited Artist'
        }
      })
    ).resolves.toMatchObject({
      originalTitle: 'Edited At Confirm',
      translatedTitle: 'Edited Translation',
      artist: 'Edited Artist',
      metadataSource: 'manual'
    })
    await expect(
      files.confirm(account, { previewId: 'missing', playlistId: favorite.id })
    ).rejects.toBeInstanceOf(AppError)
  })

  it('adds metadata columns to legacy tables and fills safe fallback values', async () => {
    const legacy = new Sequelize({
      dialect: 'sqlite',
      storage: join(work, 'legacy.db'),
      logging: false
    })
    const queryInterface = legacy.getQueryInterface()
    await legacy.query(
      'CREATE TABLE music_tracks (id INTEGER PRIMARY KEY, title TEXT NOT NULL, source TEXT NOT NULL)'
    )
    await legacy.query(
      "INSERT INTO music_tracks (id, title, source) VALUES (1, 'Legacy title', 'bilibili')"
    )
    await migrateMusicMetadataColumns(legacy)
    const columns = await queryInterface.describeTable('music_tracks')
    expect(Object.keys(columns)).toEqual(
      expect.arrayContaining(['raw_title', 'original_title', 'translated_title', 'metadata_source'])
    )
    const [rows] = await legacy.query(
      'SELECT title, raw_title, original_title, translated_title, metadata_source FROM music_tracks'
    )
    expect(rows).toEqual([
      {
        title: 'Legacy title',
        raw_title: 'Legacy title',
        original_title: 'Legacy title',
        translated_title: 'Legacy title',
        metadata_source: 'fallback'
      }
    ])
    await migrateMusicMetadataColumns(legacy)
    const [count] = await legacy.query('SELECT COUNT(*) AS total FROM music_tracks')
    expect(count).toEqual([{ total: 1 }])
    const fresh = new Sequelize({
      dialect: 'sqlite',
      storage: ':memory:',
      logging: false,
      models: [User, Notebook, Diary, DiaryImage, ...musicModels]
    })
    await fresh.sync()
    await migrateMusicMetadataColumns(fresh)
    const [modelColumns] = await fresh.query('PRAGMA table_info(music_tracks)')
    expect(
      (modelColumns as Array<{ name: string; type: string; notnull: number }>).find(
        (column) => column.name === 'metadata_source'
      )
    ).toMatchObject({ type: DataType.TEXT.key })
    await legacy.close()
    await fresh.close()
  })
})
