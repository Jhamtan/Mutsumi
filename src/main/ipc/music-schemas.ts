/**
 * Zod schemas for every music IPC channel.
 *
 * These bound the shape and size of renderer input only; handlers and services still
 * enforce the session and resource ownership. Strict objects reject unknown keys so a
 * future field cannot be smuggled in by an older renderer build.
 */
import { z } from 'zod'
import { LYRIC_SEARCH_SOURCES, PLAYBACK_MODES } from '../../common/music'
import { MUSIC_QUEUE_LIMIT } from '../music/library'

const id = z.int().positive()
const revision = z.int().nonnegative()
const positionSeconds = z.number().min(0).max(31_536_000)
const trackIds = z.array(id).max(MUSIC_QUEUE_LIMIT)
const name = z.string().trim().min(1).max(120)
const bvid = z.string().regex(/^BV[0-9A-Za-z]{10}$/i)
const page = z.int().positive().max(1_000)
const duration = z.int().min(0).max(31_536_000)

const pagination = z.strictObject({
  limit: z.int().min(1).max(200).optional(),
  offset: z.int().nonnegative().optional()
})
export const MusicPageSchema = pagination.default({})
export const MusicTrackPageSchema = pagination
  .extend({ query: z.string().trim().max(120).optional() })
  .default({})
export const MusicTrackIdsSchema = z.strictObject({
  trackIds: trackIds.min(1).refine((ids) => new Set(ids).size === ids.length)
})
const metadataTitle = z.string().trim().max(500)
const metadataFields = {
  originalTitle: metadataTitle,
  translatedTitle: metadataTitle,
  artist: z.string().trim().max(200).nullable()
}
const metadataDraft = z
  .strictObject(metadataFields)
  .refine(({ originalTitle, translatedTitle }) => originalTitle.length + translatedTitle.length > 0)
export const MusicMetadataUpdateSchema = z
  .strictObject({ trackId: id, ...metadataFields })
  .refine(({ originalTitle, translatedTitle }) => originalTitle.length + translatedTitle.length > 0)
export const MusicImportSchema = z.strictObject({ kind: z.enum(['files', 'folder']) })
export const MusicStorageSchema = z.strictObject({
  parent: z.string().min(1).max(2_048).nullable(),
  mode: z.enum(['move', 'copy'])
})
export const PlaylistCreateSchema = z.strictObject({ name })
export const PlaylistRenameSchema = z.strictObject({ playlistId: id, name })
export const PlaylistIdSchema = z.strictObject({ playlistId: id })
export const PlaylistTracksSchema = z.strictObject({ playlistId: id, trackIds })
export const TrackIdSchema = z.strictObject({ trackId: id })

export const LyricTrackSchema = z.strictObject({ trackId: id })
export const LyricSearchSchema = z.strictObject({
  trackId: id,
  source: z.enum(LYRIC_SEARCH_SOURCES).optional(),
  title: z.string().trim().min(1).max(200).optional(),
  artist: z.string().trim().min(1).max(200).optional()
})
export const LyricSaveSchema = z.strictObject({
  trackId: id,
  lrcText: z.string().min(1).max(100_000),
  translatedLrcText: z.string().max(100_000).nullable().optional()
})

export const PlaybackControlSchema = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('play'), trackId: id.optional(), playlistId: id.optional() }),
  z.strictObject({ action: z.enum(['pause', 'next', 'previous']) }),
  z.strictObject({ action: z.literal('seek'), positionSeconds }),
  z.strictObject({ action: z.literal('progress'), positionSeconds, revision }),
  z.strictObject({ action: z.enum(['started', 'ended']), revision }),
  z.strictObject({ action: z.literal('volume'), volume: z.number().min(0).max(1) }),
  z.strictObject({ action: z.literal('mode'), mode: z.enum(PLAYBACK_MODES) }),
  z.strictObject({
    action: z.literal('queue'),
    trackIds: trackIds.refine((ids) => new Set(ids).size === ids.length),
    startTrackId: id.optional()
  })
])

export const BilibiliResolveSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('video'), input: z.string().trim().min(1).max(1_024) }),
  z.strictObject({
    kind: z.enum(['collection', 'favorite']),
    input: z.string().trim().min(1).max(1_024),
    ownerId: id.optional(),
    page: page.optional()
  })
])
export const BilibiliSearchSchema = z
  .strictObject({
    keyword: z.string().trim().min(1).max(100),
    minSeconds: duration.optional(),
    maxSeconds: duration.optional(),
    page: page.optional()
  })
  .refine(
    ({ minSeconds, maxSeconds }) =>
      minSeconds === undefined || maxSeconds === undefined || minSeconds <= maxSeconds
  )
export const BilibiliPreviewSchema = z.strictObject({ bvid, page: page.optional() })
export const BilibiliConfirmSchema = z.strictObject({
  previewId: z.uuid(),
  playlistId: id,
  metadata: metadataDraft.optional()
})
