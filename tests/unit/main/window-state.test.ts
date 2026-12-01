import { beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * Tests the persisted main-window geometry module: default fallbacks, the
 * default size restoration, and the geometry that gets persisted afterwards.
 */
const mocks = vi.hoisted(() => ({
  getMainWindow: vi.fn(),
  persisted: { width: 1280, height: 900 } as Record<string, unknown>,
  set: vi.fn()
}))

vi.mock('electron-store', () => ({
  default: class {
    store = { ...mocks.persisted }
    set = mocks.set
  }
}))
vi.mock('../../../src/main/window/window-control', () => ({
  getMainWindow: mocks.getMainWindow
}))

function makeWindow(overrides: Record<string, unknown> = {}) {
  return {
    isDestroyed: () => false,
    isFullScreen: () => false,
    isMaximized: () => false,
    setFullScreen: vi.fn(),
    unmaximize: vi.fn(),
    setSize: vi.fn(),
    center: vi.fn(),
    getBounds: () => ({ width: 900, height: 670, x: 120, y: 80 }),
    ...overrides
  }
}

beforeEach(() => {
  vi.resetModules()
  vi.resetAllMocks()
})

describe('window state', () => {
  it('reads the persisted geometry', async () => {
    const state = await import('../../../src/main/window/window-state')
    expect(state.getWindowState()).toEqual({ width: 1280, height: 900 })
  })

  it('leaves full screen and maximized states before restoring the default size', async () => {
    const state = await import('../../../src/main/window/window-state')
    const win = makeWindow({ isFullScreen: () => true, isMaximized: () => true })
    mocks.getMainWindow.mockReturnValue(win)

    expect(state.resetWindowSize()).toEqual({ width: 900, height: 670, x: 120, y: 80 })
    expect(win.setFullScreen).toHaveBeenCalledExactlyOnceWith(false)
    expect(win.unmaximize).toHaveBeenCalledOnce()
    expect(win.setSize).toHaveBeenCalledExactlyOnceWith(900, 670)
    expect(win.center).toHaveBeenCalledOnce()
    expect(mocks.set).toHaveBeenCalledExactlyOnceWith({ width: 900, height: 670, x: 120, y: 80 })
  })

  it('persists the centered geometry of a window that was never maximized', async () => {
    const state = await import('../../../src/main/window/window-state')
    const win = makeWindow()
    mocks.getMainWindow.mockReturnValue(win)

    state.resetWindowSize()
    expect(win.setFullScreen).not.toHaveBeenCalled()
    expect(win.unmaximize).not.toHaveBeenCalled()
    expect(mocks.set).toHaveBeenCalledExactlyOnceWith({ width: 900, height: 670, x: 120, y: 80 })
  })

  it('falls back to the default size when no window is available', async () => {
    const state = await import('../../../src/main/window/window-state')
    mocks.getMainWindow.mockReturnValue(null)
    expect(state.resetWindowSize()).toEqual({ width: 900, height: 670 })
    expect(mocks.set).not.toHaveBeenCalled()
  })

  it('ignores a destroyed window', async () => {
    const state = await import('../../../src/main/window/window-state')
    const win = makeWindow({ isDestroyed: () => true })
    mocks.getMainWindow.mockReturnValue(win)
    expect(state.resetWindowSize()).toEqual({ width: 900, height: 670 })
    expect(win.setSize).not.toHaveBeenCalled()
  })
})
