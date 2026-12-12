/**
 * Managed music storage root and relocation between roots.
 *
 * Implements the migration protocol: verify the source, copy and verify every file, hand
 * the new paths to the database commit, and only then clean up the originals in `move`
 * mode. Each step is guarded so an interrupted migration leaves either the original or a
 * verified copy in place, and a disconnected root is reported as unavailable rather than
 * silently recreated.
 */
import { constants } from 'node:fs'
import fs from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, parse, resolve } from 'node:path'
import type { MusicMigrationProgress, MusicMigrationResult } from '../../common/music'
import { AppError } from '../errors'
import {
  inspectMusicFile,
  recheckMusicFile,
  relocateMusicFile,
  removeMovedMusicFile,
  removeOwnedMusicFile,
  verifyWritableMusicDirectory,
  type CreatedMusicFile,
  type MusicRelocation
} from './storage-files'
import {
  MUSIC_AREAS,
  checkMusicFilesystem,
  createOwnedMusicRoot,
  hasMusicNamespaceAncestor,
  inspectMusicArea,
  inspectMusicDirectory,
  localMusicPath,
  musicContainsPath,
  musicStorageInvalid,
  musicStorageUnavailable,
  protectedMusicPaths,
  readOwnedMusicRoot,
  recheckMusicDirectory,
  recheckOwnedMusicRoot,
  sameMusicIdentity,
  sameMusicPath,
  type MusicArea,
  type MusicDirectory,
  type MusicStorageScope,
  type OwnedMusicRoot
} from './storage-paths'

interface MusicStorageOptions {
  userData: string
  isPackaged: boolean
  appPath: string
  installPath: string
  appData: string
}

interface MusicMigrationOptions {
  guard?: () => void
  onProgress?: (progress: MusicMigrationProgress) => void
}

interface ManagedMusicRoot {
  root: OwnedMusicRoot
  areas: Record<MusicArea, MusicDirectory>
}

type MusicEntries = Record<MusicArea, string[]>
type MusicIssueStage = MusicMigrationResult['issues'][number]['stage']
const MIGRATION_CODES = new Set([
  'MUSIC_FILE_MISSING',
  'MUSIC_FILE_INVALID',
  'MUSIC_STORAGE_UNAVAILABLE',
  'MUSIC_MIGRATION_CANCELLED',
  'MUSIC_MIGRATION_CONFLICT',
  'MUSIC_MIGRATION_FILE_CHANGED',
  'MUSIC_MIGRATION_VERIFY_FAILED'
])

export async function verifyMusicArea(root: string, area: MusicArea): Promise<string> {
  try {
    return (await inspectMusicArea(await readOwnedMusicRoot(localMusicPath(root)), area)).path
  } catch {
    throw musicStorageUnavailable()
  }
}

export async function verifiedMusicPath(
  root: string,
  filePath: string,
  area: MusicArea
): Promise<string> {
  try {
    const directory = await inspectMusicArea(await readOwnedMusicRoot(localMusicPath(root)), area)
    return (await inspectMusicFile(directory, filePath)).path
  } catch (error) {
    if (
      error instanceof AppError &&
      ['MUSIC_FILE_MISSING', 'MUSIC_FILE_INVALID'].includes(error.code)
    ) {
      throw error
    }
    throw musicStorageUnavailable()
  }
}

export class MusicStorage {
  readonly defaultRoot: string
  private readonly scope: MusicStorageScope
  private readonly protectedLocations: string[]
  private migrating = false

  constructor(options: MusicStorageOptions) {
    // An unsupported profile path is reported by initialize/validateRoot, not a constructor
    // exception that prevents unrelated parts of the app from starting.
    const profile = resolve(options.userData)
    this.defaultRoot = join(profile, 'music')
    this.scope = {
      profile,
      defaultRoot: this.defaultRoot,
      namespace: options.isPackaged ? 'mutsumi-music' : 'mutsumi-music-dev'
    }
    this.protectedLocations = [
      ...[options.appPath, options.installPath]
        .filter((path) => isAbsolute(path))
        .map((path) => resolve(path)),
      join(resolve(options.appData), options.isPackaged ? 'mutsumi-dev' : 'mutsumi')
    ]
  }

  async initialize(): Promise<void> {
    const root = localMusicPath(this.defaultRoot)
    await this.assertAllowedLocation(this.scope.profile, false)
    await this.assertAllowedLocation(root, true)
    await this.prepareRoot(root, true)
  }

  /** Validate the saved root without recreating missing directories on a disconnected drive. */
  async validateRoot(root: string): Promise<void> {
    await this.loadRoot(root)
  }

  /** A custom selection grants only the environment-specific child, not the whole parent. */
  async prepareTarget(parent: string | null, currentRoot: string): Promise<string> {
    const selectedParent = parent === null ? this.scope.profile : localMusicPath(parent)
    const target = parent === null ? this.defaultRoot : join(selectedParent, this.scope.namespace)
    this.assertNotNested(localMusicPath(currentRoot), target)
    // Never create a destination over a disconnected source, even for a no-op migration.
    await this.validateRoot(currentRoot)
    if (sameMusicPath(currentRoot, target)) return currentRoot
    await this.assertAllowedLocation(selectedParent, false)
    await this.assertAllowedLocation(target, true)
    await this.prepareRoot(target, parent === null)
    return target
  }

  /** `commit` switches persisted paths after verification and before any source cleanup. */
  async migrate(
    currentRoot: string,
    targetRoot: string,
    mode: 'move' | 'copy',
    commit: (relocations: ReadonlyMap<string, string>) => Promise<void>,
    options: MusicMigrationOptions = {}
  ): Promise<MusicMigrationResult> {
    if (mode !== 'move' && mode !== 'copy') throw musicStorageInvalid()
    const from = localMusicPath(currentRoot)
    const to = localMusicPath(targetRoot)
    this.assertNotNested(from, to)
    if (this.migrating)
      throw new AppError('Music storage is already migrating.', 'MUSIC_STORAGE_BUSY')
    this.migrating = true
    try {
      const source = await this.loadRoot(from)
      const target = sameMusicPath(from, to) ? source : await this.loadRoot(to)
      if (
        source !== target &&
        (sameMusicIdentity(source.root.stat, target.root.stat) ||
          MUSIC_AREAS.some((fromArea) =>
            MUSIC_AREAS.some((toArea) =>
              sameMusicIdentity(source.areas[fromArea].stat, target.areas[toArea].stat)
            )
          ))
      )
        throw musicStorageInvalid()
      return await this.migrateRoots(source, target, mode, commit, options)
    } finally {
      this.migrating = false
    }
  }

  private async assertAllowedLocation(path: string, root: boolean): Promise<void> {
    if (sameMusicPath(path, parse(path).root) || hasMusicNamespaceAncestor(path))
      throw musicStorageInvalid()
    if (
      root &&
      !sameMusicPath(path, this.defaultRoot) &&
      !sameMusicPath(basename(path), this.scope.namespace)
    ) {
      throw musicStorageInvalid()
    }
    const protectedLocations = [...protectedMusicPaths(path), ...this.protectedLocations]
    // A configured installation location may itself be spelled using a symlink.
    const aliases = await Promise.all(
      this.protectedLocations.map((location) => fs.realpath(location).catch(() => null))
    )
    for (const location of [...protectedLocations, ...aliases]) {
      if (
        location &&
        (musicContainsPath(location, path) || (root && musicContainsPath(path, location)))
      ) {
        throw musicStorageInvalid()
      }
    }
    if (!sameMusicPath(path, this.defaultRoot) && musicContainsPath(this.defaultRoot, path)) {
      throw musicStorageInvalid()
    }
  }

  private assertNotNested(current: string, target: string): void {
    if (
      !sameMusicPath(current, target) &&
      (musicContainsPath(current, target) || musicContainsPath(target, current))
    ) {
      throw musicStorageInvalid()
    }
  }

  private async prepareRoot(path: string, createParent: boolean): Promise<void> {
    try {
      const parent = await inspectMusicDirectory(dirname(path), createParent)
      await checkMusicFilesystem(parent)
      await fs.access(parent.path, constants.W_OK)
      const root = await createOwnedMusicRoot(parent, path, this.scope)
      for (const area of MUSIC_AREAS) {
        await verifyWritableMusicDirectory(await inspectMusicArea(root, area, true))
      }
    } catch (error) {
      if (error instanceof AppError && error.code === 'MUSIC_STORAGE_INVALID') throw error
      throw musicStorageUnavailable()
    }
  }

  private async loadRoot(path: string): Promise<ManagedMusicRoot> {
    try {
      const location = localMusicPath(path)
      await this.assertAllowedLocation(dirname(location), false)
      await this.assertAllowedLocation(location, true)
      const root = await readOwnedMusicRoot(location, this.scope)
      const [tracks, cache] = await Promise.all(
        MUSIC_AREAS.map((area) => inspectMusicArea(root, area))
      )
      if (sameMusicIdentity(tracks.stat, cache.stat)) throw musicStorageUnavailable()
      return { root, areas: { tracks, cache } }
    } catch {
      throw musicStorageUnavailable()
    }
  }

  private async listEntries(root: ManagedMusicRoot): Promise<MusicEntries> {
    const [tracks, cache] = await Promise.all(
      MUSIC_AREAS.map(async (area) => {
        const directory = root.areas[area]
        await recheckMusicDirectory(directory)
        const files = await fs.readdir(directory.path)
        await recheckMusicDirectory(directory)
        return files.sort()
      })
    )
    return { tracks, cache }
  }

  private async migrateRoots(
    source: ManagedMusicRoot,
    target: ManagedMusicRoot,
    mode: 'move' | 'copy',
    commit: (relocations: ReadonlyMap<string, string>) => Promise<void>,
    options: MusicMigrationOptions
  ): Promise<MusicMigrationResult> {
    const progress: MusicMigrationProgress = {
      phase: 'copying',
      total: 0,
      copied: 0,
      skipped: 0,
      removed: 0,
      failed: 0
    }
    const issues: MusicMigrationResult['issues'] = []
    const created: CreatedMusicFile[] = []
    const relocations: Array<{ area: MusicArea; file: MusicRelocation }> = []
    const guard = (): void => {
      try {
        options.guard?.()
      } catch {
        throw new AppError('Music storage migration was cancelled.', 'MUSIC_MIGRATION_CANCELLED')
      }
    }
    const publish = (): void => {
      try {
        // A revoked caller should receive no further progress. Observer errors never affect storage.
        guard()
        options.onProgress?.({ ...progress })
      } catch {
        // Progress is advisory.
      }
    }
    const record = (stage: MusicIssueStage, fallback: string, error?: unknown): void => {
      const code =
        error instanceof AppError && MIGRATION_CODES.has(error.code) ? error.code : fallback
      const issue = issues.find((entry) => entry.stage === stage && entry.code === code)
      if (issue) issue.count++
      else issues.push({ stage, code, count: 1 })
      progress.failed++
    }
    const finish = (phase: 'done' | 'failed', root: string): MusicMigrationResult => {
      progress.phase = phase
      publish()
      return { ...progress, root, issues }
    }
    const recheckRoots = async (): Promise<void> => {
      await recheckOwnedMusicRoot(source.root)
      await recheckOwnedMusicRoot(target.root)
    }
    try {
      guard()
      if (source === target) return finish('done', source.root.path)
      const entries = await this.listEntries(source)
      progress.total = entries.tracks.length + entries.cache.length
      publish()
      for (const area of MUSIC_AREAS) {
        guard()
        await recheckRoots()
        await verifyWritableMusicDirectory(target.areas[area])
        // Each area is app-owned and flat. Never descend into or follow an unexpected entry.
        for (const name of entries[area]) {
          guard()
          await recheckRoots()
          const file = await relocateMusicFile(
            source.areas[area],
            target.areas[area],
            name,
            guard,
            (own) => created.push(own)
          )
          relocations.push({ area, file })
          if (file.reused) progress.skipped++
          else progress.copied++
          publish()
        }
      }
      progress.phase = 'committing'
      publish()
      guard()
      await recheckRoots()
      const current = await this.listEntries(source)
      if (
        MUSIC_AREAS.some(
          (area) =>
            current[area].length !== entries[area].length ||
            current[area].some((name, index) => name !== entries[area][index])
        )
      ) {
        throw new AppError(
          'The managed music files changed during migration.',
          'MUSIC_MIGRATION_FILE_CHANGED'
        )
      }
      for (const { area, file } of relocations) {
        guard()
        await recheckMusicFile(source.areas[area], file.source)
        await recheckMusicFile(target.areas[area], file.target)
      }
      guard()
    } catch (error) {
      record('copy', 'MUSIC_MIGRATION_COPY_FAILED', error)
      for (const file of created.reverse()) {
        try {
          await removeOwnedMusicFile(file)
        } catch (rollbackError) {
          record('rollback', 'MUSIC_MIGRATION_ROLLBACK_FAILED', rollbackError)
        }
      }
      return finish('failed', source.root.path)
    }
    try {
      await commit(new Map(relocations.map(({ file }) => [file.source.path, file.target.path])))
    } catch {
      // A rejected promise does not prove the transaction stayed uncommitted. Keep both sides.
      record('commit', 'MUSIC_MIGRATION_COMMIT_UNCERTAIN')
      return finish('failed', source.root.path)
    }
    if (mode === 'move') {
      progress.phase = 'cleaning'
      publish()
      for (const { area, file } of relocations) {
        try {
          guard()
          await recheckRoots()
          await removeMovedMusicFile(source.areas[area], target.areas[area], file, guard)
          progress.removed++
        } catch (error) {
          record('cleanup', 'MUSIC_MIGRATION_CLEANUP_FAILED', error)
          if (error instanceof AppError && error.code === 'MUSIC_MIGRATION_CANCELLED') break
        }
        publish()
      }
    }
    return finish('done', target.root.path)
  }
}
