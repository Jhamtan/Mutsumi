import { app, dialog } from 'electron'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { initDatabase, sequelize } from './database/db'
import { setupLogger } from './logger'
import logger from './logger'
import { PathHelper } from './libs/path'
import { registerIpcHandlers } from './ipc/handlers'
import { initializeMusic } from './music'

/**
 * Bootstraps runtime dependencies in order (logging, directories, database, IPC)
 * and owns graceful shutdown cleanup for the database connection.
 */

/**
 * Orchestrates application startup and shutdown, keeping a single process-wide
 * instance that owns the runtime lifecycle.
 */
export class AppInitializer {
  private static instance: AppInitializer | undefined

  private constructor() {
    // Instances are created only through getInstance().
  }

  /**
   * Returns the process-wide singleton, creating it lazily on first access.
   */
  public static getInstance(): AppInitializer {
    if (!AppInitializer.instance) {
      AppInitializer.instance = new AppInitializer()
    }

    return AppInitializer.instance
  }

  /**
   * Runs startup steps in dependency order. A failure shows a dialog and exits.
   */
  public async initialize(): Promise<void> {
    // Initialize logging
    setupLogger()

    try {
      // Prepare the base environment (e.g. create directories)
      logger.info('Initializing application...')
      this.setupDirectories()

      logger.info('Connecting to database...')
      await initDatabase()
      // Resolve the saved music root and install its protocol handler before exposing music IPC.
      const music = await initializeMusic(sequelize)

      // Register IPC: load all ipcMain.handle/on logic (load per-module)
      logger.info('Registering IPC handlers...')
      registerIpcHandlers(music)

      logger.info('✅ Application initialized successfully.')
    } catch (error) {
      this.handleInitError(error)
    }
  }

  /**
   * Performs shutdown teardown, primarily closing the SQLite connection so its
   * temporary files are released before the process exits.
   */
  public async cleanup(): Promise<void> {
    logger.info('🛑 Application is shutting down...')

    try {
      if (sequelize) {
        logger.info('Closing database connection...')
        await sequelize.close()
        logger.info('✅ Database connection closed.')
      }
    } catch (error) {
      logger.error('❌ Error during cleanup:', error)
      // No need to throw here: the app is exiting anyway, just log it
    } finally {
      logger.info('👋 Bye!')
    }
  }

  private setupDirectories(): void {
    // Writable state always lives under the home directory resolved by
    // PathHelper (userData for an installed build, the isolated dev directory
    // otherwise), never next to the executable. Creating it here makes the
    // location explicit in the log and fails loudly if the folder is not
    // writable, before the database tries to open a file inside it.
    const homeDir = PathHelper.getHomeDir()
    mkdirSync(homeDir, { recursive: true })
    mkdirSync(join(homeDir, 'logs'), { recursive: true })
    logger.info(`Data directory: ${homeDir} (packaged: ${app.isPackaged})`)
  }

  private handleInitError(error: unknown): void {
    logger.error('❌ Fatal Error during initialization:', error)

    dialog.showErrorBox(
      'Application Startup Error',
      `Check logs for details.\n\nError: ${error instanceof Error ? error.message : String(error)}`
    )

    app.exit(1)
  }
}
