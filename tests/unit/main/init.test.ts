import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { app, dialog } from 'electron'
import { describe, expect, it, vi } from 'vitest'
import { initDatabase } from '../../../src/main/database/db'
import { registerIpcHandlers } from '../../../src/main/ipc/handlers'
import { initializeMusic } from '../../../src/main/music'
import type { MusicModule } from '../../../src/main/music'

vi.mock('electron', () => ({
  app: { exit: vi.fn(), isPackaged: true, getPath: vi.fn() },
  dialog: { showErrorBox: vi.fn() }
}))
vi.mock('../../../src/main/database/db', () => ({
  initDatabase: vi.fn(),
  sequelize: undefined
}))
vi.mock('../../../src/main/logger', () => ({
  default: { info: vi.fn(), error: vi.fn() },
  setupLogger: vi.fn()
}))
vi.mock('../../../src/main/ipc/handlers', () => ({ registerIpcHandlers: vi.fn() }))
vi.mock('../../../src/main/music', () => ({ initializeMusic: vi.fn() }))

import { AppInitializer } from '../../../src/main/init'

/**
 * Verifies AppInitializer is a singleton. Electron and heavyweight startup
 * dependencies are mocked so importing init does not boot the application.
 */
describe('AppInitializer', () => {
  it('returns the same initializer for every request', () => {
    const first = AppInitializer.getInstance()
    const second = AppInitializer.getInstance()

    expect(second).toBe(first)
  })

  it('prepares the packaged data directory before opening the database', async () => {
    const scratch = mkdtempSync(join(tmpdir(), 'mutsumi-init-test-'))
    const dataDir = join(scratch, 'data')
    try {
      vi.mocked(app.getPath).mockReturnValue(dataDir)
      const music = {} as MusicModule
      vi.mocked(initializeMusic).mockResolvedValueOnce(music)
      vi.mocked(initDatabase).mockImplementationOnce(async () => {
        expect(existsSync(join(dataDir, 'logs'))).toBe(true)
      })

      await AppInitializer.getInstance().initialize()

      expect(app.getPath).toHaveBeenCalledWith('userData')
      // Do not let the renderer call music IPC before its schema and protocol are ready.
      expect(initDatabase).toHaveBeenCalledBefore(vi.mocked(initializeMusic))
      expect(initializeMusic).toHaveBeenCalledBefore(vi.mocked(registerIpcHandlers))
      expect(registerIpcHandlers).toHaveBeenCalledExactlyOnceWith(music)
      expect(dialog.showErrorBox).not.toHaveBeenCalled()
    } finally {
      rmSync(scratch, { recursive: true, force: true })
    }
  })
})
