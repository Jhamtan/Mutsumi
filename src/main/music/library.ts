/**
 * Library persistence: tracks, playlists, history and the active storage root.
 *
 * Every mutating call runs inside one transaction with the caller's operation guard
 * registered on it, so a session that ends mid-flight cannot commit. Reads use a
 * snapshot so a paged list stays consistent with the rows it was built from.
 */
import { Op, col, fn, where } from 'sequelize'
import type { Transaction } from 'sequelize'
import type { Sequelize } from 'sequelize-typescript'
import type {
  MusicHistoryDTO,
  MusicMetadataUpdateInput,
  MusicPageDTO,
  MusicPageInput,
  MusicPlaylistDTO,
  MusicTrackDTO,
  MusicTrackPageInput
} from '../../common/music'
import { normalizeTitlePair } from '../../common/music-normalize'
import {
  MusicPlaybackState,
  MusicPlayHistory,
  MusicPlaylist,
  MusicPlaylistTrack,
  MusicStorageSetting,
  MusicTrack,
  MusicTrackLyric
} from '../database/models/music.model'
import type { OperationGuard } from '../ipc/security'
import {
  registerTransactionGuard,
  withReadSnapshot,
  withTransaction
} from '../database/transaction'
import { AppError } from '../errors'

export const MUSIC_QUEUE_LIMIT = 1_000
const MUSIC_PLAYLIST_LIMIT = 100
const STORAGE_SETTINGS_ID = 1

/**
 * Drops cached failure rows after a track's lookup metadata changes so the next
 * automatic request retries immediately. Manual, matched and instrumental rows stay.
 */
export async function clearFailedLyricCache(
  userId: number,
  trackId: number,
  transaction: Transaction
): Promise<void> {
  await MusicTrackLyric.destroy({
    where: {
      userId,
      trackId,
      status: { [Op.in]: ['not_found', 'error'] },
      [Op.or]: [{ source: null }, { source: { [Op.ne]: 'manual' } }]
    },
    transaction
  })
}

export function trackDto(track: MusicTrack): MusicTrackDTO {
  const {
    id,
    title,
    rawTitle,
    originalTitle,
    translatedTitle,
    artist,
    metadataSource,
    album,
    durationSeconds,
    source,
    sourceUrl,
    bvid,
    cid,
    page,
    coverUrl,
    sizeBytes,
    codec,
    bitrate,
    sampleRate,
    channels,
    createdAt,
    updatedAt
  } = track
  return {
    id,
    title,
    rawTitle: rawTitle ?? null,
    originalTitle: originalTitle ?? null,
    translatedTitle: translatedTitle ?? null,
    artist,
    metadataSource: metadataSource ?? null,
    album,
    durationSeconds,
    source,
    sourceUrl: sourceUrl ?? null,
    bvid: bvid ?? null,
    cid: cid ?? null,
    page: page ?? null,
    coverUrl: coverUrl ?? null,
    sizeBytes,
    codec,
    bitrate,
    sampleRate,
    channels,
    createdAt: createdAt.toISOString(),
    updatedAt: updatedAt.toISOString()
  }
}

/**
 * Shapes a page of rows into the paged DTO.
 *
 * Callers fetch `limit + 1` rows so a full page can report whether another page exists
 * without a second count query.
 */
function pageResult<Row, Dto>(
  rows: Row[],
  limit: number,
  offset: number,
  map: (row: Row) => Dto
): MusicPageDTO<Dto> {
  return {
    items: rows.slice(0, limit).map(map),
    nextOffset: rows.length > limit ? offset + limit : null
  }
}

export class MusicLibrary {
  constructor(
    private readonly database: Sequelize,
    readonly defaultRoot: string
  ) {}

  /** Recheck the session at the transaction's commit boundary, not just at admission. */
  write<T>(guard: OperationGuard, operation: (transaction: Transaction) => Promise<T>): Promise<T> {
    guard()
    return withTransaction(this.database, async (transaction) => {
      registerTransactionGuard(transaction, guard)
      guard()
      return operation(transaction)
    })
  }

  read<T>(operation: (transaction: Transaction) => Promise<T>): Promise<T> {
    return withReadSnapshot(this.database, operation)
  }

  async initializeRoot(prepareDefault: () => Promise<void>): Promise<string> {
    const setting = await MusicStorageSetting.findByPk(STORAGE_SETTINGS_ID)
    if (setting) return setting.root
    // An existing library can refer to the implicit default without a settings row.
    // Only a new library may create missing directories instead of reporting them offline.
    if (!(await MusicTrack.findOne({ attributes: ['id'] }))) await prepareDefault()
    await MusicStorageSetting.create({ id: STORAGE_SETTINGS_ID, root: this.defaultRoot })
    return this.defaultRoot
  }

  async root(transaction?: Transaction): Promise<string> {
    return (
      (await MusicStorageSetting.findByPk(STORAGE_SETTINGS_ID, { transaction }))?.root ??
      this.defaultRoot
    )
  }

  async relocate(
    currentRoot: string,
    targetRoot: string,
    files: ReadonlyMap<string, string>,
    guard: OperationGuard
  ): Promise<void> {
    return this.write(guard, async (transaction) => {
      if ((await this.root(transaction)) !== currentRoot) {
        throw new AppError('Music storage changed during the operation.', 'MUSIC_STORAGE_CHANGED')
      }
      // Every account shares this root; do not strand a track owned by another account.
      const tracks = await MusicTrack.findAll({ attributes: ['id', 'filePath'], transaction })
      for (const track of tracks) {
        guard()
        const filePath = files.get(track.filePath)
        if (!filePath)
          throw new AppError('A library file could not be relocated.', 'MUSIC_FILE_MISSING')
        await track.update({ filePath }, { transaction, validate: false })
      }
      await MusicStorageSetting.upsert(
        { id: STORAGE_SETTINGS_ID, root: targetRoot },
        { transaction }
      )
    })
  }

  async listTracks(
    userId: number,
    { limit = 100, offset = 0, query }: MusicTrackPageInput
  ): Promise<MusicPageDTO<MusicTrackDTO>> {
    const term = query?.trim().toLowerCase()
    // A literal substring avoids interpreting a user's percent or underscore as a wildcard.
    const matches = term
      ? {
          [Op.or]: [
            'title',
            'raw_title',
            'original_title',
            'translated_title',
            'artist',
            'album',
            'bvid'
          ].map((field) => where(fn('instr', fn('lower', col(field)), term), { [Op.gt]: 0 }))
        }
      : {}
    const tracks = await MusicTrack.findAll({
      where: { userId, ...matches },
      order: [['id', 'DESC']],
      limit: limit + 1,
      offset
    })
    return pageResult(tracks, limit, offset, trackDto)
  }

  ownedTracks(
    userId: number,
    trackIds: number[],
    transaction?: Transaction
  ): Promise<MusicTrack[]> {
    return MusicTrack.findAll({ where: { userId, id: { [Op.in]: trackIds } }, transaction })
  }

  async getTracks(userId: number, trackIds: number[]): Promise<MusicTrackDTO[]> {
    const rows = new Map(
      (await this.ownedTracks(userId, trackIds)).map((track) => [track.id, track])
    )
    return trackIds.flatMap((id) => {
      const row = rows.get(id)
      return row ? [trackDto(row)] : []
    })
  }

  /** Saves user-corrected metadata and marks the row so later imports do not overwrite it. */
  async updateTrackMetadata(
    userId: number,
    input: MusicMetadataUpdateInput,
    guard: OperationGuard
  ): Promise<MusicTrackDTO> {
    return this.write(guard, async (transaction) => {
      const track = await this.requireTrack(userId, input.trackId, transaction)
      const previousTitles = normalizeTitlePair(
        track.originalTitle ?? track.title,
        track.translatedTitle,
        track.title
      )
      const previousArtist = track.artist?.trim() || null
      const titles = normalizeTitlePair(
        input.originalTitle,
        input.translatedTitle,
        track.originalTitle ?? track.title
      )
      const artist = input.artist?.trim() || null
      await track.update(
        {
          title: titles.originalTitle,
          originalTitle: titles.originalTitle,
          translatedTitle: titles.translatedTitle,
          artist,
          metadataSource: 'manual'
        },
        { transaction }
      )
      if (
        previousTitles.originalTitle !== titles.originalTitle ||
        previousTitles.translatedTitle !== titles.translatedTitle ||
        previousArtist !== artist
      ) {
        await clearFailedLyricCache(userId, input.trackId, transaction)
      }
      return trackDto(track)
    })
  }

  async removeTracks(userId: number, trackIds: number[], guard: OperationGuard): Promise<number> {
    return this.write(guard, async (transaction) => {
      await this.assertTrackIds(userId, trackIds, transaction)
      const state = await MusicPlaybackState.findByPk(userId, { transaction })
      if (state) {
        const requested = new Set(trackIds)
        const remaining = state.queueTrackIds.filter((id) => !requested.has(id))
        const removedCurrent = state.trackId !== null && requested.has(state.trackId)
        if (removedCurrent || remaining.length !== state.queueTrackIds.length) {
          // A removed current track invalidates stale media reports; do not autoplay its replacement.
          await state.update(
            {
              queueTrackIds: remaining,
              playlistId: remaining.length ? state.playlistId : null,
              ...(removedCurrent && {
                trackId: null,
                positionSeconds: 0,
                revision: state.revision + 1
              })
            },
            { transaction }
          )
        }
      }
      // Delete cached lyrics explicitly so an older SQLite connection without foreign-key
      // enforcement cannot leave orphaned rows behind.
      await MusicTrackLyric.destroy({
        where: { userId, trackId: { [Op.in]: trackIds } },
        transaction
      })
      return MusicTrack.destroy({ where: { userId, id: { [Op.in]: trackIds } }, transaction })
    })
  }

  async requireTrack(userId: number, id: number, transaction?: Transaction): Promise<MusicTrack> {
    const track = await MusicTrack.findOne({ where: { id, userId }, transaction })
    if (!track) throw new AppError('Track not found.', 'MUSIC_TRACK_NOT_FOUND')
    return track
  }

  async assertTrackIds(userId: number, ids: number[], transaction: Transaction): Promise<void> {
    const count = await MusicTrack.count({ where: { userId, id: { [Op.in]: ids } }, transaction })
    if (count !== ids.length) throw new AppError('A track was not found.', 'MUSIC_TRACK_NOT_FOUND')
  }

  private async requirePlaylist(
    userId: number,
    id: number,
    transaction: Transaction
  ): Promise<MusicPlaylist> {
    const playlist = await MusicPlaylist.findOne({ where: { id, userId }, transaction })
    if (!playlist) throw new AppError('Playlist not found.', 'MUSIC_PLAYLIST_NOT_FOUND')
    return playlist
  }

  private async entries(playlistId: number, transaction: Transaction): Promise<number[]> {
    const rows = await MusicPlaylistTrack.findAll({
      attributes: ['trackId'],
      where: { playlistId },
      order: [['position', 'ASC']],
      transaction
    })
    return rows.map(({ trackId }) => trackId)
  }

  private playlistDto(playlist: MusicPlaylist, trackIds: number[]): MusicPlaylistDTO {
    const { id, name, kind } = playlist
    return { id, name, kind, trackIds }
  }

  async listPlaylists(userId: number, guard: OperationGuard): Promise<MusicPlaylistDTO[]> {
    return this.write(guard, async (transaction) => {
      const playlists = await MusicPlaylist.findAll({
        where: { userId },
        order: [
          ['kind', 'DESC'],
          ['id', 'ASC']
        ],
        transaction
      })
      if (!playlists.some(({ kind }) => kind === 'favorites')) {
        playlists.unshift(
          await MusicPlaylist.create(
            { userId, name: 'Favorites', kind: 'favorites' },
            { transaction }
          )
        )
      }
      const rows = await MusicPlaylistTrack.findAll({
        attributes: ['playlistId', 'trackId'],
        where: { playlistId: playlists.map(({ id }) => id) },
        order: [['position', 'ASC']],
        transaction
      })
      const byId = new Map<number, number[]>()
      for (const { playlistId, trackId } of rows) {
        const entries = byId.get(playlistId) ?? []
        entries.push(trackId)
        byId.set(playlistId, entries)
      }
      return playlists.map((playlist) => this.playlistDto(playlist, byId.get(playlist.id) ?? []))
    })
  }

  async createPlaylist(
    userId: number,
    name: string,
    guard: OperationGuard
  ): Promise<MusicPlaylistDTO> {
    return this.write(guard, async (transaction) => {
      if (
        (await MusicPlaylist.count({ where: { userId, kind: 'custom' }, transaction })) >=
        MUSIC_PLAYLIST_LIMIT
      ) {
        throw new AppError('Playlist limit reached.', 'MUSIC_PLAYLIST_LIMIT')
      }
      return this.playlistDto(
        await MusicPlaylist.create({ userId, name, kind: 'custom' }, { transaction }),
        []
      )
    })
  }

  async renamePlaylist(
    userId: number,
    playlistId: number,
    name: string,
    guard: OperationGuard
  ): Promise<MusicPlaylistDTO> {
    return this.write(guard, async (transaction) => {
      const playlist = await this.requirePlaylist(userId, playlistId, transaction)
      this.assertCustom(playlist)
      await playlist.update({ name }, { transaction })
      return this.playlistDto(playlist, await this.entries(playlistId, transaction))
    })
  }

  async deletePlaylist(userId: number, playlistId: number, guard: OperationGuard): Promise<null> {
    return this.write(guard, async (transaction) => {
      const playlist = await this.requirePlaylist(userId, playlistId, transaction)
      this.assertCustom(playlist)
      await playlist.destroy({ transaction })
      return null
    })
  }

  private assertCustom(playlist: MusicPlaylist): void {
    if (playlist.kind !== 'custom')
      throw new AppError(
        'The default playlist cannot be modified this way.',
        'MUSIC_DEFAULT_PLAYLIST'
      )
  }

  async playlistQueue(
    userId: number,
    playlistId: number,
    transaction: Transaction
  ): Promise<number[]> {
    await this.requirePlaylist(userId, playlistId, transaction)
    return this.entries(playlistId, transaction)
  }

  async editPlaylist(
    userId: number,
    playlistId: number,
    ids: number[],
    action: 'add' | 'remove' | 'reorder',
    transaction: Transaction
  ): Promise<MusicPlaylistDTO> {
    const playlist = await this.requirePlaylist(userId, playlistId, transaction)
    const previous = await this.entries(playlistId, transaction)
    const requested = new Set(ids)
    let next: number[]
    if (action === 'add') {
      await this.assertTrackIds(userId, [...requested], transaction)
      next = [...new Set([...previous, ...requested])]
    } else if (action === 'remove') {
      next = previous.filter((id) => !requested.has(id))
    } else {
      if (
        ids.length !== previous.length ||
        requested.size !== ids.length ||
        previous.some((id) => !requested.has(id))
      ) {
        throw new AppError(
          'Reordering requires all current playlist track IDs exactly once.',
          'MUSIC_PLAYLIST_ORDER'
        )
      }
      next = ids
    }
    if (next.length > MUSIC_QUEUE_LIMIT)
      throw new AppError('Playlist track limit reached.', 'MUSIC_PLAYLIST_LIMIT')
    if (next.length !== previous.length || next.some((id, i) => id !== previous[i])) {
      // Rebuild membership in the same transaction to avoid transient duplicate positions.
      await MusicPlaylistTrack.destroy({ where: { playlistId }, transaction })
      await MusicPlaylistTrack.bulkCreate(
        next.map((trackId, position) => ({ playlistId, trackId, position })),
        { transaction }
      )
    }
    return this.playlistDto(playlist, next)
  }

  async recordPlay(userId: number, trackId: number, transaction: Transaction): Promise<void> {
    const previous = await MusicPlayHistory.findOne({ where: { userId, trackId }, transaction })
    await MusicPlayHistory.upsert(
      { userId, trackId, lastPlayedAt: new Date(), playCount: (previous?.playCount ?? 0) + 1 },
      { transaction }
    )
  }

  async clearHistory(userId: number, guard: OperationGuard): Promise<null> {
    return this.write(guard, async (transaction) => {
      await MusicPlayHistory.destroy({ where: { userId }, transaction })
      return null
    })
  }

  async listHistory(
    userId: number,
    { limit = 100, offset = 0 }: MusicPageInput
  ): Promise<MusicPageDTO<MusicHistoryDTO>> {
    const entries = await MusicPlayHistory.findAll({
      where: { userId },
      include: [{ model: MusicTrack, where: { userId }, required: true }],
      order: [
        ['lastPlayedAt', 'DESC'],
        ['trackId', 'DESC']
      ],
      limit: limit + 1,
      offset
    })
    return pageResult(entries, limit, offset, ({ track, lastPlayedAt, playCount }) => ({
      track: trackDto(track!),
      playCount,
      lastPlayedAt: lastPlayedAt.toISOString()
    }))
  }
}
