/**
 * IPC handlers for window behavior: reading and updating the persisted close
 * preference, resolving the renderer close dialog's choice, and restoring the
 * default window geometry.
 */
import { ipcMain } from 'electron'
import { z } from 'zod'
import { handleWithValidation } from '../validator'
import { getCloseBehavior, setCloseAction, resolveClose } from '../../window/window-control'
import { resetWindowSize } from '../../window/window-state'

const CloseActionSchema = z.enum(['tray', 'quit'])

/** Registers the window-control IPC channels. Call once during app startup. */
export function registerWindowHandlers(): void {
  ipcMain.handle(
    'window:get-close-behavior',
    handleWithValidation(z.undefined(), async () => getCloseBehavior())
  )

  ipcMain.handle(
    'window:set-close-behavior',
    handleWithValidation(z.object({ action: CloseActionSchema }).strict(), async ({ action }) => {
      setCloseAction(action)
      return null
    })
  )

  ipcMain.handle(
    'window:resolve-close',
    handleWithValidation(
      z.object({ action: CloseActionSchema, remember: z.boolean() }).strict(),
      async ({ action, remember }) => {
        resolveClose(action, remember)
        return null
      }
    )
  )

  ipcMain.handle(
    'window:reset-size',
    handleWithValidation(z.undefined(), async () => {
      await resetWindowSize()
      return null
    })
  )
}
