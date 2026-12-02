import { is } from '@electron-toolkit/utils'
import { app } from 'electron'

/**
 * App-local filesystem path resolution.
 */

/**
 * Resolves the single base directory for everything the app writes: the SQLite
 * database, electron-log output and the electron-store JSON files.
 *
 * A packaged build always resolves to `app.getPath('userData')`
 * (`%APPDATA%\mutsumi` on Windows). That location is per-user and completely
 * independent of the directory chosen in the installer, so a custom install path,
 * a per-machine install or a reinstall never moves or drops the user's diaries,
 * photos and settings.
 *
 * An unpackaged run resolves to the repository instead, which keeps the debugging
 * database next to the sources; it additionally redirects `userData` to
 * `mutsumi-dev` (see `src/main/index.ts`) so development state cannot leak into
 * the installed application.
 *
 * Only read-only assets are addressed through `__dirname` / `process.resourcesPath`.
 */
export class PathHelper {
  /**
   * Returns the base directory for app data such as logs and the database.
   */
  static getHomeDir(): string {
    if (is.dev) return process.cwd()
    else return app.getPath('userData')
  }
}
