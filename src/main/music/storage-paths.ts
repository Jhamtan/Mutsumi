/**
 * Path and filesystem primitives for the managed music storage.
 *
 * A root is only trusted when it carries an ownership marker that binds the namespace to
 * this profile and this exact location, so the application never adopts a folder that
 * merely happens to share its name. Directories are walked component by component without
 * following links, and network or pseudo filesystems are rejected as a music location.
 */
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { constants, type BigIntStats } from 'node:fs'
import fs from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, parse, relative, resolve, sep } from 'node:path'
import { promisify } from 'node:util'
import { AppError } from '../errors'

export const MUSIC_AREAS = ['tracks', 'cache'] as const
export type MusicArea = (typeof MUSIC_AREAS)[number]
export type MusicNamespace = 'mutsumi-music' | 'mutsumi-music-dev'

export interface MusicDirectory {
  path: string
  stat: BigIntStats
}

export interface OwnedMusicRoot extends MusicDirectory {
  marker: BigIntStats
}

export interface MusicStorageScope {
  namespace: MusicNamespace
  profile: string
  defaultRoot: string
}

const MARKER_NAME = '.mutsumi-music-storage.v1'
const MARKER_PATTERN =
  /^Mutsumi music storage v1\n(mutsumi-music(?:-dev)?)\n([a-f0-9]{64})\n([a-f0-9]{64})\n$/
const WIN_RESERVED = /^(?:con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(?:\.|$)/i
const WIN_PROTECTED = [
  'Windows',
  'WINNT',
  'Program Files',
  'Program Files (x86)',
  'ProgramData',
  'System Volume Information',
  '$Recycle.Bin',
  'Recovery',
  'Boot',
  'PerfLogs'
]
const UNIX_PROTECTED = [
  '/bin',
  '/sbin',
  '/lib',
  '/lib32',
  '/lib64',
  '/usr',
  '/etc',
  '/boot',
  '/dev',
  '/proc',
  '/sys',
  '/run',
  '/root',
  '/opt',
  '/snap',
  '/nix',
  '/var/lib',
  '/var/log',
  '/var/run',
  '/var/spool',
  '/var/cache',
  '/Applications',
  '/Library',
  '/System',
  '/Network',
  '/private/etc',
  '/private/var/db',
  '/private/var/root'
]
// Linux reports these filesystem magic numbers rather than mount origins. FUSE can host SSHFS.
const LINUX_NONLOCAL = new Set([
  0x6969, 0xff534d42, 0xfe534d42, 0x517b, 0x73757245, 0x564c, 0x5346414f, 0x6b414653, 0x00c36400,
  0x01021997, 0x65735546
])

export function musicStorageUnavailable(): AppError {
  return new AppError('Music storage is unavailable.', 'MUSIC_STORAGE_UNAVAILABLE')
}

export function musicStorageInvalid(): AppError {
  return new AppError(
    'The selected music storage location is not allowed.',
    'MUSIC_STORAGE_INVALID'
  )
}

export function musicFileInvalid(): AppError {
  return new AppError('The music file is not a managed regular file.', 'MUSIC_FILE_INVALID')
}

export function musicFileMissing(): AppError {
  return new AppError('The music file is missing.', 'MUSIC_FILE_MISSING')
}

export function hasMusicFsCode(error: unknown, code: string): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === code
}

export function musicPathKey(path: string): string {
  if (process.platform === 'win32') return path.toLowerCase()
  if (process.platform === 'darwin') return path.normalize('NFC').toLowerCase()
  return path
}

export function sameMusicPath(a: string, b: string): boolean {
  return musicPathKey(a) === musicPathKey(b)
}

export function musicContainsPath(parent: string, child: string): boolean {
  const root = musicPathKey(parent)
  const target = musicPathKey(child)
  return target === root || target.startsWith(root.endsWith(sep) ? root : `${root}${sep}`)
}

export function localMusicPath(path: string): string {
  if (!isAbsolute(path) || Array.from(path).some((char) => char.charCodeAt(0) < 32)) {
    throw musicStorageInvalid()
  }
  const windows = process.platform === 'win32'
  // Drive-relative, UNC, DOS-device and NTFS alternate-stream paths are not local drive paths.
  if (windows ? !/^[a-z]:[/\\]/i.test(path) : path.startsWith('//')) {
    throw musicStorageInvalid()
  }
  const segments = windows ? path.slice(3).split(/[/\\]/) : path.slice(1).split('/')
  if (
    segments.some(
      (part) =>
        part === '..' ||
        part === '.' ||
        (windows && (/[<>:"|?*]|[ .]$/.test(part) || WIN_RESERVED.test(part)))
    )
  )
    throw musicStorageInvalid()
  return resolve(path)
}

export function isMusicNamespace(name: string): boolean {
  const key = musicPathKey(name)
  return key === 'mutsumi-music' || key === 'mutsumi-music-dev'
}

export function hasMusicNamespaceAncestor(path: string): boolean {
  return relative(parse(path).root, dirname(path)).split(sep).some(isMusicNamespace)
}

export function protectedMusicPaths(path: string): string[] {
  if (process.platform !== 'win32') return UNIX_PROTECTED
  const root = parse(path).root
  const environmental = [
    process.env.SystemRoot,
    process.env.WINDIR,
    process.env.ProgramFiles,
    process.env['ProgramFiles(x86)'],
    process.env.ProgramW6432,
    process.env.ProgramData,
    process.env.ALLUSERSPROFILE
  ]
  return [
    ...WIN_PROTECTED.map((name) => join(root, name)),
    ...environmental.flatMap((value) => (value && isAbsolute(value) ? [resolve(value)] : []))
  ]
}

// Birth time helps distinguish a replacement if the filesystem reuses a device/inode pair.
export function sameMusicIdentity(a: BigIntStats, b: BigIntStats): boolean {
  return a.ino === b.ino && a.dev === b.dev && a.birthtimeNs === b.birthtimeNs
}

export function sameMusicFileState(a: BigIntStats, b: BigIntStats): boolean {
  return (
    sameMusicIdentity(a, b) &&
    a.size === b.size &&
    a.mtimeNs === b.mtimeNs &&
    a.ctimeNs === b.ctimeNs
  )
}

export function isRegularMusicFile(stat: BigIntStats): boolean {
  return stat.isFile() && !stat.isSymbolicLink() && stat.nlink === BigInt(1)
}

export async function musicLstat(path: string): Promise<BigIntStats | null> {
  try {
    return await fs.lstat(path, { bigint: true })
  } catch (error) {
    if (hasMusicFsCode(error, 'ENOENT')) return null
    throw error
  }
}

function isMusicDirectory(stat: BigIntStats | null): stat is BigIntStats {
  return stat !== null && stat.isDirectory() && !stat.isSymbolicLink()
}

async function confirmMusicDirectory(path: string, expected: BigIntStats): Promise<void> {
  const canonical = localMusicPath(await fs.realpath(path))
  const current = await musicLstat(path)
  if (
    !isMusicDirectory(current) ||
    !sameMusicPath(canonical, path) ||
    !sameMusicIdentity(expected, current)
  ) {
    throw musicStorageUnavailable()
  }
}

/** Walk each component without following symlinks or junctions, including above the music root. */
export async function inspectMusicDirectory(path: string, create = false): Promise<MusicDirectory> {
  const root = parse(path).root
  let cursor = root
  let stat = await musicLstat(cursor)
  if (!isMusicDirectory(stat)) throw musicStorageUnavailable()
  for (const part of relative(root, path).split(sep).filter(Boolean)) {
    const child = join(cursor, part)
    let current = await musicLstat(child)
    if (current === null && create) {
      await confirmMusicDirectory(cursor, stat)
      await checkMusicFilesystem({ path: cursor, stat })
      try {
        await fs.mkdir(child, { mode: 0o700 })
      } catch (error) {
        if (!hasMusicFsCode(error, 'EEXIST')) throw error
      }
      current = await musicLstat(child)
    }
    if (!isMusicDirectory(current)) throw musicStorageUnavailable()
    cursor = child
    stat = current
  }
  await confirmMusicDirectory(path, stat)
  return { path, stat }
}

export async function recheckMusicDirectory(directory: MusicDirectory): Promise<void> {
  const current = await inspectMusicDirectory(directory.path)
  if (!sameMusicIdentity(current.stat, directory.stat)) throw musicStorageUnavailable()
}

const runVolumeCheck = promisify(execFile)

export async function checkMusicFilesystem(directory: MusicDirectory): Promise<void> {
  if (process.platform === 'linux') {
    const { type } = await fs.statfs(directory.path)
    if (LINUX_NONLOCAL.has(type >>> 0)) throw musicStorageInvalid()
  } else if (process.platform === 'darwin') {
    // The type number returned by statfs is not a stable ID on macOS. df -l filters remote mounts.
    const result = await runVolumeCheck('/bin/df', ['-l', '-P', directory.path], {
      timeout: 3_000,
      maxBuffer: 16 * 1024
    }).catch(() => null)
    if (!result || result.stdout.trim().split('\n').length < 2) throw musicStorageInvalid()
  }
}

function musicLocationFingerprint(path: string): string {
  return createHash('sha256').update(musicPathKey(path)).digest('hex')
}

function markerText(root: string, scope: MusicStorageScope): string {
  return `Mutsumi music storage v1\n${scope.namespace}\n${musicLocationFingerprint(scope.profile)}\n${musicLocationFingerprint(root)}\n`
}

export async function readOwnedMusicRoot(
  root: string,
  scope?: MusicStorageScope
): Promise<OwnedMusicRoot> {
  const directory = await inspectMusicDirectory(root)
  await checkMusicFilesystem(directory)
  const markerPath = join(root, MARKER_NAME)
  const marker = await musicLstat(markerPath)
  if (!marker || !isRegularMusicFile(marker) || marker.size > BigInt(256)) {
    throw musicStorageUnavailable()
  }
  const handle = await fs.open(
    markerPath,
    constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0)
  )
  try {
    const opened = await handle.stat({ bigint: true })
    if (!isRegularMusicFile(opened) || !sameMusicFileState(marker, opened))
      throw musicStorageUnavailable()
    const bytes = Buffer.alloc(257)
    let length = 0
    while (length < bytes.length) {
      const { bytesRead } = await handle.read(bytes, length, bytes.length - length, length)
      if (!bytesRead) break
      length += bytesRead
    }
    const text = bytes.toString('utf8', 0, length)
    const record = MARKER_PATTERN.exec(text)
    const rootName = basename(root)
    const defaultLocation = sameMusicPath(rootName, 'music')
    // The marker binds the namespace to this exact location. Never adopt foreign contents
    // solely because a folder happens to have a name used by the application.
    if (
      !record ||
      record[0] !== text ||
      BigInt(length) !== marker.size ||
      record[3] !== musicLocationFingerprint(root) ||
      (defaultLocation
        ? record[2] !== musicLocationFingerprint(dirname(root))
        : !sameMusicPath(rootName, record[1])) ||
      hasMusicNamespaceAncestor(root) ||
      (scope &&
        (text !== markerText(root, scope) ||
          (defaultLocation && !sameMusicPath(root, scope.defaultRoot))))
    )
      throw musicStorageUnavailable()
    const current = await musicLstat(markerPath)
    if (!current || !isRegularMusicFile(current) || !sameMusicFileState(marker, current)) {
      throw musicStorageUnavailable()
    }
    await recheckMusicDirectory(directory)
    return { ...directory, marker }
  } finally {
    await handle.close()
  }
}

async function ensureMusicChild(parent: MusicDirectory, name: string): Promise<MusicDirectory> {
  await recheckMusicDirectory(parent)
  const path = join(parent.path, name)
  try {
    await fs.mkdir(path, { mode: 0o700 })
  } catch (error) {
    if (!hasMusicFsCode(error, 'EEXIST')) throw error
  }
  const directory = await inspectMusicDirectory(path)
  await recheckMusicDirectory(parent)
  if (directory.stat.dev !== parent.stat.dev) throw musicStorageUnavailable()
  return directory
}

export async function createOwnedMusicRoot(
  parent: MusicDirectory,
  root: string,
  scope: MusicStorageScope
): Promise<OwnedMusicRoot> {
  const directory = await ensureMusicChild(parent, basename(root))
  await checkMusicFilesystem(directory)
  const markerPath = join(root, MARKER_NAME)
  if (!(await musicLstat(markerPath))) {
    // An interrupted mkdir can leave an empty folder; never stamp an unowned, nonempty one.
    if ((await fs.readdir(root)).length !== 0) throw musicStorageUnavailable()
    await recheckMusicDirectory(directory)
    const marker = await fs.open(markerPath, 'wx', 0o600)
    try {
      await recheckMusicDirectory(directory)
      const contents = await fs.readdir(root)
      if (contents.length !== 1 || contents[0] !== MARKER_NAME) throw musicStorageUnavailable()
      await marker.writeFile(markerText(root, scope), 'utf8')
      await marker.sync()
    } finally {
      await marker.close()
    }
  }
  return readOwnedMusicRoot(root, scope)
}

export async function inspectMusicArea(
  root: OwnedMusicRoot,
  area: MusicArea,
  create = false
): Promise<MusicDirectory> {
  if (!MUSIC_AREAS.includes(area)) throw musicStorageUnavailable()
  await recheckMusicDirectory(root)
  const directory = create
    ? await ensureMusicChild(root, area)
    : await inspectMusicDirectory(join(root.path, area))
  if (directory.stat.dev !== root.stat.dev) throw musicStorageUnavailable()
  await recheckOwnedMusicRoot(root)
  return directory
}

export async function recheckOwnedMusicRoot(root: OwnedMusicRoot): Promise<void> {
  await recheckMusicDirectory(root)
  const current = await musicLstat(join(root.path, MARKER_NAME))
  if (!current || !isRegularMusicFile(current) || !sameMusicFileState(root.marker, current)) {
    throw musicStorageUnavailable()
  }
}
