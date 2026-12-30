/**
 * Sequelize models for the music library: tracks, playlists, playlist membership,
 * play history, per-user playback state and the application-level storage root.
 *
 * All user-owned rows carry `userId` so the services can scope every query to the
 * logged-in account; playback state is one row per user, while the storage setting is
 * one row for the whole isolated database because a folder cannot be per-account.
 */
import { BelongsTo, Column, DataType, ForeignKey, Model, Table } from 'sequelize-typescript'
import type { CreationOptional, InferAttributes, InferCreationAttributes } from 'sequelize'
import type {
  LyricSource,
  LyricStatus,
  MusicMetadataSource,
  PlaybackMode
} from '../../../common/music'
import { User } from './user.model'
import { bilibiliSourceUrl } from '../../music/bilibili-input'

@Table({
  tableName: 'music_tracks',
  underscored: true,
  indexes: [{ unique: true, fields: ['user_id', 'source', 'source_key'] }],
  validate: {
    upstreamIdentity(this: MusicTrack): void {
      if (
        this.source === 'bilibili' &&
        (!this.bvid ||
          !this.cid ||
          !Number.isSafeInteger(this.cid) ||
          this.cid < 1 ||
          !this.page ||
          this.sourceUrl !== bilibiliSourceUrl(this.bvid, this.page))
      ) {
        throw new Error('Bilibili tracks require a canonical source URL and part identity.')
      }
    }
  }
})
export class MusicTrack extends Model<
  InferAttributes<MusicTrack>,
  InferCreationAttributes<MusicTrack>
> {
  @Column({ type: DataType.INTEGER, primaryKey: true, autoIncrement: true })
  declare id: CreationOptional<number>

  @ForeignKey(() => User)
  @Column({ type: DataType.INTEGER, allowNull: false })
  declare userId: number

  @BelongsTo(() => User, { onDelete: 'CASCADE' })
  declare user?: User

  @Column({ type: DataType.STRING, allowNull: false })
  declare title: string

  @Column(DataType.TEXT)
  declare rawTitle: string | null

  @Column(DataType.TEXT)
  declare originalTitle: string | null

  @Column(DataType.TEXT)
  declare translatedTitle: string | null

  @Column(DataType.STRING)
  declare artist: string | null

  @Column({ type: DataType.ENUM('auto', 'manual', 'fallback') })
  declare metadataSource: MusicMetadataSource | null

  @Column(DataType.STRING)
  declare album: string | null

  @Column({ type: DataType.DOUBLE, allowNull: false })
  declare durationSeconds: number

  @Column({ type: DataType.ENUM('local', 'bilibili'), allowNull: false })
  declare source: 'local' | 'bilibili'

  // Local tracks use a content hash; Bilibili tracks use BV:CID. Neither depends on a file path.
  @Column({ type: DataType.STRING, allowNull: false })
  declare sourceKey: string

  @Column(DataType.TEXT)
  declare sourceUrl: string | null

  @Column(DataType.STRING)
  declare bvid: string | null

  @Column(DataType.BIGINT)
  declare cid: number | null

  @Column(DataType.INTEGER)
  declare page: number | null

  @Column({ type: DataType.TEXT, allowNull: false })
  declare filePath: string

  @Column({ type: DataType.STRING, allowNull: false })
  declare mimeType: string

  @Column(DataType.TEXT)
  declare coverUrl: string | null

  @Column({ type: DataType.BIGINT, allowNull: false })
  declare sizeBytes: number

  @Column(DataType.STRING)
  declare codec: string | null

  @Column(DataType.INTEGER)
  declare bitrate: number | null

  @Column(DataType.INTEGER)
  declare sampleRate: number | null

  @Column(DataType.INTEGER)
  declare channels: number | null

  declare createdAt: CreationOptional<Date>
  declare updatedAt: CreationOptional<Date>
}

@Table({
  tableName: 'music_playlists',
  underscored: true,
  indexes: [
    { fields: ['user_id'] },
    // Only the built-in favorites list is a singleton; the other lists are independent.
    {
      name: 'music_user_favorites',
      fields: ['user_id'],
      unique: true,
      where: { kind: 'favorites' }
    }
  ]
})
export class MusicPlaylist extends Model<
  InferAttributes<MusicPlaylist>,
  InferCreationAttributes<MusicPlaylist>
> {
  @Column({ type: DataType.INTEGER, primaryKey: true, autoIncrement: true })
  declare id: CreationOptional<number>

  @ForeignKey(() => User)
  @Column({ type: DataType.INTEGER, allowNull: false })
  declare userId: number

  @BelongsTo(() => User, { onDelete: 'CASCADE' })
  declare user?: User

  @Column({ type: DataType.STRING(120), allowNull: false })
  declare name: string

  @Column({ type: DataType.ENUM('favorites', 'custom'), allowNull: false })
  declare kind: 'favorites' | 'custom'
}

@Table({
  tableName: 'music_playlist_tracks',
  underscored: true,
  timestamps: false,
  indexes: [{ fields: ['playlist_id', 'position'], unique: true }, { fields: ['track_id'] }]
})
export class MusicPlaylistTrack extends Model<
  InferAttributes<MusicPlaylistTrack>,
  InferCreationAttributes<MusicPlaylistTrack>
> {
  @ForeignKey(() => MusicPlaylist)
  @Column({ type: DataType.INTEGER, primaryKey: true })
  declare playlistId: number

  @ForeignKey(() => MusicTrack)
  @Column({ type: DataType.INTEGER, primaryKey: true })
  declare trackId: number

  @Column({ type: DataType.INTEGER, allowNull: false })
  declare position: number

  @BelongsTo(() => MusicPlaylist, { onDelete: 'CASCADE' })
  declare playlist?: MusicPlaylist

  @BelongsTo(() => MusicTrack, { onDelete: 'CASCADE' })
  declare track?: MusicTrack
}

@Table({
  tableName: 'music_play_history',
  underscored: true,
  timestamps: false,
  indexes: [{ fields: ['user_id', 'last_played_at'] }, { fields: ['track_id'] }]
})
export class MusicPlayHistory extends Model<
  InferAttributes<MusicPlayHistory>,
  InferCreationAttributes<MusicPlayHistory>
> {
  @ForeignKey(() => User)
  @Column({ type: DataType.INTEGER, primaryKey: true })
  declare userId: number

  @ForeignKey(() => MusicTrack)
  @Column({ type: DataType.INTEGER, primaryKey: true })
  declare trackId: number

  @Column({ type: DataType.INTEGER, allowNull: false })
  declare playCount: number

  @Column({ type: DataType.DATE, allowNull: false })
  declare lastPlayedAt: Date

  @BelongsTo(() => User, { onDelete: 'CASCADE' })
  declare user?: User

  @BelongsTo(() => MusicTrack, { onDelete: 'CASCADE' })
  declare track?: MusicTrack
}

@Table({ tableName: 'music_playback_states', underscored: true, timestamps: false })
export class MusicPlaybackState extends Model<
  InferAttributes<MusicPlaybackState>,
  InferCreationAttributes<MusicPlaybackState>
> {
  @ForeignKey(() => User)
  @Column({ type: DataType.INTEGER, primaryKey: true })
  declare userId: number

  @ForeignKey(() => MusicPlaylist)
  @Column(DataType.INTEGER)
  declare playlistId: number | null

  @ForeignKey(() => MusicTrack)
  @Column(DataType.INTEGER)
  declare trackId: number | null

  // Snapshot the order so later playlist edits do not reorder an active queue.
  @Column({ type: DataType.JSON, allowNull: false })
  declare queueTrackIds: number[]

  @Column({ type: DataType.DOUBLE, allowNull: false })
  declare positionSeconds: number

  @Column({ type: DataType.DOUBLE, allowNull: false })
  declare volume: number

  @Column({ type: DataType.STRING, allowNull: false })
  declare mode: PlaybackMode

  @Column({ type: DataType.INTEGER, allowNull: false })
  declare revision: number

  @BelongsTo(() => User, { onDelete: 'CASCADE' })
  declare user?: User

  @BelongsTo(() => MusicPlaylist, { onDelete: 'SET NULL' })
  declare playlist?: MusicPlaylist

  @BelongsTo(() => MusicTrack, { onDelete: 'SET NULL' })
  declare track?: MusicTrack
}

/** One application-level setting per isolated database, not per account. */
@Table({ tableName: 'music_storage_settings', underscored: true })
export class MusicStorageSetting extends Model<
  InferAttributes<MusicStorageSetting>,
  InferCreationAttributes<MusicStorageSetting>
> {
  @Column({ type: DataType.INTEGER, primaryKey: true })
  declare id: number

  @Column({ type: DataType.TEXT, allowNull: false })
  declare root: string
}

/**
 * One cached lyric row per user and track.
 *
 * Failed lookups are persisted with `retryAfter` so repeated playback does not hammer
 * upstream providers, and a manual row is the user's override: automatic lookups must
 * never replace it. The unique key doubles as the cache lookup index.
 */
@Table({
  tableName: 'music_lyrics',
  underscored: true,
  indexes: [{ unique: true, fields: ['user_id', 'track_id'] }, { fields: ['track_id'] }]
})
export class MusicTrackLyric extends Model<
  InferAttributes<MusicTrackLyric>,
  InferCreationAttributes<MusicTrackLyric>
> {
  @Column({ type: DataType.INTEGER, primaryKey: true, autoIncrement: true })
  declare id: CreationOptional<number>

  @ForeignKey(() => User)
  @Column({ type: DataType.INTEGER, allowNull: false })
  declare userId: number

  @ForeignKey(() => MusicTrack)
  @Column({ type: DataType.INTEGER, allowNull: false })
  declare trackId: number

  @Column({ type: DataType.ENUM('lrclib', 'netease', 'qqmusic', 'manual') })
  declare source: LyricSource | null

  @Column(DataType.STRING)
  declare providerTrackId: string | null

  @Column(DataType.TEXT)
  declare lrcText: string | null

  @Column(DataType.TEXT)
  declare translatedLrcText: string | null

  @Column({
    type: DataType.ENUM('matched', 'instrumental', 'not_found', 'error'),
    allowNull: false
  })
  declare status: LyricStatus

  @Column(DataType.STRING)
  declare errorCode: string | null

  @Column(DataType.DATE)
  declare matchedAt: Date | null

  @Column(DataType.DATE)
  declare retryAfter: Date | null

  @BelongsTo(() => User, { onDelete: 'CASCADE' })
  declare user?: User

  @BelongsTo(() => MusicTrack, { onDelete: 'CASCADE' })
  declare track?: MusicTrack

  declare createdAt: CreationOptional<Date>
  declare updatedAt: CreationOptional<Date>
}

export const musicModels = [
  MusicTrack,
  MusicPlaylist,
  MusicPlaylistTrack,
  MusicPlayHistory,
  MusicPlaybackState,
  MusicStorageSetting,
  MusicTrackLyric
]
