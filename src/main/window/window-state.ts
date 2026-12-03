/**
 * Persisted main-window geometry: restores the last size and position on launch
 * and applies the default geometry when the renderer asks for a reset.
 */
import { screen, type BrowserWindow, type Rectangle } from 'electron'
import Store from 'electron-store'
import { AppError } from '../errors'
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

const WINDOW_CHANGE_TIMEOUT_MS = 3_000

type WindowChangeEvent = 'leave-full-screen' | 'unmaximize' | 'resize' | 'move'

function windowResetError(): AppError {
  return new AppError('The main window could not be reset.', 'WINDOW_RESET_FAILED')
}

function applyWindowChange<T>(
  win: BrowserWindow,
  events: WindowChangeEvent[],
  apply: () => void,
  readApplied: () => T | undefined,
  waitForEvent = false
): Promise<T> {
  return new Promise((resolve, reject) => {
    const emitter: NodeJS.EventEmitter = win
    const finish = (settle: () => void): void => {
      clearTimeout(timeout)
      for (const event of events) emitter.removeListener(event, check)
      emitter.removeListener('closed', fail)
      settle()
    }
    const fail = (): void => finish(() => reject(windowResetError()))
    const check = (): void => {
      if (win.isDestroyed()) return fail()
      try {
        const applied = readApplied()
        if (applied !== undefined) finish(() => resolve(applied))
      } catch (error) {
        finish(() => reject(error))
      }
    }
    const timeout = setTimeout(fail, WINDOW_CHANGE_TIMEOUT_MS)
    for (const event of events) emitter.on(event, check)
    emitter.on('closed', fail)
    try {
      apply()
      if (!waitForEvent) check()
    } catch (error) {
      finish(() => reject(error))
    }
  })
}

/** Restores and persists the verified default geometry on the window's display. */
export async function resetWindowSize(): Promise<WindowState> {
  const win = getMainWindow()
  if (!win || win.isDestroyed()) throw windowResetError()

  if (win.isFullScreen()) {
    // macOS can still ignore geometry changes until the native transition ends.
    await applyWindowChange(
      win,
      ['leave-full-screen'],
      () => win.setFullScreen(false),
      () => (!win.isFullScreen() ? true : undefined),
      true
    )
  }
  if (win.isDestroyed()) throw windowResetError()
  if (win.isMaximized()) {
    await applyWindowChange(
      win,
      ['unmaximize'],
      () => win.unmaximize(),
      () => (!win.isMaximized() ? true : undefined),
      true
    )
  }
  if (win.isDestroyed()) throw windowResetError()

  const { workArea } = screen.getDisplayMatching(win.getBounds())
  const target: Rectangle = {
    width: DEFAULT_WINDOW_WIDTH,
    height: DEFAULT_WINDOW_HEIGHT,
    x: workArea.x + Math.round((workArea.width - DEFAULT_WINDOW_WIDTH) / 2),
    y: workArea.y + Math.round((workArea.height - DEFAULT_WINDOW_HEIGHT) / 2)
  }
  const state = await applyWindowChange(
    win,
    ['resize', 'move'],
    () => win.setBounds(target),
    () => {
      const actual = win.getBounds()
      // A compositor can ignore the request or report coordinates rounded to a DIP.
      if (
        actual.width === target.width &&
        actual.height === target.height &&
        Math.abs(actual.x - target.x) <= 1 &&
        Math.abs(actual.y - target.y) <= 1
      ) {
        return actual
      }
      return undefined
    }
  )
  if (win.isDestroyed()) throw windowResetError()
  saveWindowState(state)
  return state
}
