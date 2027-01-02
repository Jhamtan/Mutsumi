/**
 * File-level music operations: import, removal, storage migration and Bilibili previews.
 *
 * Files are staged into the managed storage with an exclusive random name, verified, and
 * only then referenced by a database row; SQLite is committed before any source bytes are
 * deleted, so a failed commit never loses the only copy. Mutations are serialized because
 * an import, a preview promotion and a root migration must all see the same root.
 */
import { randomUUID } from 'node:crypto'
import { opendir, unlink } from 'node:fs/promises'
import { basename, join } from 'node:path'
import type { Transaction } from 'sequelize'
import type {
  BilibiliCandidateDTO,
  BilibiliPreviewDTO,
  BilibiliPreviewInput,
  MusicImportResult,
  BilibiliConfirmInput,
  MusicMigrationMode,
  MusicMigrationProgress,
  MusicMigrationResult,
  MusicRemoveResult,
  MusicStorageDTO
} from '../../common/music'
import { normalizeTitlePair } from '../../common/music-normalize'
import { MusicTrack } from '../database/models/music.model'
import { AppError } from '../errors'
import type { OperationGuard } from '../ipc/security'
import logger from '../logger'
import { inspectAudio, MAX_IMPORT_FILES, stageAudioCopy } from './audio'
import type { AudioMetadata } from './audio'
import { BilibiliClient, bilibiliSourceUrl } from './bilibili'
import { MusicLibrary, clearFailedLyricCache, trackDto } from './library'
import { MusicMedia } from './media'
import type { ResolvedAudio } from './media'
import { MusicStorage, verifiedMusicPath, verifyMusicArea } from './storage'
import { musicLstat, sameMusicFileState } from './storage-paths'

export interface MusicContext {
  owner: object
  userId: number
  guard: OperationGuard
}

interface Preview {
  owner: object
  userId: number
  guard: OperationGuard
  filePath: string
  pending?: { root: string; filePath: string }
  sizeBytes: number
  sha256: string
  candidate: BilibiliCandidateDTO
  audio: AudioMetadata
  expiresAt: number
}

const PREVIEW_TTL_MS = 30 * 60_000
const MAX_PREVIEWS = 6
const previewName = /^(?:preview-)?[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}\.m4a$/

export class MusicFiles {
  private mutationTail: Promise<void> = Promise.resolve()
  private readonly previews = new Map<string, Preview>()

  constructor(
    private readonly library: MusicLibrary,
    private readonly storage: MusicStorage,
    private readonly media: MusicMedia,
    private readonly bilibili: BilibiliClient
  ) {}

  private mutate<T>(guard: OperationGuard, operation: () => Promise<T>): Promise<T> {
    // Imports, preview promotion and root migration must see the same storage generation.
    const result = this.mutationTail.then(() => {
      guard()
      return operation()
    })
    this.mutationTail = result.then(
      () => undefined,
      () => undefined
    )
    return result
  }

  async initialize(): Promise<void> {
    try {
      const root = await this.library.initializeRoot(() => this.storage.initialize())
      await this.storage.validateRoot(root)
      // Preview grants are in-memory. After restart no session owns their old cache files.
      const cache = await verifyMusicArea(root, 'cache')
      for await (const entry of await opendir(cache)) {
        if (entry.isFile() && previewName.test(entry.name)) {
          await this.discard(join(cache, entry.name))
        }
      }
    } catch {
      // A disconnected storage disk must not prevent the rest of Mutsumi from starting.
      logger.warn('[Music] Storage unavailable at startup.')
    }
  }

  async getStorage(): Promise<MusicStorageDTO> {
    const root = await this.library.root()
    const { defaultRoot } = this.storage
    const available = await this.storage.validateRoot(root).then(
      () => true,
      () => false
    )
    return { root, defaultRoot, isDefault: root === defaultRoot, available }
  }

  async migrateStorage(
    parent: string | null,
    mode: MusicMigrationMode,
    guard: OperationGuard,
    onProgress: (data: MusicMigrationProgress) => void
  ): Promise<MusicMigrationResult> {
    return this.mutate(guard, async () => {
      const currentRoot = await this.library.root()
      guard()
      const target = await this.storage.prepareTarget(parent, currentRoot)
      const result = await this.storage.migrate(
        currentRoot,
        target,
        mode,
        async (files) => {
          // A live preview can resolve either path while SQLite switches roots and move cleanup runs.
          for (const preview of this.previews.values()) {
            const filePath = files.get(preview.filePath)
            if (filePath) preview.pending = { root: target, filePath }
          }
          await this.library.relocate(currentRoot, target, files, guard)
        },
        { guard, onProgress }
      )
      // If commit was interrupted, use the persisted setting rather than guessing from the result.
      const root = await this.library.root()
      for (const preview of this.previews.values()) {
        if (preview.pending?.root === root) preview.filePath = preview.pending.filePath
        preview.pending = undefined
      }
      logger.info('[Music] Storage migration finished.', {
        phase: result.phase,
        copied: result.copied,
        failed: result.failed
      })
      return { ...result, root }
    })
  }

  async removeTracks(context: MusicContext, trackIds: number[]): Promise<MusicRemoveResult> {
    const { userId, guard } = context
    return this.mutate(guard, async () => {
      const tracks = await this.library.ownedTracks(userId, trackIds)
      if (tracks.length !== trackIds.length)
        throw new AppError('A track was not found.', 'MUSIC_TRACK_NOT_FOUND')
      const root = await this.library.root()
      const available = await this.storage.validateRoot(root).then(
        () => true,
        () => false
      )
      const paths = new Set(tracks.map(({ filePath }) => filePath))
      const originals = new Map<string, Awaited<ReturnType<typeof musicLstat>>>()
      for (const path of paths) {
        guard()
        if (!available) break
        try {
          const managed = await verifiedMusicPath(root, path, 'tracks')
          originals.set(path, await musicLstat(managed))
        } catch (error) {
          if (error instanceof AppError && error.code === 'MUSIC_FILE_MISSING')
            originals.set(path, null)
        }
      }
      // Filesystem cleanup follows SQL commit. A failed or uncertain commit never removes bytes.
      const removed = await this.library.removeTracks(userId, trackIds, guard)
      let filesRetained = 0
      for (const path of paths) {
        try {
          guard()
          if (await MusicTrack.count({ where: { filePath: path } })) continue
          const original = originals.get(path)
          if (original === null) continue
          if (!original) throw new Error('Unverified track path')
          const managed = await verifiedMusicPath(root, path, 'tracks')
          const current = await musicLstat(managed)
          if (!current) continue
          if (!sameMusicFileState(original, current)) throw new Error('Track path changed')
          guard()
          await unlink(managed)
        } catch {
          filesRetained++
        }
      }
      logger.info('[Music] Tracks removed from the library.', { removed, filesRetained })
      return { removed, filesRetained }
    })
  }

  async importLocal(
    context: MusicContext,
    paths: string[],
    truncated: boolean
  ): Promise<MusicImportResult> {
    return this.mutate(context.guard, async () => {
      const root = await this.library.root()
      await this.storage.validateRoot(root)
      const tracks = await verifyMusicArea(root, 'tracks')
      const result: MusicImportResult = {
        imported: [],
        duplicates: [],
        issues: [],
        truncated: truncated || paths.length > MAX_IMPORT_FILES,
        cancelled: false
      }
      for (const source of paths.slice(0, MAX_IMPORT_FILES)) {
        context.guard()
        try {
          const track = await this.importOne(context, source, root, tracks)
          result[track.duplicate ? 'duplicates' : 'imported'].push(trackDto(track.row))
        } catch (error) {
          context.guard()
          const code = error instanceof AppError ? error.code : 'MUSIC_IMPORT_FAILED'
          result.issues.push({ name: basename(source), code })
        }
      }
      logger.info('[Music] Local import finished.', {
        imported: result.imported.length,
        duplicates: result.duplicates.length,
        failed: result.issues.length
      })
      return result
    })
  }

  private async importOne(
    { userId, guard }: MusicContext,
    source: string,
    root: string,
    tracks: string
  ): Promise<{ row: MusicTrack; duplicate: boolean }> {
    const staged = await stageAudioCopy(source, tracks, guard)
    let keep = false
    try {
      const where = { userId, source: 'local' as const, sourceKey: staged.sha256 }
      const existing = await MusicTrack.findOne({ where })
      if (existing && (await this.filePresent(root, existing.filePath))) {
        return { row: existing, duplicate: true }
      }
      const metadata = await inspectAudio(staged.filePath, staged.fallbackTitle)
      guard()
      // Keep verified bytes if the final SQLite COMMIT outcome is uncertain.
      const row = await this.library.write(guard, async (transaction) => {
        const saved = existing
          ? await existing.update({ filePath: staged.filePath }, { transaction })
          : await MusicTrack.create(
              { ...where, ...metadata, filePath: staged.filePath, sizeBytes: staged.sizeBytes },
              { transaction }
            )
        keep = true
        return saved
      })
      return { row, duplicate: !!existing }
    } finally {
      if (!keep) await this.discard(staged.filePath)
    }
  }

  private async filePresent(root: string, path: string): Promise<boolean> {
    try {
      await verifiedMusicPath(root, path, 'tracks')
      return true
    } catch (error) {
      if (error instanceof AppError && error.code === 'MUSIC_FILE_MISSING') return false
      throw error
    }
  }

  async checkTrack(track: MusicTrack, transaction?: Transaction): Promise<ResolvedAudio> {
    const root = await this.library.root(transaction)
    await this.storage.validateRoot(root)
    return {
      filePath: await verifiedMusicPath(root, track.filePath, 'tracks'),
      mimeType: track.mimeType
    }
  }

  async resolveTrack(userId: number, trackId: number): Promise<ResolvedAudio> {
    return this.library.read(async (transaction) => {
      const track = await this.library.requireTrack(userId, trackId, transaction)
      return this.checkTrack(track, transaction)
    })
  }

  async preview(context: MusicContext, input: BilibiliPreviewInput): Promise<BilibiliPreviewDTO> {
    return this.mutate(context.guard, async () => {
      const root = await this.library.root()
      await this.storage.validateRoot(root)
      const cache = await verifyMusicArea(root, 'cache')
      await this.prunePreviews(root)
      if (this.previews.size >= MAX_PREVIEWS) {
        // Evict only a preview owned by this window; do not interrupt another account.
        const oldest = [...this.previews].find(([, record]) => record.owner === context.owner)
        if (!oldest)
          throw new AppError(
            'Too many active previews. Try again after a preview expires.',
            'MUSIC_PREVIEW_LIMIT'
          )
        await this.evictPreview(root, ...oldest)
      }
      const previewId = randomUUID()
      const filePath = join(cache, `preview-${previewId}.m4a`)
      const { candidate, sizeBytes, sha256, bitrate, codec } = await this.bilibili.download(
        input,
        filePath,
        context.guard
      )
      try {
        const safePath = await verifiedMusicPath(root, filePath, 'cache')
        const audio = await inspectAudio(
          safePath,
          candidate.title,
          candidate.durationSeconds ?? undefined
        )
        context.guard()
        audio.codec = codec
        audio.bitrate = bitrate ?? audio.bitrate
        const expiresAt = Date.now() + PREVIEW_TTL_MS
        const preview: Preview = {
          ...context,
          filePath,
          candidate,
          sizeBytes,
          sha256,
          audio,
          expiresAt
        }
        this.previews.set(previewId, preview)
        const media = this.media.issue(
          audio.mimeType,
          () => {
            context.guard()
            if (this.previews.get(previewId) !== preview)
              throw new AppError('The preview expired.', 'MUSIC_PREVIEW_EXPIRED')
          },
          async () => {
            const currentRoot = await this.library.root()
            await this.storage.validateRoot(currentRoot)
            const currentPath =
              preview.pending?.root === currentRoot ? preview.pending.filePath : preview.filePath
            return {
              filePath: await verifiedMusicPath(currentRoot, currentPath, 'cache'),
              mimeType: audio.mimeType
            }
          },
          expiresAt
        )
        logger.info('[Music] Bilibili audio preview cached.')
        return { previewId, candidate, media, expiresAt: new Date(expiresAt).toISOString() }
      } catch (error) {
        this.previews.delete(previewId)
        await this.discard(filePath)
        if (error instanceof AppError && error.code === 'MUSIC_UNSUPPORTED_AUDIO') {
          throw new AppError('Bilibili returned unsupported audio.', 'BILIBILI_INVALID_AUDIO')
        }
        throw error
      }
    })
  }

  async confirm(context: MusicContext, input: BilibiliConfirmInput): Promise<MusicTrack> {
    const { previewId, playlistId, metadata } = input
    return this.mutate(context.guard, async () => {
      const preview = this.previews.get(previewId)
      if (
        !preview ||
        preview.expiresAt <= Date.now() ||
        preview.userId !== context.userId ||
        preview.owner !== context.owner
      ) {
        throw new AppError('Preview not found or expired.', 'MUSIC_PREVIEW_EXPIRED')
      }
      try {
        preview.guard()
      } catch {
        throw new AppError('Preview not found or expired.', 'MUSIC_PREVIEW_EXPIRED')
      }
      const { userId, guard } = context
      // Check ownership before putting a new file in persistent storage.
      await this.library.read((transaction) =>
        this.library.playlistQueue(userId, playlistId, transaction)
      )
      const { candidate, audio } = preview
      const manual = metadata
        ? manualMetadata(metadata, candidate.originalTitle ?? candidate.title)
        : null
      const { bvid, cid, page, artist, album, coverUrl } = candidate
      // Older preview records may predate standardized metadata; derive safe fallbacks.
      const rawTitle = candidate.rawTitle ?? candidate.title
      const originalTitle = candidate.originalTitle ?? candidate.title
      const translatedTitle = candidate.translatedTitle ?? originalTitle
      const metadataSource =
        manual?.metadataSource ??
        candidate.metadataSource ??
        (rawTitle === originalTitle ? 'fallback' : 'auto')
      if (!cid || !page) throw new AppError('Video part not found.', 'BILIBILI_NOT_FOUND')
      const sourceUrl = bilibiliSourceUrl(bvid, page)
      const where = { userId, source: 'bilibili' as const, sourceKey: `${bvid}:${cid}` }
      const existing = await MusicTrack.findOne({ where })
      const root = await this.library.root()
      await this.storage.validateRoot(root)
      const keepExisting = existing && (await this.filePresent(root, existing.filePath))
      const cachePath = preview.pending?.root === root ? preview.pending.filePath : preview.filePath
      const staged = keepExisting
        ? null
        : await stageAudioCopy(
            await verifiedMusicPath(root, cachePath, 'cache'),
            await verifyMusicArea(root, 'tracks'),
            guard,
            true
          )
      let keep = false
      try {
        if (
          staged &&
          (staged.sizeBytes !== preview.sizeBytes || staged.sha256 !== preview.sha256)
        ) {
          throw new AppError('Cached audio changed. Preview it again.', 'MUSIC_FILE_INVALID')
        }
        const row = await this.library.write(guard, async (transaction) => {
          // A part keeps its CID when the uploader moves it to another page.
          // A manual correction is user-owned; only the objective source fields may refresh.
          // A correction supplied while confirming replaces any previous manual value.
          const metadataFields =
            manual ??
            (existing?.metadataSource === 'manual'
              ? {}
              : {
                  title: originalTitle,
                  originalTitle,
                  translatedTitle,
                  artist,
                  metadataSource
                })
          const details = {
            rawTitle,
            ...metadataFields,
            album,
            coverUrl,
            page,
            sourceUrl
          }
          const previousTitles = existing
            ? normalizeTitlePair(
                existing.originalTitle ?? existing.title,
                existing.translatedTitle,
                existing.title
              )
            : null
          const previousArtist = existing?.artist?.trim() || null
          let track: MusicTrack
          if (staged) {
            const values = {
              ...audio,
              ...details,
              filePath: staged.filePath,
              sizeBytes: staged.sizeBytes
            }
            track = existing
              ? await existing.update(values, { transaction })
              : await MusicTrack.create({ ...where, ...values, bvid, cid }, { transaction })
          } else if (existing) {
            track = await existing.update(details, { transaction })
          } else {
            throw new AppError('Cached audio is unavailable.', 'MUSIC_FILE_MISSING')
          }
          if (existing && previousTitles) {
            const nextTitles = normalizeTitlePair(
              track.originalTitle ?? track.title,
              track.translatedTitle,
              track.title
            )
            const nextArtist = track.artist?.trim() || null
            if (
              previousTitles.originalTitle !== nextTitles.originalTitle ||
              previousTitles.translatedTitle !== nextTitles.translatedTitle ||
              previousArtist !== nextArtist
            ) {
              await clearFailedLyricCache(userId, track.id, transaction)
            }
          }
          await this.library.editPlaylist(userId, playlistId, [track.id], 'add', transaction)
          keep = true
          return track
        })
        logger.info('[Music] Bilibili track added to a playlist.')
        return row
      } finally {
        if (staged && !keep) await this.discard(staged.filePath)
      }
    })
  }

  private async prunePreviews(root: string): Promise<void> {
    for (const [id, preview] of this.previews) {
      try {
        preview.guard()
        if (preview.expiresAt > Date.now()) continue
      } catch {
        // A revoked session can no longer use the cached file.
      }
      await this.evictPreview(root, id, preview)
    }
  }

  private async evictPreview(root: string, id: string, preview: Preview): Promise<void> {
    this.previews.delete(id)
    const path = await verifiedMusicPath(root, preview.filePath, 'cache').catch(() => null)
    if (path) await this.discard(path)
  }

  private async discard(path: string): Promise<void> {
    await unlink(path).catch(() => {
      logger.warn('[Music] An unneeded staging file could not be cleaned up.')
    })
  }
}

/** Preserves manual values while filling either missing title side with the other. */
function manualMetadata(
  metadata: BilibiliConfirmInput['metadata'],
  fallbackTitle: string
): {
  title: string
  originalTitle: string
  translatedTitle: string
  artist: string | null
  metadataSource: 'manual'
} | null {
  if (!metadata) return null
  const titles = normalizeTitlePair(metadata.originalTitle, metadata.translatedTitle, fallbackTitle)
  return {
    title: titles.originalTitle,
    ...titles,
    artist: metadata.artist?.trim() || null,
    metadataSource: 'manual'
  }
}
