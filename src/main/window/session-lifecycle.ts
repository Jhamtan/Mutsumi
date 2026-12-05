import { BrowserWindow, powerMonitor } from 'electron'
import { revokeAllSessions } from '../ipc/security'
import { startLinuxSessionLockMonitor } from './linux-session-lock'

function revokeSystemSessions(): void {
  revokeAllSessions()
  for (const window of BrowserWindow.getAllWindows()) {
    if (!window.isDestroyed() && !window.webContents.isDestroyed()) {
      window.webContents.send('session:revoked')
    }
  }
}

/** Windows session end is a window event, including when the window is in the tray. */
export function bindWindowSessionEnd(window: BrowserWindow, platform = process.platform): void {
  if (platform === 'win32') window.on('query-session-end', revokeSystemSessions)
}

/** Register only platform-supported events. Never delay a system shutdown. */
/** Subscribe only to events the platform actually emits; a shutdown handler must never delay the OS. */
export function startSystemSessionMonitor(platform = process.platform): () => void {
  const hasNativeScreenLock = platform === 'win32' || platform === 'darwin'
  const hasNativeShutdown = platform === 'linux' || platform === 'darwin'
  if (hasNativeScreenLock) powerMonitor.on('lock-screen', revokeSystemSessions)
  if (hasNativeShutdown) powerMonitor.on('shutdown', revokeSystemSessions)

  // Linux may not have a desktop lock service, but suspension should still end the session.
  if (platform === 'linux') powerMonitor.on('suspend', revokeSystemSessions)
  const stopLinuxMonitor =
    platform === 'linux' ? startLinuxSessionLockMonitor(revokeSystemSessions) : undefined

  return () => {
    if (hasNativeScreenLock) powerMonitor.off('lock-screen', revokeSystemSessions)
    if (hasNativeShutdown) powerMonitor.off('shutdown', revokeSystemSessions)
    if (platform === 'linux') powerMonitor.off('suspend', revokeSystemSessions)
    stopLinuxMonitor?.()
  }
}
