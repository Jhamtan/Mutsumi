import { writeFileSync } from 'node:fs'
import fs from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, isAbsolute, join, parse } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MusicMigrationProgress } from '../../../src/common/music'
import { AppError } from '../../../src/main/errors'
import { MusicStorage, verifiedMusicPath, verifyMusicArea } from '../../../src/main/music/storage'

let workspace: string
let appData: string
let chosenParent: string

function setup(isPackaged = true, profile = isPackaged ? 'mutsumi' : 'mutsumi-dev') {
  return new MusicStorage({
    userData: join(appData, profile),
    isPackaged,
    appPath: join(workspace, 'installation', 'resources', 'app.asar'),
    installPath: join(workspace, 'installation'),
    appData
  })
}

async function locations() {
  const storage = setup()
  await storage.initialize()
  const from = storage.defaultRoot
  const to = await storage.prepareTarget(chosenParent, from)
  return { storage, from, to }
}

async function put(root: string, area: 'tracks' | 'cache', name: string, content: string) {
  const path = join(root, area, name)
  await fs.writeFile(path, content)
  return path
}

// Junctions exercise Windows directory indirection without requiring symlink privileges.
async function directoryLink(path: string, target: string) {
  await fs.symlink(target, path, process.platform === 'win32' ? 'junction' : 'dir')
}

beforeEach(async () => {
  workspace = await fs.mkdtemp(join(await fs.realpath(tmpdir()), 'mutsumi-music-test-'))
  appData = join(workspace, 'appData')
  chosenParent = join(workspace, 'custom')
  await fs.mkdir(chosenParent)
})

afterEach(async () => {
  await fs.rm(workspace, { recursive: true, force: true, maxRetries: 3 })
})

describe('MusicStorage roots', () => {
  it('initializes only its profile and gives dev and packaged runs distinct roots in one parent', async () => {
    const production = setup()
    const development = setup(false)
    await production.initialize()
    await development.initialize()
    expect(production.defaultRoot).toBe(join(appData, 'mutsumi', 'music'))
    expect(development.defaultRoot).toBe(join(appData, 'mutsumi-dev', 'music'))
    await expect(verifyMusicArea(production.defaultRoot, 'tracks')).resolves.toBe(
      join(production.defaultRoot, 'tracks')
    )
    const prod = await production.prepareTarget(chosenParent, production.defaultRoot)
    const dev = await development.prepareTarget(chosenParent, development.defaultRoot)
    expect(prod).toBe(join(chosenParent, 'mutsumi-music'))
    expect(dev).toBe(join(chosenParent, 'mutsumi-music-dev'))
    await expect(setup().validateRoot(prod)).resolves.toBeUndefined()
    await expect(setup(false).validateRoot(dev)).resolves.toBeUndefined()
    await expect(setup(true, 'another-profile').validateRoot(prod)).rejects.toMatchObject({
      code: 'MUSIC_STORAGE_UNAVAILABLE'
    })
    await expect(production.validateRoot(dev)).rejects.toMatchObject({
      code: 'MUSIC_STORAGE_UNAVAILABLE'
    })
    await expect(development.validateRoot(production.defaultRoot)).rejects.toMatchObject({
      code: 'MUSIC_STORAGE_UNAVAILABLE'
    })
    await expect(production.prepareTarget(null, prod)).resolves.toBe(production.defaultRoot)
    await expect(development.prepareTarget(join(appData, 'mutsumi'), dev)).rejects.toMatchObject({
      code: 'MUSIC_STORAGE_INVALID'
    })
    await expect(
      production.prepareTarget(join(appData, 'mutsumi-dev'), prod)
    ).rejects.toMatchObject({ code: 'MUSIC_STORAGE_INVALID' })
  })

  it('rejects relative, remote, filesystem-root, installation, system and nested selections', async () => {
    const { storage, from, to } = await locations()
    const install = join(workspace, 'installation')
    await fs.mkdir(install)
    const pathRoot = parse(workspace).root
    const system = process.platform === 'win32' ? join(pathRoot, 'Windows', 'Temp') : '/etc'
    const remote = process.platform === 'win32' ? '\\\\remote-host\\share' : '//remote-host/share'
    for (const parent of [
      'relative/folder',
      remote,
      pathRoot,
      install,
      system,
      join(from, 'tracks'),
      to
    ]) {
      await expect(storage.prepareTarget(parent, from)).rejects.toMatchObject({
        code: 'MUSIC_STORAGE_INVALID'
      })
    }
    await expect(storage.prepareTarget(join(chosenParent, 'missing'), from)).rejects.toMatchObject({
      code: 'MUSIC_STORAGE_UNAVAILABLE'
    })
  })

  it('does not adopt an unmarked nonempty namespace or a marker copied from another location', async () => {
    const { storage, from, to } = await locations()
    const parent = join(workspace, 'foreign')
    const root = join(parent, 'mutsumi-music')
    await fs.mkdir(root, { recursive: true })
    const unrelated = join(root, 'private-data')
    await fs.writeFile(unrelated, 'keep')
    await expect(storage.prepareTarget(parent, from)).rejects.toMatchObject({
      code: 'MUSIC_STORAGE_UNAVAILABLE'
    })
    expect(await fs.readdir(root)).toEqual(['private-data'])
    expect(await fs.readFile(unrelated, 'utf8')).toBe('keep')
    const copied = join(workspace, 'copied', 'mutsumi-music')
    await fs.mkdir(dirname(copied))
    await fs.cp(to, copied, { recursive: true })
    await expect(storage.validateRoot(copied)).rejects.toMatchObject({
      code: 'MUSIC_STORAGE_UNAVAILABLE'
    })
    await expect(verifyMusicArea(copied, 'cache')).rejects.toMatchObject({
      code: 'MUSIC_STORAGE_UNAVAILABLE'
    })
  })

  it('does not recreate a missing saved root or area during validation', async () => {
    const { storage, to } = await locations()
    await fs.rmdir(join(to, 'cache'))
    await expect(storage.validateRoot(to)).rejects.toMatchObject({
      code: 'MUSIC_STORAGE_UNAVAILABLE'
    })
    await expect(fs.stat(join(to, 'cache'))).rejects.toMatchObject({ code: 'ENOENT' })
    await fs.rename(to, join(workspace, 'disconnected'))
    await expect(storage.validateRoot(to)).rejects.toMatchObject({
      code: 'MUSIC_STORAGE_UNAVAILABLE'
    })
    await expect(storage.prepareTarget(chosenParent, to)).rejects.toMatchObject({
      code: 'MUSIC_STORAGE_UNAVAILABLE'
    })
    await expect(fs.stat(to)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('rejects symlinked parents, roots and areas without writing to their targets', async () => {
    const { storage, from, to } = await locations()
    const outside = join(workspace, 'outside')
    await fs.mkdir(outside)
    const symlinkedParent = join(workspace, 'parent-link')
    await directoryLink(symlinkedParent, outside)
    await expect(storage.prepareTarget(symlinkedParent, from)).rejects.toMatchObject({
      code: 'MUSIC_STORAGE_UNAVAILABLE'
    })
    const altParent = join(workspace, 'alt')
    await fs.mkdir(altParent)
    const symlinkedRoot = join(altParent, 'mutsumi-music')
    await directoryLink(symlinkedRoot, outside)
    await expect(storage.prepareTarget(altParent, from)).rejects.toMatchObject({
      code: 'MUSIC_STORAGE_UNAVAILABLE'
    })
    await expect(verifyMusicArea(symlinkedRoot, 'tracks')).rejects.toMatchObject({
      code: 'MUSIC_STORAGE_UNAVAILABLE'
    })
    const symlinkedArea = join(to, 'tracks')
    await fs.rmdir(symlinkedArea)
    await directoryLink(symlinkedArea, outside)
    await expect(storage.validateRoot(to)).rejects.toMatchObject({
      code: 'MUSIC_STORAGE_UNAVAILABLE'
    })
    await expect(verifyMusicArea(to, 'tracks')).rejects.toMatchObject({
      code: 'MUSIC_STORAGE_UNAVAILABLE'
    })
    expect(await fs.readdir(outside)).toEqual([])
  })

  it('verifies only direct regular files in the requested owned area and distinguishes missing files', async () => {
    const { from } = await locations()
    const file = await put(from, 'tracks', 'managed.mp3', 'track')
    await expect(verifiedMusicPath(from, file, 'tracks')).resolves.toBe(file)
    await expect(verifiedMusicPath(from, file, 'cache')).rejects.toMatchObject({
      code: 'MUSIC_FILE_INVALID'
    })
    await expect(verifiedMusicPath(from, 'managed.mp3', 'tracks')).rejects.toMatchObject({
      code: 'MUSIC_FILE_INVALID'
    })
    await expect(
      verifiedMusicPath(from, join(from, 'tracks', 'missing.mp3'), 'tracks')
    ).rejects.toMatchObject({ code: 'MUSIC_FILE_MISSING' })
    const outside = join(workspace, 'outside-private.mp3')
    await fs.writeFile(outside, 'keep')
    const hardLink = join(from, 'tracks', 'hard-link.mp3')
    await fs.link(outside, hardLink)
    const directory = join(from, 'tracks', 'directory.mp3')
    await fs.mkdir(directory)
    const nested = join(directory, 'song.mp3')
    await fs.writeFile(nested, 'unmanaged')
    for (const invalid of [outside, hardLink, directory, nested]) {
      await expect(verifiedMusicPath(from, invalid, 'tracks')).rejects.toMatchObject({
        code: 'MUSIC_FILE_INVALID'
      })
    }
  })
})

describe('MusicStorage migration', () => {
  it.each(['copy', 'move'] as const)(
    'migrates tracks and cache in %s mode and only cleans up after commit',
    async (mode) => {
      const { storage, from, to } = await locations()
      const song = await put(from, 'tracks', 'a.mp3', 'abc')
      const cache = await put(from, 'cache', 'b.m4a', 'cba')
      const outside = join(from, 'unmanaged')
      await fs.writeFile(outside, 'not migrated')
      const observed: MusicMigrationProgress[] = []
      const commit = vi.fn(async (paths: ReadonlyMap<string, string>) => {
        expect([...paths]).toEqual([
          [song, join(to, 'tracks', 'a.mp3')],
          [cache, join(to, 'cache', 'b.m4a')]
        ])
        expect([...paths].flat().every(isAbsolute)).toBe(true)
        expect(await fs.readFile(paths.get(song)!, 'utf8')).toBe('abc')
        expect(await fs.readFile(paths.get(cache)!, 'utf8')).toBe('cba')
        expect(await fs.readFile(song, 'utf8')).toBe('abc')
        expect(await fs.readFile(cache, 'utf8')).toBe('cba')
      })
      const result = await storage.migrate(from, to, mode, commit, {
        onProgress: (event) => observed.push(event)
      })
      expect(commit).toHaveBeenCalledOnce()
      expect(result).toEqual({
        phase: 'done',
        total: 2,
        copied: 2,
        skipped: 0,
        removed: mode === 'move' ? 2 : 0,
        failed: 0,
        root: to,
        issues: []
      })
      expect([...new Set(observed.map(({ phase }) => phase))]).toEqual(
        mode === 'move'
          ? ['copying', 'committing', 'cleaning', 'done']
          : ['copying', 'committing', 'done']
      )
      expect(await fs.readFile(outside, 'utf8')).toBe('not migrated')
      await expect(fs.stat(join(to, 'unmanaged'))).rejects.toMatchObject({ code: 'ENOENT' })
      expect(await fs.readdir(join(from, 'tracks'))).toEqual(mode === 'move' ? [] : ['a.mp3'])
      expect(await fs.readdir(join(from, 'cache'))).toEqual(mode === 'move' ? [] : ['b.m4a'])
    }
  )

  it('reuses byte-identical files and keeps a different file with the colliding name', async () => {
    const { storage, from, to } = await locations()
    const same = await put(from, 'tracks', 'same.mp3', 'same')
    const different = await put(from, 'cache', 'conflict.m4a', 'mine')
    const reuse = await put(to, 'tracks', 'same.mp3', 'same')
    const collision = await put(to, 'cache', 'conflict.m4a', 'peer')
    const commit = vi.fn(async (paths: ReadonlyMap<string, string>) => {
      expect(paths.get(same)).toBe(reuse)
      expect(paths.get(different)).not.toBe(collision)
      expect(dirname(paths.get(different)!)).toBe(join(to, 'cache'))
      expect(await fs.readFile(paths.get(different)!, 'utf8')).toBe('mine')
    })
    await expect(storage.migrate(from, to, 'move', commit)).resolves.toMatchObject({
      phase: 'done',
      copied: 1,
      skipped: 1,
      removed: 2,
      issues: []
    })
    expect(await fs.readFile(collision, 'utf8')).toBe('peer')
    expect(commit).toHaveBeenCalledOnce()
  })

  it('does not follow a destination collision that is a link', async () => {
    const { storage, from, to } = await locations()
    const old = await put(from, 'tracks', 'song.mp3', 'track')
    const outside = join(workspace, 'outside')
    await fs.mkdir(outside)
    const link = join(to, 'tracks', 'song.mp3')
    await directoryLink(link, outside)
    const commit = vi.fn(async (paths: ReadonlyMap<string, string>) => {
      expect(paths.get(old)).not.toBe(link)
      expect(await fs.readFile(paths.get(old)!, 'utf8')).toBe('track')
    })
    await expect(storage.migrate(from, to, 'copy', commit)).resolves.toMatchObject({
      phase: 'done',
      copied: 1,
      skipped: 0
    })
    expect((await fs.lstat(link)).isSymbolicLink()).toBe(true)
    expect(await fs.readdir(outside)).toEqual([])
  })

  it('rolls back only newly created copies after a linked source entry stops migration', async () => {
    const { storage, from, to } = await locations()
    const reusedName = '01-existing.mp3'
    const copiedName = '02-private-original.mp3'
    await put(from, 'tracks', reusedName, 'existing')
    await put(to, 'tracks', reusedName, 'existing')
    await put(from, 'tracks', copiedName, 'original')
    const external = join(workspace, 'external')
    await fs.mkdir(external)
    await fs.writeFile(join(external, 'private.bin'), 'don’t follow')
    await directoryLink(join(from, 'tracks', '03-private-link.mp3'), external)
    const commit = vi.fn()
    const result = await storage.migrate(from, to, 'move', commit)
    expect(commit).not.toHaveBeenCalled()
    expect(result).toMatchObject({
      phase: 'failed',
      root: from,
      total: 3,
      copied: 1,
      skipped: 1,
      removed: 0,
      issues: [{ stage: 'copy', code: 'MUSIC_FILE_INVALID', count: 1 }]
    })
    expect(JSON.stringify(result)).not.toContain('private')
    expect(await fs.readdir(join(to, 'tracks'))).toEqual([reusedName])
    expect(await fs.readFile(join(from, 'tracks', copiedName), 'utf8')).toBe('original')
    expect(await fs.readdir(external)).toEqual(['private.bin'])
  })

  it('does not roll back a destination file that changed on disk and reports that failure', async () => {
    const { storage, from, to } = await locations()
    await put(from, 'tracks', 'song.mp3', 'first')
    const target = join(to, 'tracks', 'song.mp3')
    const commit = vi.fn()
    const result = await storage.migrate(from, to, 'copy', commit, {
      onProgress: ({ phase }) => {
        if (phase === 'committing') writeFileSync(target, 'replacement')
      }
    })
    expect(commit).not.toHaveBeenCalled()
    expect(result).toMatchObject({
      phase: 'failed',
      root: from,
      failed: 2,
      issues: [
        { stage: 'copy', code: 'MUSIC_MIGRATION_FILE_CHANGED', count: 1 },
        { stage: 'rollback', code: 'MUSIC_MIGRATION_FILE_CHANGED', count: 1 }
      ]
    })
    expect(await fs.readFile(target, 'utf8')).toBe('replacement')
  })

  it('keeps verified destination copies and sources when the callback may have committed', async () => {
    const { storage, from, to } = await locations()
    const old = await put(from, 'tracks', 'private-filename.mp3', 'track')
    let configuredRoot = from
    const result = await storage.migrate(from, to, 'move', async (paths) => {
      expect(await fs.readFile(paths.get(old)!, 'utf8')).toBe('track')
      configuredRoot = to
      throw new Error(`Transaction response failed for ${old}`)
    })
    expect(configuredRoot).toBe(to)
    expect(result).toMatchObject({
      phase: 'failed',
      root: from,
      copied: 1,
      removed: 0,
      issues: [{ stage: 'commit', code: 'MUSIC_MIGRATION_COMMIT_UNCERTAIN', count: 1 }]
    })
    expect(JSON.stringify(result)).not.toContain('private-filename')
    expect(await fs.readFile(old, 'utf8')).toBe('track')
    expect(await fs.readFile(join(to, 'tracks', 'private-filename.mp3'), 'utf8')).toBe('track')
  })

  it('keeps sources that changed or lost their verified destination after commit', async () => {
    const { storage, from, to } = await locations()
    const changedSource = await put(from, 'tracks', 'changed-source.mp3', 'old')
    const changedDest = await put(from, 'tracks', 'changed-dest.mp3', 'best copy')
    const intact = await put(from, 'cache', 'ok.m4a', 'ok')
    const result = await storage.migrate(from, to, 'move', async (paths) => {
      await fs.writeFile(changedSource, 'new')
      await fs.unlink(paths.get(changedDest)!)
    })
    expect(result).toMatchObject({ phase: 'done', root: to, removed: 1, failed: 2 })
    expect(result.issues).toEqual(
      expect.arrayContaining([
        { stage: 'cleanup', code: 'MUSIC_MIGRATION_FILE_CHANGED', count: 1 },
        { stage: 'cleanup', code: 'MUSIC_FILE_MISSING', count: 1 }
      ])
    )
    expect(await fs.readFile(changedSource, 'utf8')).toBe('new')
    expect(await fs.readFile(changedDest, 'utf8')).toBe('best copy')
    await expect(fs.stat(intact)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('cancels before commit and rolls back without publishing to the revoked caller', async () => {
    const { storage, from, to } = await locations()
    const file = await put(from, 'tracks', 'private.mp3', 'track')
    let revoked = false
    const observer = vi.fn(({ copied }: MusicMigrationProgress) => {
      if (copied) revoked = true
    })
    const commit = vi.fn()
    const result = await storage.migrate(from, to, 'move', commit, {
      guard: () => {
        if (revoked) throw new AppError('Cancelled', 'OPERATION_CANCELLED')
      },
      onProgress: observer
    })
    expect(commit).not.toHaveBeenCalled()
    expect(result).toMatchObject({
      phase: 'failed',
      root: from,
      issues: [{ stage: 'copy', code: 'MUSIC_MIGRATION_CANCELLED', count: 1 }]
    })
    expect(observer.mock.calls.map(([event]) => event.phase)).toEqual(['copying', 'copying'])
    expect(await fs.readdir(join(to, 'tracks'))).toEqual([])
    expect(await fs.readFile(file, 'utf8')).toBe('track')
  })

  it('treats migration to the same root as a no-op', async () => {
    const { storage, from } = await locations()
    const file = await put(from, 'tracks', 'song.mp3', 'track')
    const commit = vi.fn()
    await expect(storage.migrate(from, from, 'move', commit)).resolves.toMatchObject({
      phase: 'done',
      root: from,
      total: 0
    })
    expect(commit).not.toHaveBeenCalled()
    expect(await fs.readFile(file, 'utf8')).toBe('track')
  })
})
