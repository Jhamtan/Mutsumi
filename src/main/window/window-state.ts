/**
 * Persisted main-window geometry: restores the last size and position on launch
 * and applies the default geometry when the renderer asks for a reset.
 */
import Store from 'electron-store'
import type { WindowState } from '../types'
import { getMainWindow } from './window-control'

/** Geometry used on first launch and whenever the window size is reset. */
export const DEFAULT_WINDOW_WIDTH = 900
export const DEFAULT_WINDOW_HEIGHT = 670

let store: Store<WindowState> | undefined

function getStore(): Store<WindowState> {
  // electron-store 12+ is a pure ESM package; the default export is the constructor.
  store ??= new Store<WindowState>({
    name: 'window-state',
    defaults: {
      width: DEFAULT_WINDOW_WIDTH,
      height: DEFAULT_WINDOW_HEIGHT
    }
  })
  return store
}

/** Returns the persisted geometry, falling back to the defaults on first launch. */
export function getWindowState(): WindowState {
  return { ...getStore().store }
}

/** Persists the current geometry so the next launch restores it. */
export function saveWindowState(state: WindowState): void {
  getStore().set(state)
}

/**
 * Restores the main window to the default size, centers it on its display and
 * persists the new geometry. Returns the geometry that was actually applied.
 */
export function resetWindowSize(): WindowState {
  const win = getMainWindow()
  const fallback: WindowState = {
    width: DEFAULT_WINDOW_WIDTH,
    height: DEFAULT_WINDOW_HEIGHT
  }
  if (!win || win.isDestroyed()) return fallback

  // Leave full screen and maximized states first, otherwise the new size is ignored.
  if (win.isFullScreen()) win.setFullScreen(false)
  if (win.isMaximized()) win.unmaximize()
  win.setSize(DEFAULT_WINDOW_WIDTH, DEFAULT_WINDOW_HEIGHT)
  win.center()

  const { width, height, x, y } = win.getBounds()
  const state: WindowState = { width, height, x, y }
  saveWindowState(state)
  return state
}
