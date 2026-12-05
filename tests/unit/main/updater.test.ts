import { EventEmitter } from 'node:events'
import type { NsisUpdater } from 'electron-updater'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { send, getAllWindows, checkForUpdates, quitAndInstall, logger } = vi.hoisted(() => ({
  send: vi.fn(),
  getAllWindows: vi.fn(),
  checkForUpdates: vi.fn(),
  quitAndInstall: vi.fn(),
  logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn() }
}))

const app = Object.assign(new EventEmitter(), { isPackaged: true, getVersion: () => '1.0.2' })
const windowsExecPath = 'D:\\Program Files\\Mutsumi\\mutsumi.exe'
const windowsInstallDirectory = 'D:\\Program Files\\Mutsumi'
const installerPath = process.execPath
const missingInstallerPath = `${installerPath}.missing-setup.exe`

const autoUpdater = Object.assign(new EventEmitter(), {
  autoDownload: true,
  autoInstallOnAppQuit: true,
  installDirectory: undefined as string | undefined,
  checkForUpdates,
  quitAndInstall
})
let selectedUpdater: typeof autoUpdater | NsisUpdater = autoUpdater

function emitDownloaded(downloadedFile = installerPath): void {
  autoUpdater.emit('update-downloaded', { version: '1.1.0', downloadedFile })
}

function withPlatform<T>(platform: NodeJS.Platform, run: () => T, execPath = process.execPath): T {
  const originalPlatform = Object.getOwnPropertyDescriptor(process, 'platform')!
  const originalExecPath = Object.getOwnPropertyDescriptor(process, 'execPath')!
  Object.defineProperty(process, 'platform', { ...originalPlatform, value: platform })
  Object.defineProperty(process, 'execPath', { ...originalExecPath, value: execPath })
  try {
    return run()
  } finally {
    Object.defineProperty(process, 'platform', originalPlatform)
    Object.defineProperty(process, 'execPath', originalExecPath)
  }
}

vi.mock('electron', () => ({ app, BrowserWindow: { getAllWindows } }))
vi.mock('electron-updater', () => ({
  default: {
    get autoUpdater() {
      return selectedUpdater
    }
  }
}))
vi.mock('electron-store', () => ({
  default: class {
    private autoCheck = true

    get() {
      return this.autoCheck
    }

    set(_key: string, value: boolean) {
      this.autoCheck = value
    }
  }
}))
vi.mock('../../../src/main/logger', () => ({ default: logger }))

let service: typeof import('../../../src/main/updater')

beforeEach(async () => {
  vi.useFakeTimers()
  vi.resetModules()
  selectedUpdater = autoUpdater
  app.removeAllListeners()
  autoUpdater.removeAllListeners()
  autoUpdater.installDirectory = undefined
  app.isPackaged = true
  checkForUpdates.mockReset().mockResolvedValue({ isUpdateAvailable: false })
  quitAndInstall.mockReset()
  getAllWindows.mockReturnValue([{ isDestroyed: () => false, webContents: { send } }])
  service = await import('../../../src/main/updater')
  withPlatform('win32', service.initUpdater, windowsExecPath)
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
})

describe('updater', () => {
  it('arms Windows installation on quit without installing immediately on download', () => {
    expect(autoUpdater.autoDownload).toBe(true)
    expect(autoUpdater.autoInstallOnAppQuit).toBe(true)
    expect(autoUpdater.installDirectory).toBe(windowsInstallDirectory)
    expect(withPlatform('win32', service.getAppInfo).installOnQuit).toBe(true)
    emitDownloaded()
    expect(quitAndInstall).not.toHaveBeenCalled()
  })

  it.each([
    { title: 'normal quit', exitCode: 0, file: installerPath, mode: 'silent' },
    { title: 'abnormal exit', exitCode: 1, file: installerPath, mode: 'skip' },
    { title: 'missing installer', exitCode: 0, file: missingInstallerPath, mode: 'skip' },
    { title: 'quit after an explicit install', exitCode: 0, file: installerPath, mode: 'explicit' }
  ])('launches at most one installer on $title', async ({ exitCode, file, mode }) => {
    const { NsisUpdater: RealNsisUpdater } =
      await vi.importActual<typeof import('electron-updater')>('electron-updater')
    const { ElectronAppAdapter } = await import('electron-updater/out/ElectronAppAdapter.js')
    const { DownloadedUpdateHelper } =
      await import('electron-updater/out/DownloadedUpdateHelper.js')
    const spawnInstaller = vi.fn().mockResolvedValue(true)
    class TestNsisUpdater extends RealNsisUpdater {
      protected override spawnLog = spawnInstaller

      async stageDownload(): Promise<void> {
        const updateFile = { url: 'installer.exe', sha512: 'unused-checksum' }
        const info = {
          version: '1.1.0',
          files: [updateFile],
          path: updateFile.url,
          sha512: updateFile.sha512,
          releaseDate: '2026-01-01'
        }
        // Start at the already-verified stage; do not download or execute a real installer.
        this.downloadedUpdateHelper = new DownloadedUpdateHelper('')
        await this.downloadedUpdateHelper.setDownloadedFile(
          file,
          null,
          info,
          { url: new URL('https://example.com/installer.exe'), info: updateFile },
          updateFile.url,
          false
        )
        this.dispatchUpdateDownloaded({ ...info, downloadedFile: file })
        this.addQuitHandler()
      }
    }
    const nsis = new TestNsisUpdater(undefined, new ElectronAppAdapter(app))
    selectedUpdater = nsis
    app.removeAllListeners()
    withPlatform('win32', service.initUpdater, windowsExecPath)
    await nsis.stageDownload()

    app.emit('before-quit')
    app.emit('will-quit')
    expect(spawnInstaller).not.toHaveBeenCalled()
    if (mode === 'explicit') {
      withPlatform('win32', service.installUpdate, windowsExecPath)
      expect(spawnInstaller).toHaveBeenCalledOnce()
    }
    app.emit('quit', {}, exitCode)
    app.emit('quit', {}, exitCode)
    if (mode === 'skip') {
      expect(spawnInstaller).not.toHaveBeenCalled()
    } else {
      expect(spawnInstaller).toHaveBeenCalledExactlyOnceWith(file, [
        '--updated',
        mode === 'silent' ? '/S' : '--force-run',
        `/D=${windowsInstallDirectory}`
      ])
    }
  })

  it('uses the running Windows install directory and keeps setup interactive', () => {
    emitDownloaded()
    withPlatform('win32', service.installUpdate, 'D:\\Program Files\\Mutsumi\\mutsumi.exe')

    expect(autoUpdater.installDirectory).toBe('D:\\Program Files\\Mutsumi')
    expect(quitAndInstall).toHaveBeenCalledExactlyOnceWith(false, true)
  })

  it('lets the user recheck when a previously downloaded Windows installer is gone', () => {
    emitDownloaded(missingInstallerPath)
    expect(() => withPlatform('win32', service.installUpdate, windowsExecPath)).toThrow(
      expect.objectContaining({ code: 'UPDATE_NOT_READY' })
    )
    expect(quitAndInstall).not.toHaveBeenCalled()
    expect(service.getUpdateStatus().state).toBe('error')
    service.checkForUpdates()
    expect(checkForUpdates).toHaveBeenCalledOnce()
  })

  it('keeps a valid Windows installer ready after a late cache error', () => {
    emitDownloaded()
    autoUpdater.emit('error', new Error('Could not copy the blockmap'))
    expect(service.getUpdateStatus()).toEqual({ state: 'downloaded', version: '1.1.0' })
  })

  it('offers a manual download rather than downloading the unsigned macOS build', () => {
    autoUpdater.removeAllListeners()
    withPlatform('darwin', () => {
      service.initUpdater()
      expect(service.getAppInfo().updateMode).toBe('manual')
    })
    expect(autoUpdater.autoDownload).toBe(false)
    expect(autoUpdater.autoInstallOnAppQuit).toBe(false)
    expect(withPlatform('darwin', service.getAppInfo).installOnQuit).toBe(false)
    autoUpdater.emit('update-available', { version: '1.1.0' })
    service.checkForUpdates()
    expect(checkForUpdates).toHaveBeenCalledOnce()
  })

  it('only advertises restart for Linux AppImage installations', () => {
    vi.stubEnv('APPIMAGE', undefined)
    expect(withPlatform('linux', service.getAppInfo).updateMode).toBe('quit')
    vi.stubEnv('APPIMAGE', '/opt/Mutsumi.AppImage')
    expect(withPlatform('linux', service.getAppInfo).updateMode).toBe('restart')
  })

  it('reports bounded progress without letting late events hide a ready update', () => {
    autoUpdater.emit('update-available', { version: '1.1.0' })
    autoUpdater.emit('download-progress', { percent: 39.6 })
    expect(service.getUpdateStatus()).toEqual({
      state: 'downloading',
      version: '1.1.0',
      percent: 40
    })
    send.mockClear()
    autoUpdater.emit('download-progress', { percent: 40.1 })
    autoUpdater.emit('download-progress', { percent: Number.NaN })
    expect(send).not.toHaveBeenCalled()
    autoUpdater.emit('download-progress', { percent: 150 })
    expect(service.getUpdateStatus().percent).toBe(100)
    emitDownloaded()
    autoUpdater.emit('download-progress', { percent: 98 })
    expect(service.getUpdateStatus()).toEqual({ state: 'downloaded', version: '1.1.0' })
  })
  it('requires a downloaded update and forwards installation only once', () => {
    expect(() => service.installUpdate()).toThrow(
      expect.objectContaining({ code: 'UPDATE_NOT_READY' })
    )
    autoUpdater.emit('update-available', { version: '1.1.0' })
    autoUpdater.emit('download-progress', { percent: 40 })
    expect(() => service.installUpdate()).toThrow(
      expect.objectContaining({ code: 'UPDATE_NOT_READY' })
    )
    expect(quitAndInstall).not.toHaveBeenCalled()

    emitDownloaded()
    service.installUpdate()
    service.installUpdate()
    expect(quitAndInstall).toHaveBeenCalledTimes(1)
  })

  it('allows retrying when installation throws synchronously', () => {
    emitDownloaded()
    quitAndInstall.mockImplementationOnce(() => {
      throw new Error('Installer did not start')
    })
    expect(() => service.installUpdate()).toThrow('Installer did not start')
    service.installUpdate()
    service.installUpdate()
    expect(quitAndInstall).toHaveBeenCalledTimes(2)
  })

  it('allows a new install attempt after an installer error event', () => {
    emitDownloaded()
    quitAndInstall.mockImplementationOnce(() => {
      autoUpdater.emit('error', new Error('Installer unavailable'))
    })
    expect(() => service.installUpdate()).toThrow(
      expect.objectContaining({ code: 'UPDATE_INSTALL_FAILED' })
    )
    expect(service.getUpdateStatus()).toEqual({
      state: 'downloaded',
      version: '1.1.0',
      message: 'Unable to start update installation.'
    })
    service.installUpdate()
    expect(service.getUpdateStatus()).toEqual({ state: 'downloaded', version: '1.1.0' })
    expect(quitAndInstall).toHaveBeenCalledTimes(2)
  })

  it('does not restart a check during the download or after it completes', async () => {
    checkForUpdates.mockImplementationOnce(async () => {
      autoUpdater.emit('checking-for-update')
      return { isUpdateAvailable: true }
    })
    expect(service.checkForUpdates()).toEqual({ state: 'checking' })
    expect(service.checkForUpdates()).toEqual({ state: 'checking' })
    autoUpdater.emit('update-available', { version: '1.1.0' })
    expect(service.checkForUpdates()).toMatchObject({ state: 'available' })
    autoUpdater.emit('download-progress', { percent: 40 })
    expect(service.checkForUpdates()).toMatchObject({ state: 'downloading' })
    emitDownloaded()
    expect(service.checkForUpdates()).toMatchObject({ state: 'downloaded' })
    await vi.advanceTimersByTimeAsync(5_000)
    expect(checkForUpdates).toHaveBeenCalledTimes(1)
  })

  it('reports a skipped check as unsupported instead of leaving an idle status', async () => {
    checkForUpdates.mockResolvedValueOnce(null)
    expect(service.checkForUpdates()).toEqual({ state: 'idle' })
    await vi.advanceTimersByTimeAsync(0)
    expect(service.getUpdateStatus()).toEqual({
      state: 'error',
      message: 'Auto-update is not supported by this package.'
    })
    expect(send).toHaveBeenLastCalledWith('update:status', service.getUpdateStatus())
  })

  it('rechecks the persisted launch preference before starting a delayed check', async () => {
    service.setAutoCheck(false)
    await vi.advanceTimersByTimeAsync(5_000)
    expect(checkForUpdates).not.toHaveBeenCalled()
    service.checkForUpdates()
    expect(checkForUpdates).toHaveBeenCalledTimes(1)
  })
})
