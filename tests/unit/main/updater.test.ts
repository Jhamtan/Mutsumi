import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { app, send, getAllWindows, checkForUpdates, quitAndInstall, logger } = vi.hoisted(() => ({
  app: { isPackaged: true },
  send: vi.fn(),
  getAllWindows: vi.fn(),
  checkForUpdates: vi.fn(),
  quitAndInstall: vi.fn(),
  logger: { error: vi.fn() }
}))

const autoUpdater = Object.assign(new EventEmitter(), { checkForUpdates, quitAndInstall })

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
  app.isPackaged = true
  checkForUpdates.mockReset().mockResolvedValue({ isUpdateAvailable: false })
  quitAndInstall.mockReset()
  getAllWindows.mockReturnValue([{ isDestroyed: () => false, webContents: { send } }])
  service = await import('../../../src/main/updater')
  service.initUpdater()
})

afterEach(() => {
  vi.useRealTimers()
})

describe('updater', () => {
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
    expect(service.getUpdateStatus()).toMatchObject({ state: 'error' })
    autoUpdater.emit('update-downloaded', { version: '1.1.0' })
    service.installUpdate()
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
