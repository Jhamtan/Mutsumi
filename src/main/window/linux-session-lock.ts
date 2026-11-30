import { spawn, type ChildProcess } from 'node:child_process'
import log from '../logger'

const SCREEN_SAVERS = [
  ['org.freedesktop.ScreenSaver', '/ScreenSaver'],
  ['org.freedesktop.ScreenSaver', '/org/freedesktop/ScreenSaver'],
  ['org.gnome.ScreenSaver', '/org/gnome/ScreenSaver'],
  ['org.cinnamon.ScreenSaver', '/org/cinnamon/ScreenSaver'],
  ['org.mate.ScreenSaver', '/org/mate/ScreenSaver'],
  ['org.xfce.ScreenSaver', '/org/xfce/ScreenSaver']
] as const

const MATCH_RULES = SCREEN_SAVERS.map(
  ([name, path]) =>
    `type='signal',sender='${name}',path='${path}',interface='${name}',member='ActiveChanged'`
)

const ACTIVE_CHANGED_HEADER =
  /^signal .* -> destination=\(null destination\) .* path=(\S+); interface=(\S+); member=ActiveChanged$/
const MAX_LINE_LENGTH = 4096

/** Watches screen-saver activation signals on the inherited Linux session bus. */
export function startLinuxSessionLockMonitor(onLock: () => void): () => void {
  // Avoid D-Bus autolaunch when the application has no inherited session bus.
  if (!process.env.DBUS_SESSION_BUS_ADDRESS?.trim()) {
    log.warn('Linux session lock monitor skipped: no session bus address')
    return () => {}
  }

  let monitor: ChildProcess
  try {
    monitor = spawn('dbus-monitor', ['--session', '--monitor', ...MATCH_RULES], {
      shell: false,
      stdio: ['ignore', 'pipe', 'ignore']
    })
  } catch {
    log.warn('Linux session lock monitor could not start')
    return () => {}
  }

  const { stdout } = monitor
  let stopped = false
  let partialLine = ''
  let discardLine = false
  let expectBoolean = false

  function onLine(line: string): void {
    if (expectBoolean && /^[ \t]+boolean true$/.test(line)) {
      expectBoolean = false
      onLock()
      return
    }

    const header = ACTIVE_CHANGED_HEADER.exec(line)
    expectBoolean =
      header !== null &&
      SCREEN_SAVERS.some(([name, path]) => path === header[1] && name === header[2])
  }

  function onData(chunk: string): void {
    let start = 0
    while (!stopped && start < chunk.length) {
      const newline = chunk.indexOf('\n', start)
      const end = newline === -1 ? chunk.length : newline
      if (!discardLine && partialLine.length + end - start <= MAX_LINE_LENGTH) {
        partialLine += chunk.slice(start, end)
        if (newline !== -1) onLine(partialLine)
      } else {
        discardLine = true
        expectBoolean = false
      }
      if (newline === -1) return
      partialLine = ''
      discardLine = false
      start = newline + 1
    }
  }

  function disable(): boolean {
    if (stopped) return false
    stopped = true
    partialLine = ''
    stdout?.off('data', onData)
    return true
  }

  function stop(): void {
    if (!disable()) return
    stdout?.destroy()
    if (monitor.pid !== undefined && monitor.exitCode === null && monitor.signalCode === null) {
      // The read-only helper has no state to flush; stop it without a retry timer.
      monitor.kill('SIGKILL')
    }
  }

  function onError(error: NodeJS.ErrnoException): void {
    if (stopped) return
    log.warn(
      error.code === 'ENOENT'
        ? 'Linux session lock monitor failed: dbus-monitor not found'
        : 'Linux session lock monitor failed'
    )
    stop()
  }

  function onClose(): void {
    if (disable()) log.warn('Linux session lock monitor exited')
    monitor.off('error', onError)
    stdout?.off('error', onError)
  }

  // Some spawn failures emit an error without creating a stdout pipe.
  monitor.on('error', onError)
  monitor.once('close', onClose)
  stdout?.on('error', onError)
  stdout?.setEncoding('utf8').on('data', onData)

  return stop
}
