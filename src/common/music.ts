/**
 * Shared music contract between the main process, the preload bridge and the renderer.
 *
 * Everything here is plain data that survives structured cloning: the renderer never
 * receives a filesystem path, and playback uses short-lived media URLs instead. Error
 * codes are stable identifiers so the UI can localize them without reading backend copy.
 */
import type { IpcResponse } from './types'

export const PLAYBACK_MODES = ['sequential', 'repeat-all', 'repeat-one', 'shuffle'] as const
export type PlaybackMode = (typeof PLAYBACK_MODES)[number]

// Track metadata crosses IPC without a filesystem path; playback uses a separate media lease.
export interface MusicTrackDTO {
  id: number
  title: string
  artist: string | null
  album: string | null
  durationSeconds: number
  source: 'local' | 'bilibili'
  sourceUrl: string | null
  bvid: string | null
  cid: number | null
  page: number | null
  coverUrl: string | null
  sizeBytes: number
  codec: string | null
  bitrate: number | null
  sampleRate: number | null
  channels: number | null
  createdAt: string
  updatedAt: string
}

export interface MusicPageInput {
  limit?: number
  offset?: number
}

export interface MusicTrackPageInput extends MusicPageInput {
  query?: string
}

export interface MusicRemoveResult {
  removed: number
  filesRetained: number
}

export interface MusicPageDTO<T> {
  items: T[]
  nextOffset: number | null
}

export interface MusicImportResult {
  imported: MusicTrackDTO[]
  duplicates: MusicTrackDTO[]
  issues: Array<{ name: string; code: string }>
  truncated: boolean
  cancelled: boolean
}

export interface MusicPlaylistDTO {
  id: number
  name: string
  kind: 'favorites' | 'custom'
  trackIds: number[]
}

export type MusicMigrationMode = 'move' | 'copy'
export interface MusicStorageDTO {
  root: string
  defaultRoot: string
  isDefault: boolean
  available: boolean
}

export interface MusicMigrationProgress {
  phase: 'copying' | 'committing' | 'cleaning' | 'done' | 'failed'
  total: number
  copied: number
  skipped: number
  removed: number
  failed: number
}

/** Use `root` as the active path even on failure; issues omit filenames across accounts. */
export interface MusicMigrationResult extends MusicMigrationProgress {
  root: string
  issues: Array<{ stage: 'copy' | 'commit' | 'rollback' | 'cleanup'; code: string; count: number }>
}

/** A session-bound URL for the media element, not a persistent file location. */
export interface MusicMediaDTO {
  url: string
  mimeType: string
}

export interface PlaybackStateDTO {
  playlistId: number | null
  queueTrackIds: number[]
  trackId: number | null
  positionSeconds: number
  volume: number
  mode: PlaybackMode
  revision: number
}

export interface PlaybackSnapshotDTO {
  state: PlaybackStateDTO
  isPlaying: boolean
  media: MusicMediaDTO | null
  mediaError: string | null
}

/** Renderer reports carry a revision so stale events cannot overwrite a newer track or seek. */
export type PlaybackControlInput =
  | { action: 'play'; trackId?: number; playlistId?: number }
  | { action: 'pause' | 'next' | 'previous' }
  | { action: 'seek'; positionSeconds: number }
  | { action: 'progress'; positionSeconds: number; revision: number }
  | { action: 'started' | 'ended'; revision: number }
  | { action: 'volume'; volume: number }
  | { action: 'mode'; mode: PlaybackMode }
  | { action: 'queue'; trackIds: number[]; startTrackId?: number }

export interface MusicHistoryDTO {
  track: MusicTrackDTO
  playCount: number
  lastPlayedAt: string
}

export type BilibiliResolveInput =
  | { kind: 'video'; input: string }
  | { kind: 'collection' | 'favorite'; input: string; ownerId?: number; page?: number }

export interface BilibiliSearchInput {
  keyword: string
  minSeconds?: number
  maxSeconds?: number
  page?: number
}

export interface BilibiliCandidateDTO {
  bvid: string
  cid: number | null
  page: number | null
  title: string
  artist: string | null
  album: string | null
  durationSeconds: number | null
  coverUrl: string | null
  sourceUrl: string
}

export interface BilibiliPageDTO {
  items: BilibiliCandidateDTO[]
  page: number
  hasMore: boolean
}

export interface BilibiliPreviewInput {
  bvid: string
  page?: number
}

export interface BilibiliPreviewDTO {
  previewId: string
  candidate: BilibiliCandidateDTO
  media: MusicMediaDTO
  expiresAt: string
}

type Reply<T> = Promise<IpcResponse<T>>
type Subscription<T> = (listener: (data: T) => void) => () => void

export interface MusicApi {
  getStorage: () => Reply<MusicStorageDTO>
  chooseStorage: () => Reply<string | null>
  migrateStorage: (input: {
    parent: string | null
    mode: MusicMigrationMode
  }) => Reply<MusicMigrationResult>
  onStorageProgress: Subscription<MusicMigrationProgress>
  listTracks: (input?: MusicTrackPageInput) => Reply<MusicPageDTO<MusicTrackDTO>>
  getTracks: (input: { trackIds: number[] }) => Reply<MusicTrackDTO[]>
  removeTracks: (input: { trackIds: number[] }) => Reply<MusicRemoveResult>
  importTracks: (input: { kind: 'files' | 'folder' }) => Reply<MusicImportResult>
  listPlaylists: () => Reply<MusicPlaylistDTO[]>
  createPlaylist: (input: { name: string }) => Reply<MusicPlaylistDTO>
  renamePlaylist: (input: { playlistId: number; name: string }) => Reply<MusicPlaylistDTO>
  deletePlaylist: (input: { playlistId: number }) => Reply<null>
  addToPlaylist: (input: { playlistId: number; trackIds: number[] }) => Reply<MusicPlaylistDTO>
  removeFromPlaylist: (input: { playlistId: number; trackIds: number[] }) => Reply<MusicPlaylistDTO>
  reorderPlaylist: (input: { playlistId: number; trackIds: number[] }) => Reply<MusicPlaylistDTO>
  getPlayback: () => Reply<PlaybackSnapshotDTO>
  controlPlayback: (input: PlaybackControlInput) => Reply<PlaybackSnapshotDTO>
  onPlaybackChanged: Subscription<PlaybackSnapshotDTO>
  listHistory: (input?: MusicPageInput) => Reply<MusicPageDTO<MusicHistoryDTO>>
  clearHistory: () => Reply<null>
  resolveBilibili: (input: BilibiliResolveInput) => Reply<BilibiliPageDTO>
  searchBilibili: (input: BilibiliSearchInput) => Reply<BilibiliPageDTO>
  previewBilibili: (input: BilibiliPreviewInput) => Reply<BilibiliPreviewDTO>
  confirmBilibili: (input: { previewId: string; playlistId: number }) => Reply<MusicTrackDTO>
  openBilibiliSource: (input: { trackId: number } | BilibiliPreviewInput) => Reply<null>
}
