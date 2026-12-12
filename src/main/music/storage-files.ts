/**
 * Verified file operations inside a managed music area.
 *
 * Every operation walks the directory from the root again, refuses symlinks, hard links and
 * non-regular files, and compares device/inode/birthtime before acting, so a file swapped
 * between two checks is rejected instead of trusted. Relocation copies into an exclusive
 * name, re-reads the destination and compares SHA-256 digests before reporting success.
 */
import { createHash, randomUUID } from 'node:crypto'
import { constants, type BigIntStats } from 'node:fs'
import fs, { type FileHandle } from 'node:fs/promises'
import { dirname, extname, join } from 'node:path'
import { AppError } from '../errors'
import {
  hasMusicFsCode,
  inspectMusicDirectory,
  isRegularMusicFile,
  localMusicPath,
  musicFileInvalid,
  musicFileMissing,
  musicLstat,
  musicStorageUnavailable,
  recheckMusicDirectory,
  sameMusicFileState,
  sameMusicIdentity,
  sameMusicPath,
  type MusicDirectory
} from './storage-paths'

interface MusicFile {
  path: string
  stat: BigIntStats
}

interface MusicFingerprint extends MusicFile {
  digest: string
}

export interface MusicRelocation {
  source: MusicFingerprint
  target: MusicFingerprint
  reused: boolean
}

export interface CreatedMusicFile extends MusicFile {
  directory: MusicDirectory
  // Used for rollback so a user-modified file is not removed merely because its inode is ours.
  state?: BigIntStats
}

const READ_FLAGS = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0)
const EXCLUSIVE_FLAGS =
  constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW ?? 0)
const COPY_CHUNK_BYTES = 1024 * 1024
const MAX_NAME_ATTEMPTS = 16

function fileChanged(): AppError {
  return new AppError(
    'A managed music file changed during migration.',
    'MUSIC_MIGRATION_FILE_CHANGED'
  )
}

export async function inspectMusicFile(
  directory: MusicDirectory,
  filePath: string
): Promise<MusicFile> {
  let path: string
  try {
    path = localMusicPath(filePath)
  } catch {
    throw musicFileInvalid()
  }
  const parentPath = dirname(path)
  if (!sameMusicPath(parentPath, directory.path) || sameMusicPath(path, directory.path)) {
    throw musicFileInvalid()
  }
  await recheckMusicDirectory(directory)
  if (parentPath !== directory.path) {
    // Verify the actual directory too; Windows and macOS may have case-sensitive volumes.
    const parent = await inspectMusicDirectory(parentPath).catch(() => null)
    if (!parent || !sameMusicIdentity(parent.stat, directory.stat)) throw musicFileInvalid()
  }
  const before = await musicLstat(path)
  if (!before) throw musicFileMissing()
  if (!isRegularMusicFile(before) || before.dev !== directory.stat.dev) throw musicFileInvalid()
  let canonical: string
  try {
    canonical = await fs.realpath(path)
  } catch (error) {
    if (hasMusicFsCode(error, 'ENOENT')) throw musicFileMissing()
    throw error
  }
  if (!sameMusicPath(canonical, path)) throw musicFileInvalid()
  await recheckMusicDirectory(directory)
  const after = await musicLstat(path)
  if (!after) throw musicFileMissing()
  if (!isRegularMusicFile(after) || !sameMusicFileState(before, after)) throw musicFileInvalid()
  return { path, stat: after }
}

async function readMusicFingerprint(
  directory: MusicDirectory,
  file: MusicFile,
  guard: () => void,
  output?: FileHandle
): Promise<MusicFingerprint> {
  await recheckMusicFile(directory, file)
  guard()
  const handle = await fs.open(file.path, READ_FLAGS).catch((error: unknown) => {
    if (hasMusicFsCode(error, 'ENOENT')) throw musicFileMissing()
    if (hasMusicFsCode(error, 'ELOOP')) throw musicFileInvalid()
    throw error
  })
  try {
    const opened = await handle.stat({ bigint: true })
    if (!isRegularMusicFile(opened) || !sameMusicFileState(file.stat, opened)) throw fileChanged()
    const size = Number(opened.size)
    if (!Number.isSafeInteger(size) || size < 0) throw musicFileInvalid()
    const hash = createHash('sha256')
    const buffer = Buffer.allocUnsafe(Math.min(size, COPY_CHUNK_BYTES))
    let position = 0
    while (position < size) {
      guard()
      const { bytesRead } = await handle.read(
        buffer,
        0,
        Math.min(buffer.length, size - position),
        position
      )
      if (bytesRead === 0) throw fileChanged()
      hash.update(buffer.subarray(0, bytesRead))
      if (output) {
        let written = 0
        while (written < bytesRead) {
          guard()
          const { bytesWritten } = await output.write(
            buffer,
            written,
            bytesRead - written,
            position + written
          )
          if (bytesWritten === 0) throw musicStorageUnavailable()
          written += bytesWritten
        }
      }
      position += bytesRead
    }
    guard()
    await recheckMusicFile(directory, file)
    const after = await handle.stat({ bigint: true })
    if (!isRegularMusicFile(after) || !sameMusicFileState(opened, after)) throw fileChanged()
    return { ...file, digest: hash.digest('hex') }
  } finally {
    await handle.close()
  }
}

export async function recheckMusicFile(
  directory: MusicDirectory,
  before: MusicFile
): Promise<void> {
  if (!sameMusicFileState((await inspectMusicFile(directory, before.path)).stat, before.stat)) {
    throw fileChanged()
  }
}

async function openExclusiveMusicFile(path: string): Promise<FileHandle | null> {
  try {
    return await fs.open(path, EXCLUSIVE_FLAGS, 0o600)
  } catch (error) {
    if (hasMusicFsCode(error, 'EEXIST')) return null
    throw error
  }
}

async function reusableMusicFile(
  directory: MusicDirectory,
  path: string
): Promise<MusicFile | null> {
  try {
    return await inspectMusicFile(directory, path)
  } catch (error) {
    if (
      error instanceof AppError &&
      ['MUSIC_FILE_INVALID', 'MUSIC_FILE_MISSING'].includes(error.code)
    ) {
      return null
    }
    throw error
  }
}

export async function relocateMusicFile(
  sourceDir: MusicDirectory,
  targetDir: MusicDirectory,
  name: string,
  guard: () => void,
  onCreate: (file: CreatedMusicFile) => void
): Promise<MusicRelocation> {
  const source = await inspectMusicFile(sourceDir, join(sourceDir.path, name))
  let sourceFingerprint: MusicFingerprint | undefined
  const extension = extname(name)
  for (let attempt = 0; attempt < MAX_NAME_ATTEMPTS; attempt++) {
    guard()
    const candidate = join(
      targetDir.path,
      attempt === 0 ? name : `${randomUUID()}${extension.length <= 32 ? extension : ''}`
    )
    await recheckMusicDirectory(targetDir)
    const output = (await musicLstat(candidate)) ? null : await openExclusiveMusicFile(candidate)
    if (!output) {
      // An entry already exists or a concurrent creator won. Only reuse verified regular files.
      const existing = await reusableMusicFile(targetDir, candidate)
      if (existing && sameMusicIdentity(existing.stat, source.stat)) throw musicFileInvalid()
      if (existing && existing.stat.size === source.stat.size) {
        sourceFingerprint ??= await readMusicFingerprint(sourceDir, source, guard)
        const target = await readMusicFingerprint(targetDir, existing, guard)
        if (sourceFingerprint.digest === target.digest)
          return { source: sourceFingerprint, target, reused: true }
      }
      continue
    }
    let created: CreatedMusicFile | undefined
    try {
      const stat = await output.stat({ bigint: true })
      created = { path: candidate, stat, directory: targetDir }
      onCreate(created)
      await recheckMusicFile(targetDir, created)
      sourceFingerprint = await readMusicFingerprint(sourceDir, source, guard, output)
      await output.sync()
    } finally {
      try {
        if (created) created.state = await output.stat({ bigint: true })
      } finally {
        await output.close()
      }
    }
    const file = await inspectMusicFile(targetDir, candidate)
    if (
      !created.state ||
      !sameMusicIdentity(file.stat, created.stat) ||
      file.stat.size !== created.state.size
    ) {
      throw fileChanged()
    }
    // Read the destination back after flushing it; a completed write alone does not verify it.
    const target = await readMusicFingerprint(targetDir, file, guard)
    if (sourceFingerprint.digest !== target.digest) {
      throw new AppError('A music copy could not be verified.', 'MUSIC_MIGRATION_VERIFY_FAILED')
    }
    created.state = target.stat
    return { source: sourceFingerprint, target, reused: false }
  }
  throw new AppError(
    'Could not reserve a non-conflicting music filename.',
    'MUSIC_MIGRATION_CONFLICT'
  )
}

export async function removeOwnedMusicFile(file: CreatedMusicFile): Promise<void> {
  await recheckMusicDirectory(file.directory)
  const current = await musicLstat(file.path)
  if (!current) return
  if (
    !isRegularMusicFile(current) ||
    !file.state ||
    !sameMusicIdentity(file.stat, current) ||
    !sameMusicFileState(file.state, current)
  ) {
    throw fileChanged()
  }
  await fs.unlink(file.path)
}

export async function verifyWritableMusicDirectory(directory: MusicDirectory): Promise<void> {
  await recheckMusicDirectory(directory)
  const path = join(directory.path, `.mutsumi-write-${randomUUID()}`)
  const handle = await openExclusiveMusicFile(path)
  if (!handle) throw musicStorageUnavailable()
  let stat: BigIntStats
  try {
    stat = await handle.stat({ bigint: true })
  } finally {
    await handle.close()
  }
  await removeOwnedMusicFile({ path, stat, state: stat, directory })
}

export async function removeMovedMusicFile(
  sourceDir: MusicDirectory,
  targetDir: MusicDirectory,
  relocation: MusicRelocation,
  guard: () => void
): Promise<void> {
  // Keep the old copy if the source OR the destination no longer matches what was committed.
  const source = await readMusicFingerprint(sourceDir, relocation.source, guard)
  const target = await readMusicFingerprint(targetDir, relocation.target, guard)
  if (source.digest !== relocation.source.digest || target.digest !== source.digest)
    throw fileChanged()
  await recheckMusicFile(targetDir, target)
  await recheckMusicFile(sourceDir, source)
  guard()
  await fs.unlink(source.path)
}
