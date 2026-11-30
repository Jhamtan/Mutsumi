import { app, autoUpdater } from 'electron'
import type { BrowserWindow, Event } from 'electron'
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', async () => {
  const { EventEmitter } = await import('node:events')
  return {
    app: Object.assign(new EventEmitter(), { quit: vi.fn() }),
    autoUpdater: new EventEmitter()
  }
})
vi.mock('electron-store', () => ({
  default: class {
    store = { action: 'tray', remember: false }
  }
}))

beforeEach(() => {
  vi.resetModules()
  app.removeAllListeners()
  autoUpdater.removeAllListeners()
})

describe('window close and application quit', () => {
  it('only bypasses the close dialog after the updater starts quitting', async () => {
    const controls = await import('../../../src/main/window/window-control')
    const send = vi.fn()
    controls.bindWindow({ webContents: { send } } as unknown as BrowserWindow)
    controls.bindApplicationQuit(async () => {})
    const close = { preventDefault: vi.fn() }

    controls.handleClose(close as unknown as Event)
    expect(close.preventDefault).toHaveBeenCalledOnce()
    expect(send).toHaveBeenCalledExactlyOnceWith('app:close-query', 'tray')
    close.preventDefault.mockClear()
    send.mockClear()

    autoUpdater.emit('before-quit-for-update')
    controls.handleClose(close as unknown as Event)
    expect(close.preventDefault).not.toHaveBeenCalled()
    expect(send).not.toHaveBeenCalled()
  })

  it('waits for cleanup exactly once before resuming the normal quit lifecycle', async () => {
    const controls = await import('../../../src/main/window/window-control')
    let finishCleanup!: () => void
    const pending = new Promise<void>((resolve) => {
      finishCleanup = resolve
    })
    const cleanup = vi.fn(() => pending)
    controls.bindApplicationQuit(cleanup)
    const close = { preventDefault: vi.fn() }
    const willQuit = { preventDefault: vi.fn() }
    app.emit('before-quit')
    controls.handleClose(close as unknown as Event)
    expect(close.preventDefault).not.toHaveBeenCalled()
    app.emit('will-quit', willQuit)
    app.emit('will-quit', willQuit)
    expect(willQuit.preventDefault).toHaveBeenCalledTimes(2)
    expect(cleanup).toHaveBeenCalledOnce()
    expect(app.quit).not.toHaveBeenCalled()

    finishCleanup()
    await pending
    expect(app.quit).toHaveBeenCalledOnce()
    app.emit('will-quit', willQuit)
    expect(willQuit.preventDefault).toHaveBeenCalledTimes(2)
    expect(cleanup).toHaveBeenCalledOnce()
  })
})
