import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { app, send, getAllWindows, checkForUpdates, quitAndInstall, logger } = vi.hoisted(() => ({
  app: { isPackaged: true, getVersion: () => '1.0.2' },
  send: vi.fn(),
  getAllWindows: vi.fn(),
  checkForUpdates: vi.fn(),
  quitAndInstall: vi.fn(),
  logger: { error: vi.fn() }
}))

const autoUpdater = Object.assign(new EventEmitter(), {
  autoDownload: true,
  autoInstallOnAppQuit: true,
  installDirectory: undefined as string | undefined,
  checkForUpdates,
  quitAndInstall
})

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
      return autoUpdater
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
  autoUpdater.removeAllListeners()
  autoUpdater.installDirectory = undefined
  app.isPackaged = true
  checkForUpdates.mockReset().mockResolvedValue({ isUpdateAvailable: false })
  quitAndInstall.mockReset()
  getAllWindows.mockReturnValue([{ isDestroyed: () => false, webContents: { send } }])
  service = await import('../../../src/main/updater')
  withPlatform('win32', service.initUpdater)
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
})

describe('updater', () => {
  it('downloads automatically without installing on normal quit', () => {
    expect(autoUpdater.autoDownload).toBe(true)
    expect(autoUpdater.autoInstallOnAppQuit).toBe(false)
    autoUpdater.emit('update-downloaded', { version: '1.1.0' })
    expect(quitAndInstall).not.toHaveBeenCalled()
  })

  it('uses the running Windows install directory and keeps setup interactive', () => {
    autoUpdater.emit('update-downloaded', { version: '1.1.0' })
    withPlatform('win32', service.installUpdate, 'D:\\Program Files\\Mutsumi\\mutsumi.exe')

    expect(autoUpdater.installDirectory).toBe('D:\\Program Files\\Mutsumi')
    expect(quitAndInstall).toHaveBeenCalledExactlyOnceWith(false, true)
  })

  it('offers a manual download rather than downloading the unsigned macOS build', () => {
    autoUpdater.removeAllListeners()
    withPlatform('darwin', () => {
      service.initUpdater()
      expect(service.getAppInfo().updateMode).toBe('manual')
    })
    expect(autoUpdater.autoDownload).toBe(false)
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
    autoUpdater.emit('update-downloaded', { version: '1.1.0' })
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

    autoUpdater.emit('update-downloaded', { version: '1.1.0' })
    service.installUpdate()
    service.installUpdate()
    expect(quitAndInstall).toHaveBeenCalledTimes(1)
  })

  it('allows retrying when installation throws synchronously', () => {
    autoUpdater.emit('update-downloaded', { version: '1.1.0' })
    quitAndInstall.mockImplementationOnce(() => {
      throw new Error('Installer did not start')
    })
    expect(() => service.installUpdate()).toThrow('Installer did not start')
    service.installUpdate()
    service.installUpdate()
    expect(quitAndInstall).toHaveBeenCalledTimes(2)
  })

  it('allows a new install attempt after an installer error event', () => {
    autoUpdater.emit('update-downloaded', { version: '1.1.0' })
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
    autoUpdater.emit('update-downloaded', { version: '1.1.0' })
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
