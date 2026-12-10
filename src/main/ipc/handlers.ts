/**
 * IPC handler orchestrator: registers every handler module on the Electron main
 * process. Each domain (auth, notebook, diary, backup, window control) lives in
 * its own module under ./handlers.
 */
import { registerAuthHandlers } from './handlers/auth-handlers'
import { registerNotebookHandlers } from './handlers/notebook-handlers'
import { registerDiaryHandlers } from './handlers/diary-handlers'
import { registerBackupHandlers } from './handlers/backup-handlers'
import { registerWindowHandlers } from './handlers/window-handlers'
import { registerItineraryHandlers } from './handlers/itinerary-handlers'
import { registerPhotoWallHandlers } from './handlers/photowall-handlers'
import { registerUpdateHandlers } from './handlers/update-handlers'
import { registerMusicHandlers } from './handlers/music-handlers'
import type { MusicModule } from '../music'

/**
 * Registers every IPC handler on the Electron main process.
 * Call once with the initialized music services so handlers share the active storage and leases.
 */
export function registerIpcHandlers(music: MusicModule): void {
  registerAuthHandlers()
  registerNotebookHandlers()
  registerDiaryHandlers()
  registerBackupHandlers()
  registerWindowHandlers()
  registerItineraryHandlers()
  registerPhotoWallHandlers()
  registerUpdateHandlers()
  registerMusicHandlers(music)
}
