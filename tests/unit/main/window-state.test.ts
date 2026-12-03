import { EventEmitter } from 'node:events'
import type { Rectangle } from 'electron'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  getMainWindow: vi.fn(),
  getDisplayMatching: vi.fn(),
  persisted: { width: 1280, height: 900 },
  set: vi.fn()
}))

vi.mock('electron', () => ({ screen: { getDisplayMatching: mocks.getDisplayMatching } }))
vi.mock('electron-store', () => ({
  default: class {
    store = { ...mocks.persisted }
    set = mocks.set
  }
}))
vi.mock('../../../src/main/window/window-control', () => ({
  getMainWindow: mocks.getMainWindow
}))

const expectedBounds = { width: 900, height: 670, x: -1250, y: 195 }

class TestWindow extends EventEmitter {
  destroyed = false
  fullScreen = false
  maximized = false
  bounds = { width: 1280, height: 900, x: -1400, y: 100 }

  isDestroyed = (): boolean => this.destroyed
  isFullScreen = (): boolean => this.fullScreen
  isMaximized = (): boolean => this.maximized
  getBounds = (): Rectangle => ({ ...this.bounds })
  setFullScreen = vi.fn<(value: boolean) => void>()
  unmaximize = vi.fn<() => void>()
  setBounds = vi.fn((bounds: Rectangle) => {
    this.bounds = { ...bounds }
  })
}

beforeEach(() => {
  vi.resetModules()
  vi.resetAllMocks()
  mocks.getDisplayMatching.mockReturnValue({
    workArea: { x: -1600, y: 30, width: 1600, height: 1000 }
  })
})

afterEach(() => {
  vi.useRealTimers()
})

describe('window state', () => {
  it('reads the persisted geometry', async () => {
    const state = await import('../../../src/main/window/window-state')
    expect(state.getWindowState()).toEqual({ width: 1280, height: 900 })
  })

  it('waits for fullscreen and maximized states to end before resizing', async () => {
    const { resetWindowSize } = await import('../../../src/main/window/window-state')
    const win = new TestWindow()
    win.fullScreen = true
    win.maximized = true
    mocks.getMainWindow.mockReturnValue(win)

    const reset = resetWindowSize()
    expect(win.setFullScreen).toHaveBeenCalledExactlyOnceWith(false)
    win.fullScreen = false
    expect(win.unmaximize).not.toHaveBeenCalled()
    expect(win.setBounds).not.toHaveBeenCalled()

    win.emit('leave-full-screen')
    await Promise.resolve()
    expect(win.unmaximize).toHaveBeenCalledOnce()
    expect(win.setBounds).not.toHaveBeenCalled()

    win.maximized = false
    win.emit('unmaximize')
    await expect(reset).resolves.toEqual(expectedBounds)
    expect(win.setBounds).toHaveBeenCalledExactlyOnceWith(expectedBounds)
    expect(mocks.set).toHaveBeenCalledExactlyOnceWith(expectedBounds)
  })

  it('centers a normal window within its current display work area', async () => {
    const { resetWindowSize } = await import('../../../src/main/window/window-state')
    const win = new TestWindow()
    const before = win.getBounds()
    mocks.getMainWindow.mockReturnValue(win)

    await expect(resetWindowSize()).resolves.toEqual(expectedBounds)
    expect(mocks.getDisplayMatching).toHaveBeenCalledExactlyOnceWith(before)
    expect(win.setFullScreen).not.toHaveBeenCalled()
    expect(win.unmaximize).not.toHaveBeenCalled()
    expect(mocks.set).toHaveBeenCalledExactlyOnceWith(expectedBounds)
  })

  it('waits until both the new size and position are applied', async () => {
    const { resetWindowSize } = await import('../../../src/main/window/window-state')
    const win = new TestWindow()
    win.setBounds.mockImplementationOnce(() => undefined)
    mocks.getMainWindow.mockReturnValue(win)

    const reset = resetWindowSize()
    win.bounds = { ...win.bounds, width: 900, height: 670 }
    win.emit('resize')
    await Promise.resolve()
    expect(mocks.set).not.toHaveBeenCalled()

    win.bounds = { ...expectedBounds }
    win.emit('move')
    await expect(reset).resolves.toEqual(expectedBounds)
    expect(mocks.set).toHaveBeenCalledExactlyOnceWith(expectedBounds)
  })

  it('fails without persisting when the compositor ignores the requested position', async () => {
    vi.useFakeTimers()
    const { resetWindowSize } = await import('../../../src/main/window/window-state')
    const win = new TestWindow()
    win.setBounds.mockImplementationOnce(({ width, height }) => {
      win.bounds = { width, height, x: 0, y: 0 }
    })
    mocks.getMainWindow.mockReturnValue(win)

    const failure = expect(resetWindowSize()).rejects.toMatchObject({ code: 'WINDOW_RESET_FAILED' })
    await vi.runAllTimersAsync()
    await failure
    expect(mocks.set).not.toHaveBeenCalled()
    expect(win.eventNames()).toEqual([])
  })

  it('fails without a live window', async () => {
    const { resetWindowSize } = await import('../../../src/main/window/window-state')
    const win = new TestWindow()
    win.destroyed = true
    mocks.getMainWindow.mockReturnValueOnce(null).mockReturnValueOnce(win)

    await expect(resetWindowSize()).rejects.toMatchObject({ code: 'WINDOW_RESET_FAILED' })
    await expect(resetWindowSize()).rejects.toMatchObject({ code: 'WINDOW_RESET_FAILED' })
    expect(win.setBounds).not.toHaveBeenCalled()
    expect(mocks.set).not.toHaveBeenCalled()
  })

  it('cleans up listeners if the window closes during the transition', async () => {
    const { resetWindowSize } = await import('../../../src/main/window/window-state')
    const win = new TestWindow()
    win.fullScreen = true
    mocks.getMainWindow.mockReturnValue(win)

    const failure = expect(resetWindowSize()).rejects.toMatchObject({ code: 'WINDOW_RESET_FAILED' })
    win.destroyed = true
    win.emit('closed')
    await failure
    expect(win.eventNames()).toEqual([])
    expect(mocks.set).not.toHaveBeenCalled()
  })
})
