import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { startLinuxSessionLockMonitor } from '../../../src/main/window/linux-session-lock'

const mocks = vi.hoisted(() => ({ spawn: vi.fn(), warn: vi.fn() }))

vi.mock('node:child_process', () => ({ spawn: mocks.spawn }))
vi.mock('../../../src/main/logger', () => ({ default: { warn: mocks.warn } }))

class MockMonitor extends EventEmitter {
  pid: number | undefined = 123
  exitCode: number | null = null
  signalCode: string | null = null
  readonly stdout = new PassThrough()
  readonly kill = vi.fn()
}

function signalHeader(path: string, busInterface: string, member = 'ActiveChanged'): string {
  return (
    'signal time=1760000000.123456 sender=:1.5 -> destination=(null destination) ' +
    `serial=42 path=${path}; interface=${busInterface}; member=${member}\n`
  )
}

const freedesktopHeader = signalHeader('/ScreenSaver', 'org.freedesktop.ScreenSaver')
const lockSignal = `${freedesktopHeader}   boolean true\n`

let monitor: MockMonitor

beforeEach(() => {
  vi.stubEnv('DBUS_SESSION_BUS_ADDRESS', 'unix:path=/run/user/1000/bus')
  monitor = new MockMonitor()
  mocks.spawn.mockReset().mockReturnValue(monitor)
})

afterEach(() => {
  vi.unstubAllEnvs()
  monitor.stdout.destroy()
})

describe('startLinuxSessionLockMonitor', () => {
  it('starts a session-bus monitor with fixed sender, path, interface and member rules', () => {
    const stop = startLinuxSessionLockMonitor(vi.fn())
    const rules = [
      ['org.freedesktop.ScreenSaver', '/ScreenSaver'],
      ['org.freedesktop.ScreenSaver', '/org/freedesktop/ScreenSaver'],
      ['org.gnome.ScreenSaver', '/org/gnome/ScreenSaver'],
      ['org.cinnamon.ScreenSaver', '/org/cinnamon/ScreenSaver'],
      ['org.mate.ScreenSaver', '/org/mate/ScreenSaver'],
      ['org.xfce.ScreenSaver', '/org/xfce/ScreenSaver']
    ].map(
      ([name, path]) =>
        `type='signal',sender='${name}',path='${path}',interface='${name}',member='ActiveChanged'`
    )
    expect(mocks.spawn).toHaveBeenCalledExactlyOnceWith(
      'dbus-monitor',
      ['--session', '--monitor', ...rules],
      { shell: false, stdio: ['ignore', 'pipe', 'ignore'] }
    )
    stop()
  })

  it('handles split headers and bodies and multiple messages in one chunk', () => {
    const onLock = vi.fn()
    const stop = startLinuxSessionLockMonitor(onLock)
    const gnomeHeader = signalHeader('/org/gnome/ScreenSaver', 'org.gnome.ScreenSaver')

    monitor.stdout.write(freedesktopHeader.slice(0, 37))
    monitor.stdout.write(`${freedesktopHeader.slice(37)}   boolean tr`)
    expect(onLock).not.toHaveBeenCalled()
    monitor.stdout.write(`ue\n${gnomeHeader}   boolean false\n`)
    expect(onLock).toHaveBeenCalledTimes(1)
    monitor.stdout.write(`${gnomeHeader}   boolean true\n${lockSignal}`)
    expect(onLock).toHaveBeenCalledTimes(3)
    stop()
  })

  it('ignores false, unrelated signals and values without a matching header', () => {
    const onLock = vi.fn()
    const stop = startLinuxSessionLockMonitor(onLock)
    const otherMember = signalHeader('/ScreenSaver', 'org.freedesktop.ScreenSaver', 'OtherMember')
    const otherPath = signalHeader('/OtherPath', 'org.freedesktop.ScreenSaver')
    const otherInterface = signalHeader('/ScreenSaver', 'org.example.OtherInterface')
    const addressedSignal = freedesktopHeader.replace('(null destination)', ':1.123')

    monitor.stdout.write(`${freedesktopHeader}   boolean false\n   boolean true\n`)
    monitor.stdout.write(`${freedesktopHeader}   string "true"\n   boolean true\n`)
    for (const header of [otherMember, otherPath, otherInterface, addressedSignal]) {
      monitor.stdout.write(`${header}   boolean true\n`)
    }
    expect(onLock).not.toHaveBeenCalled()
    stop()
  })

  it('discards an oversized line and recovers at the next complete signal', () => {
    const onLock = vi.fn()
    const stop = startLinuxSessionLockMonitor(onLock)

    monitor.stdout.write(freedesktopHeader)
    monitor.stdout.write(' '.repeat(5000))
    monitor.stdout.write('   boolean true\n')
    expect(onLock).not.toHaveBeenCalled()
    monitor.stdout.write(lockSignal)
    expect(onLock).toHaveBeenCalledTimes(1)
    stop()
  })

  it('stops once and ignores late data, even when stopped inside the callback', () => {
    const onLock = vi.fn(() => stop())
    const stop = startLinuxSessionLockMonitor(onLock)

    monitor.stdout.write(lockSignal.repeat(2))
    stop()
    monitor.stdout.emit('data', lockSignal)
    monitor.emit('error', new Error('late child error'))
    monitor.emit('close', null, 'SIGKILL')

    expect(onLock).toHaveBeenCalledTimes(1)
    expect(monitor.kill).toHaveBeenCalledExactlyOnceWith('SIGKILL')
    expect(monitor.stdout.destroyed).toBe(true)
    expect(monitor.stdout.listenerCount('data')).toBe(0)
    expect(monitor.stdout.listenerCount('error')).toBe(0)
    expect(monitor.listenerCount('error')).toBe(0)
    expect(mocks.warn).not.toHaveBeenCalled()
  })

  it('does not spawn without an inherited session bus', () => {
    vi.stubEnv('DBUS_SESSION_BUS_ADDRESS', undefined)
    const onLock = vi.fn()
    startLinuxSessionLockMonitor(onLock)()

    expect(onLock).not.toHaveBeenCalled()
    expect(mocks.spawn).not.toHaveBeenCalled()
    expect(mocks.warn).toHaveBeenCalledExactlyOnceWith(
      'Linux session lock monitor skipped: no session bus address'
    )
  })

  it('handles synchronous spawn failure without logging the exception', () => {
    mocks.spawn.mockImplementation(() => {
      throw new Error('private diagnostic')
    })
    startLinuxSessionLockMonitor(vi.fn())()

    expect(mocks.warn).toHaveBeenCalledExactlyOnceWith('Linux session lock monitor could not start')
  })

  it('handles a missing executable without retrying or signaling a nonexistent child', () => {
    monitor.pid = undefined
    const onLock = vi.fn()
    const stop = startLinuxSessionLockMonitor(onLock)
    monitor.emit('error', Object.assign(new Error('spawn dbus-monitor ENOENT'), { code: 'ENOENT' }))
    monitor.emit('close', -2, null)
    monitor.stdout.emit('data', lockSignal)
    stop()

    expect(monitor.kill).not.toHaveBeenCalled()
    expect(onLock).not.toHaveBeenCalled()
    expect(mocks.spawn).toHaveBeenCalledTimes(1)
    expect(mocks.warn).toHaveBeenCalledExactlyOnceWith(
      'Linux session lock monitor failed: dbus-monitor not found'
    )
  })

  it('handles an asynchronous spawn failure without a stdout pipe', () => {
    const failedMonitor = Object.assign(new EventEmitter(), { stdout: null })
    mocks.spawn.mockReturnValue(failedMonitor)
    const stop = startLinuxSessionLockMonitor(vi.fn())
    failedMonitor.emit('error', Object.assign(new Error('private diagnostic'), { code: 'EMFILE' }))
    failedMonitor.emit('close', -1, null)
    stop()

    expect(failedMonitor.listenerCount('error')).toBe(0)
    expect(mocks.warn).toHaveBeenCalledExactlyOnceWith('Linux session lock monitor failed')
  })

  it('stops the child after a stdout error without logging the exception', () => {
    const onLock = vi.fn()
    const stop = startLinuxSessionLockMonitor(onLock)
    monitor.stdout.emit('error', new Error('private diagnostic'))
    monitor.stdout.emit('data', lockSignal)
    monitor.emit('close', null, 'SIGKILL')
    stop()

    expect(monitor.kill).toHaveBeenCalledExactlyOnceWith('SIGKILL')
    expect(onLock).not.toHaveBeenCalled()
    expect(mocks.warn).toHaveBeenCalledExactlyOnceWith('Linux session lock monitor failed')
  })

  it('ceases monitoring after an unexpected exit without retrying', () => {
    const onLock = vi.fn()
    const stop = startLinuxSessionLockMonitor(onLock)
    monitor.stdout.write(freedesktopHeader)
    monitor.stdout.destroy()
    monitor.exitCode = 1
    monitor.emit('close', 1, null)
    monitor.stdout.emit('data', '   boolean true\n')
    stop()

    expect(onLock).not.toHaveBeenCalled()
    expect(monitor.kill).not.toHaveBeenCalled()
    expect(mocks.spawn).toHaveBeenCalledTimes(1)
    expect(mocks.warn).toHaveBeenCalledExactlyOnceWith('Linux session lock monitor exited')
  })
})
