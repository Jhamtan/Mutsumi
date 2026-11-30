import { EventEmitter } from 'node:events'
import { BrowserWindow, powerMonitor } from 'electron'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { revokeAllSessions } from '../../../src/main/ipc/security'
import { startLinuxSessionLockMonitor } from '../../../src/main/window/linux-session-lock'
import {
  bindWindowSessionEnd,
  startSystemSessionMonitor
} from '../../../src/main/window/session-lifecycle'

vi.mock('electron', async () => ({
  BrowserWindow: { getAllWindows: vi.fn() },
  powerMonitor: new (await import('node:events')).EventEmitter()
}))
vi.mock('../../../src/main/ipc/security', () => ({ revokeAllSessions: vi.fn() }))
vi.mock('../../../src/main/window/linux-session-lock', () => ({
  startLinuxSessionLockMonitor: vi.fn()
}))

function mockWindow(destroyed = false, contentsDestroyed = false) {
  return Object.assign(new EventEmitter(), {
    isDestroyed: () => destroyed,
    webContents: {
      isDestroyed: () => contentsDestroyed,
      send: vi.fn()
    }
  })
}

beforeEach(() => {
  powerMonitor.removeAllListeners()
  vi.mocked(BrowserWindow.getAllWindows).mockReturnValue([])
})

describe('system session monitoring', () => {
  it('revokes on screen lock and Windows session end without delaying shutdown', () => {
    const window = mockWindow()
    const destroyed = mockWindow(true)
    const destroyedContents = mockWindow(false, true)
    vi.mocked(BrowserWindow.getAllWindows).mockReturnValue([
      window,
      destroyed,
      destroyedContents
    ] as unknown as BrowserWindow[])
    const stop = startSystemSessionMonitor('win32')
    bindWindowSessionEnd(window as unknown as BrowserWindow, 'win32')

    powerMonitor.emit('lock-screen')
    expect(revokeAllSessions).toHaveBeenCalledTimes(1)
    expect(window.webContents.send).toHaveBeenCalledExactlyOnceWith('session:revoked')
    expect(vi.mocked(revokeAllSessions).mock.invocationCallOrder[0]).toBeLessThan(
      window.webContents.send.mock.invocationCallOrder[0]
    )
    expect(destroyed.webContents.send).not.toHaveBeenCalled()
    expect(destroyedContents.webContents.send).not.toHaveBeenCalled()

    const preventDefault = vi.fn()
    window.emit('query-session-end', { preventDefault })
    expect(revokeAllSessions).toHaveBeenCalledTimes(2)
    expect(window.webContents.send).toHaveBeenCalledTimes(2)
    expect(preventDefault).not.toHaveBeenCalled()
    expect(powerMonitor.listenerCount('shutdown')).toBe(0)
    stop()
    expect(powerMonitor.listenerCount('lock-screen')).toBe(0)
  })

  it('uses both native power events on macOS', () => {
    const window = mockWindow()
    vi.mocked(BrowserWindow.getAllWindows).mockReturnValue([window] as unknown as BrowserWindow[])
    const stop = startSystemSessionMonitor('darwin')
    expect(startLinuxSessionLockMonitor).not.toHaveBeenCalled()

    powerMonitor.emit('lock-screen')
    powerMonitor.emit('shutdown')
    expect(revokeAllSessions).toHaveBeenCalledTimes(2)
    expect(window.webContents.send).toHaveBeenCalledTimes(2)
    stop()
    expect(powerMonitor.listenerCount('lock-screen')).toBe(0)
    expect(powerMonitor.listenerCount('shutdown')).toBe(0)
  })

  it('uses the Linux desktop monitor and revokes on suspend and shutdown', () => {
    const stopLinuxMonitor = vi.fn()
    vi.mocked(startLinuxSessionLockMonitor).mockReturnValue(stopLinuxMonitor)
    const stop = startSystemSessionMonitor('linux')
    const onLock = vi.mocked(startLinuxSessionLockMonitor).mock.calls[0][0]

    expect(powerMonitor.listenerCount('lock-screen')).toBe(0)
    onLock()
    powerMonitor.emit('suspend')
    powerMonitor.emit('shutdown')
    expect(revokeAllSessions).toHaveBeenCalledTimes(3)

    stop()
    expect(stopLinuxMonitor).toHaveBeenCalledOnce()
    expect(powerMonitor.listenerCount('suspend')).toBe(0)
    expect(powerMonitor.listenerCount('shutdown')).toBe(0)
  })
})
