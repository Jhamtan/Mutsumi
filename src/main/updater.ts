/**
 * Auto-update service: wraps electron-updater to check for and install updates
 * published to GitHub Releases. Persists the "auto check on launch" preference
 * (enabled by default) and broadcasts update status changes to the renderer.
 */
import { app, BrowserWindow } from 'electron'
import { existsSync } from 'node:fs'
import { win32 } from 'node:path'
import updater, { type NsisUpdater } from 'electron-updater'
import Store from 'electron-store'
import type { UpdateInfoDTO, UpdateSettingsDTO, UpdateStatusDTO } from '../common/types'
import { AppError } from './errors'
import logger from './logger'

/** Public repository used by the About card and as the update feed. */
const REPO_URL = 'https://github.com/Jhamtan/Mutsumi'
const APP_NAME = 'Mutsumi'
/** Delay the launch auto-check so the window has time to render. */
const AUTO_CHECK_DELAY_MS = 5_000

interface UpdateSettings {
  autoCheck: boolean
}

let store: Store<UpdateSettings> | undefined
let status: UpdateStatusDTO = { state: 'idle' }
let installRequested = false
let pendingWindowsInstaller: string | undefined

function hasWindowsInstaller(): boolean {
  return pendingWindowsInstaller !== undefined && existsSync(pendingWindowsInstaller)
}

function getStore(): Store<UpdateSettings> {
  store ??= new Store<UpdateSettings>({
    name: 'update-settings',
    defaults: { autoCheck: true }
  })
  return store
}

/** Broadcasts an update message to every open window. */
function broadcast(channel: string, payload: unknown): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) win.webContents.send(channel, payload)
  }
}

function setStatus(next: UpdateStatusDTO): void {
  status = next
  broadcast('update:status', status)
}

function getUpdateMode(): NonNullable<UpdateInfoDTO['updateMode']> {
  // Official macOS builds are unsigned and can only offer a manual download.
  if (process.platform === 'darwin') return 'manual'
  return process.platform === 'win32' || Boolean(process.env.APPIMAGE) ? 'restart' : 'quit'
}

function shouldInstallOnQuit(): boolean {
  return app.isPackaged && process.platform === 'win32'
}

/** Configures electron-updater and wires its events to the shared status. */
export function initUpdater(): void {
  // electron-updater exposes the singleton through a CommonJS getter.
  const { autoUpdater } = updater
  const installOnQuit = shouldInstallOnQuit()
  autoUpdater.logger = logger
  autoUpdater.autoDownload = getUpdateMode() !== 'manual'
  autoUpdater.autoInstallOnAppQuit = installOnQuit
  if (installOnQuit) {
    // Both install paths pass this as a hint; NSIS still verifies the registered target and scope.
    const windowsUpdater = autoUpdater as NsisUpdater
    windowsUpdater.installDirectory = win32.dirname(process.execPath)
    // This runs before BaseUpdater's quit listener, which is added after update-downloaded.
    // Avoid handing a missing installer to its shell fallback, which doesn't forward update flags.
    app.once('quit', () => {
      if (status.state !== 'downloaded' || !hasWindowsInstaller()) {
        autoUpdater.autoInstallOnAppQuit = false
      }
    })
  }

  autoUpdater.on('checking-for-update', () => setStatus({ state: 'checking' }))
  autoUpdater.on('update-available', (info) =>
    setStatus({ state: 'available', version: info.version })
  )
  autoUpdater.on('update-not-available', (info) =>
    setStatus({ state: 'not-available', version: info.version })
  )
  autoUpdater.on('download-progress', (progress) => {
    // A late progress event must not replace the ready-to-install state.
    if (status.state !== 'available' && status.state !== 'downloading') return
    if (!Number.isFinite(progress.percent)) return
    const percent = Math.min(100, Math.max(0, Math.round(progress.percent)))
    if (status.state === 'downloading' && status.percent === percent) return
    setStatus({ state: 'downloading', version: status.version, percent })
  })
  autoUpdater.on('update-downloaded', (info) => {
    if (installOnQuit) pendingWindowsInstaller = info.downloadedFile
    setStatus({ state: 'downloaded', version: info.version })
  })
  autoUpdater.on('error', (error) => {
    const failedInstall = installRequested && status.state === 'downloaded'
    installRequested = false
    logger.error('[Updater]', error)
    if (failedInstall) {
      // The package is still cached; a launch failure should not force a re-download.
      setStatus({ ...status, message: 'Unable to start update installation.' })
      return
    }
    // Post-download blockmap housekeeping can fail after the installer is ready.
    if (status.state === 'downloaded' && hasWindowsInstaller()) return
    setStatus({ state: 'error', message: error.message })
  })

  // A preference change during the startup delay can cancel the scheduled check.
  if (app.isPackaged && getAutoCheck()) {
    setTimeout(() => {
      if (getAutoCheck()) checkForUpdates()
    }, AUTO_CHECK_DELAY_MS)
  }
}

/** Triggers a check; the result is delivered through the status broadcast. */
export function checkForUpdates(): UpdateStatusDTO {
  if (!app.isPackaged) {
    setStatus({ state: 'error', message: 'Auto-update is only available in a packaged build.' })
    return status
  }
  const { autoUpdater } = updater
  if (
    ['checking', 'downloading', 'downloaded'].includes(status.state) ||
    (status.state === 'available' && autoUpdater.autoDownload)
  ) {
    return status
  }

  const initialStatus = status
  autoUpdater
    .checkForUpdates()
    .then((result) => {
      if (result === null && status === initialStatus) {
        setStatus({ state: 'error', message: 'Auto-update is not supported by this package.' })
      }
      return result?.downloadPromise
    })
    .catch((error) => logger.error('[Updater] update failed', error))
  return status
}

/** Installs a downloaded update, quitting and restarting the app. */
export function installUpdate(): void {
  if (installRequested) return
  if (status.state !== 'downloaded') {
    throw new AppError('No downloaded update is ready to install.', 'UPDATE_NOT_READY')
  }
  if (shouldInstallOnQuit() && !hasWindowsInstaller()) {
    pendingWindowsInstaller = undefined
    setStatus({ state: 'error', message: 'The downloaded update is no longer available.' })
    throw new AppError('The downloaded update is no longer available.', 'UPDATE_NOT_READY')
  }
  // The native updater can defer installation until it is ready to quit.
  installRequested = true
  try {
    if (status.message) setStatus({ state: 'downloaded', version: status.version })
    const { autoUpdater } = updater
    if (process.platform === 'win32') {
      const windowsUpdater = autoUpdater as NsisUpdater
      // Send the running install location as a hint; setup still verifies ownership.
      windowsUpdater.installDirectory = win32.dirname(process.execPath)
      windowsUpdater.autoRunAppAfterInstall = true
      // Keep setup interactive so elevation or install errors are not hidden.
      windowsUpdater.quitAndInstall(false, true)
    } else {
      autoUpdater.quitAndInstall()
    }
    // A failed installer can emit an error synchronously without throwing.
    if (!installRequested) {
      throw new AppError('Unable to start update installation.', 'UPDATE_INSTALL_FAILED')
    }
  } catch (error) {
    installRequested = false
    throw error
  }
}

/** Returns the persisted auto-check preference (defaults to enabled). */
export function getAutoCheck(): boolean {
  return getStore().get('autoCheck')
}

/** Persists the auto-check preference. */
export function setAutoCheck(enabled: boolean): void {
  getStore().set('autoCheck', enabled)
}

/** Static metadata shown in the About card. */
export function getAppInfo(): UpdateInfoDTO {
  return {
    name: APP_NAME,
    version: app.getVersion(),
    repoUrl: REPO_URL,
    isPackaged: app.isPackaged,
    updateMode: getUpdateMode(),
    installOnQuit: shouldInstallOnQuit()
  }
}

/** Current update status, used to seed the About card on first render. */
export function getUpdateStatus(): UpdateStatusDTO {
  return status
}

export type { UpdateSettingsDTO }
