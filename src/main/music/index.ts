/**
 * Music module composition root.
 *
 * Wires the storage, library, media, Bilibili and playback services together, registers
 * the privileged audio scheme before `app.ready`, and exposes the services that the IPC
 * layer shares. The wiring order matters: the media protocol handler can only resolve a
 * root after the storage settings have been read.
 */
import { app, protocol } from 'electron'
import { dirname } from 'node:path'
import type { Sequelize } from 'sequelize-typescript'
import { getUserSessionSenders } from '../ipc/security'
import { BilibiliClient } from './bilibili'
import { MusicFiles } from './files'
import { MusicLibrary } from './library'
import { createLyricEngine } from './lyrics/engine'
import { LyricService } from './lyrics/service'
import { MUSIC_MEDIA_SCHEME, MusicMedia } from './media'
import { MusicPlayback } from './playback'
import { MusicStorage } from './storage'

export interface MusicModule {
  files: MusicFiles
  library: MusicLibrary
  playback: MusicPlayback
  bilibili: BilibiliClient
  lyrics: LyricService
}

/** Streaming privileges are registered before app.ready; no CSP bypass or general fetch access. */
export function registerMusicScheme(): void {
  protocol.registerSchemesAsPrivileged([
    { scheme: MUSIC_MEDIA_SCHEME, privileges: { standard: true, secure: true, stream: true } }
  ])
}

/** Resolve the effective profile and read its saved storage root only after startup sync. */
export async function initializeMusic(database: Sequelize): Promise<MusicModule> {
  const storage = new MusicStorage({
    isPackaged: app.isPackaged,
    userData: app.getPath('userData'),
    appPath: app.getAppPath(),
    installPath: dirname(app.getPath('exe')),
    appData: app.getPath('appData')
  })
  const library = new MusicLibrary(database, storage.defaultRoot)
  const lyrics = new LyricService(database, library, createLyricEngine(), {
    onChange: (userId, lyric) => {
      for (const sender of getUserSessionSenders(userId)) {
        try {
          sender.send('music:lyrics:changed', lyric)
        } catch {
          // Ignore senders destroyed between enumeration and send.
        }
      }
    }
  })
  const media = new MusicMedia()
  const bilibili = new BilibiliClient()
  const files = new MusicFiles(library, storage, media, bilibili)
  const playback = new MusicPlayback(library, files, media)
  await files.initialize()
  protocol.handle(MUSIC_MEDIA_SCHEME, (request) => media.serve(request))
  return { files, library, playback, bilibili, lyrics }
}
