/**
 * IPC registration for the music workspace.
 *
 * Each channel validates its payload, captures the caller's session and passes only a
 * `MusicContext` (user, operation guard and owning window) into the services; the renderer
 * can never choose an identity, a filesystem path or a media URL. Native folder selections
 * are remembered per window so a migration can only target a directory the same session
 * actually picked.
 */
import { BrowserWindow, dialog, ipcMain, shell } from 'electron'
import type { IpcMainInvokeEvent, OpenDialogOptions, WebContents } from 'electron'
import { z } from 'zod'
import type { TrackLyricDTO } from '../../../common/music'
import { AppError } from '../../errors'
import logger from '../../logger'
import type { MusicModule } from '../../music'
import { audioExtensions, scanAudioFolder } from '../../music/audio'
import { bilibiliSourceUrl } from '../../music/bilibili'
import type { MusicContext } from '../../music/files'
import { trackDto } from '../../music/library'
import {
  BilibiliConfirmSchema,
  BilibiliPreviewSchema,
  BilibiliResolveSchema,
  BilibiliSearchSchema,
  LyricSaveSchema,
  LyricSearchSchema,
  LyricTrackSchema,
  MusicImportSchema,
  MusicMetadataUpdateSchema,
  MusicPageSchema,
  MusicStorageSchema,
  MusicTrackIdsSchema,
  MusicTrackPageSchema,
  PlaybackControlSchema,
  PlaylistCreateSchema,
  PlaylistIdSchema,
  PlaylistRenameSchema,
  PlaylistTracksSchema,
  TrackIdSchema
} from '../music-schemas'
import { captureSession } from '../security'
import type { OperationGuard } from '../security'
import { handleWithValidation } from '../validator'
import type { HandlerOptions } from '../validator'

async function choose(event: IpcMainInvokeEvent, options: OpenDialogOptions): Promise<string[]> {
  const window = BrowserWindow.fromWebContents(event.sender)
  const result = window
    ? await dialog.showOpenDialog(window, options)
    : await dialog.showOpenDialog(options)
  return result.canceled ? [] : result.filePaths
}

/** Only strict, authenticated payloads enter the music service; no caller-selected identity or media path. */
export function registerMusicHandlers({
  library,
  files,
  playback,
  bilibili,
  lyrics
}: MusicModule): void {
  // Bind the native directory selection to this window and session; a later login cannot reuse it.
  const selections = new WeakMap<WebContents, { parent: string; guard: OperationGuard }>()
  const noArgs = z.undefined()
  function handle<S extends z.ZodType, R>(
    channel: string,
    schema: S,
    run: (value: z.output<S>, context: MusicContext, event: IpcMainInvokeEvent) => Promise<R>,
    options?: Omit<HandlerOptions, 'requireAuth'>
  ): void {
    ipcMain.handle(
      channel,
      handleWithValidation(
        schema,
        async (value, event) => {
          const { userId, assertActive } = captureSession(event)
          try {
            return await run(value, { userId, guard: assertActive, owner: event.sender }, event)
          } catch (error) {
            if (
              error instanceof AppError &&
              (error.code.startsWith('MUSIC_') ||
                error.code.startsWith('BILIBILI_') ||
                error.code.startsWith('LYRIC_'))
            ) {
              logger.warn('[Music] Request failed.', { channel, code: error.code })
            }
            throw error
          }
        },
        { ...options, requireAuth: true }
      )
    )
  }

  // Change events are advisory: the committed row is already cached for the next read.
  function publishLyric(
    event: IpcMainInvokeEvent,
    guard: OperationGuard,
    lyric: TrackLyricDTO
  ): void {
    try {
      guard()
      event.sender.send('music:lyrics:changed', lyric)
    } catch {
      // A closed or logged-out window simply misses the notification.
    }
  }

  handle('music:storage:get', noArgs, () => files.getStorage())
  handle('music:storage:choose', noArgs, async (_value, { guard }, event) => {
    const [parent] = await choose(event, { properties: ['openDirectory', 'createDirectory'] })
    guard()
    if (parent) selections.set(event.sender, { parent, guard })
    else selections.delete(event.sender)
    return parent ?? null
  })
  handle('music:storage:migrate', MusicStorageSchema, ({ parent, mode }, { guard }, event) => {
    if (parent !== null) {
      const choice = selections.get(event.sender)
      if (!choice || choice.parent !== parent)
        throw new AppError('Choose the storage folder first.', 'MUSIC_STORAGE_SELECTION_REQUIRED')
      choice.guard()
    }
    return files.migrateStorage(parent, mode, guard, (progress) => {
      try {
        guard()
        event.sender.send('music:storage:progress', progress)
      } catch {
        // Progress is advisory. The operation guard governs the actual commit.
      }
    })
  })

  handle('music:tracks:list', MusicTrackPageSchema, (page, { userId }) =>
    library.listTracks(userId, page)
  )
  handle('music:tracks:get', MusicTrackIdsSchema, ({ trackIds }, { userId }) =>
    library.getTracks(userId, trackIds)
  )
  handle('music:update-metadata', MusicMetadataUpdateSchema, (input, { userId, guard }) =>
    library.updateTrackMetadata(userId, input, guard)
  )
  handle('music:tracks:remove', MusicTrackIdsSchema, async ({ trackIds }, context, event) => {
    const removed = await files.removeTracks(context, trackIds)
    try {
      const status = await playback.get(context)
      context.guard()
      event.sender.send('music:playback:changed', status)
    } catch {
      // A failed refresh cannot undo the already committed removal.
    }
    return removed
  })
  handle('music:tracks:import', MusicImportSchema, async ({ kind }, context, event) => {
    const selected = await choose(
      event,
      kind === 'files'
        ? {
            properties: ['openFile', 'multiSelections'],
            filters: [{ name: 'Audio', extensions: audioExtensions }]
          }
        : { properties: ['openDirectory'] }
    )
    context.guard()
    if (!selected.length)
      return { imported: [], duplicates: [], issues: [], truncated: false, cancelled: true }
    if (kind === 'files') return files.importLocal(context, selected, false)
    const scan = await scanAudioFolder(selected[0], context.guard)
    const result = await files.importLocal(context, scan.paths, scan.truncated)
    result.issues.unshift(...scan.issues)
    return result
  })

  handle('music:playlist:list', noArgs, (_value, { userId, guard }) =>
    library.listPlaylists(userId, guard)
  )
  handle('music:playlist:create', PlaylistCreateSchema, ({ name }, { userId, guard }) =>
    library.createPlaylist(userId, name, guard)
  )
  handle('music:playlist:rename', PlaylistRenameSchema, ({ playlistId, name }, { userId, guard }) =>
    library.renamePlaylist(userId, playlistId, name, guard)
  )
  handle('music:playlist:delete', PlaylistIdSchema, ({ playlistId }, { userId, guard }) =>
    library.deletePlaylist(userId, playlistId, guard)
  )
  for (const action of ['add', 'remove', 'reorder'] as const) {
    handle(
      `music:playlist:${action}`,
      PlaylistTracksSchema,
      ({ playlistId, trackIds }, { userId, guard }) =>
        library.write(guard, (transaction) =>
          library.editPlaylist(userId, playlistId, trackIds, action, transaction)
        )
    )
  }

  handle('music:playback:get', noArgs, (_value, context) => playback.get(context))
  handle('music:playback:control', PlaybackControlSchema, async (command, context, event) => {
    const status = await playback.control(context, command)
    context.guard()
    event.sender.send('music:playback:changed', status)
    return status
  })
  handle('music:history:list', MusicPageSchema, (page, { userId }) =>
    library.listHistory(userId, page)
  )

  handle('music:history:clear', noArgs, (_value, { userId, guard }) =>
    library.clearHistory(userId, guard)
  )

  handle('music:lyrics:get', LyricTrackSchema, ({ trackId }, { userId }) =>
    lyrics.read(userId, trackId)
  )
  handle('music:lyrics:request', LyricTrackSchema, ({ trackId }, { userId, guard }, event) =>
    lyrics.request(userId, trackId, guard, (lyric) => {
      try {
        guard()
        event.sender.send('music:lyrics:changed', lyric)
      } catch {
        // The background result stays cached even when its requesting window is gone.
      }
    })
  )
  handle(
    'music:lyrics:search',
    LyricSearchSchema,
    async (input, { userId, guard }, event) => {
      const result = await lyrics.search(userId, input, guard)
      if (result.lyric && !result.preserved) publishLyric(event, guard, result.lyric)
      return result
    },
    { rateLimit: { bucket: 'music:lyrics:search', maxRequests: 10, windowMs: 60_000 } }
  )
  handle(
    'music:lyrics:instrumental',
    LyricTrackSchema,
    async ({ trackId }, { userId, guard }, event) => {
      const lyric = await lyrics.markInstrumental(userId, trackId, guard)
      publishLyric(event, guard, lyric)
      return lyric
    }
  )
  handle(
    'music:lyrics:save',
    LyricSaveSchema,
    async (input, { userId, guard }, event) => {
      const lyric = await lyrics.save(userId, input, guard)
      publishLyric(event, guard, lyric)
      return lyric
    },
    // Two 100k-character fields may take up to four UTF-8 bytes per code point.
    { maxPayloadBytes: 1024 * 1024 }
  )

  const remoteLookup = { bucket: 'music:bilibili:lookup', maxRequests: 30, windowMs: 60_000 }
  handle(
    'music:bilibili:resolve',
    BilibiliResolveSchema,
    (value, { guard }) => bilibili.resolve(value, guard),
    { rateLimit: remoteLookup }
  )
  handle(
    'music:bilibili:search',
    BilibiliSearchSchema,
    (value, { guard }) => bilibili.search(value, guard),
    { rateLimit: remoteLookup }
  )
  handle(
    'music:bilibili:preview',
    BilibiliPreviewSchema,
    (value, context) => files.preview(context, value),
    { rateLimit: { bucket: 'music:bilibili:download', maxRequests: 6, windowMs: 60_000 } }
  )
  handle('music:bilibili:confirm', BilibiliConfirmSchema, async (input, context) =>
    trackDto(await files.confirm(context, input))
  )
  handle(
    'music:bilibili:open-source',
    z.union([TrackIdSchema, BilibiliPreviewSchema]),
    async (source, { userId, guard }) => {
      let url: string
      if ('trackId' in source) {
        const track = await library.requireTrack(userId, source.trackId)
        if (
          track.source !== 'bilibili' ||
          !track.bvid ||
          !track.page ||
          track.sourceUrl !== bilibiliSourceUrl(track.bvid, track.page)
        ) {
          throw new AppError('This track has no Bilibili source page.', 'MUSIC_NO_SOURCE')
        }
        url = track.sourceUrl
      } else {
        // Discovery rows need not be in the library, but never supply a browser URL themselves.
        url = bilibiliSourceUrl(source.bvid, source.page)
      }
      guard()
      await shell.openExternal(url).catch(() => {
        throw new AppError('Unable to open the source page.', 'MUSIC_OPEN_SOURCE_FAILED')
      })
      return null
    }
  )
}
