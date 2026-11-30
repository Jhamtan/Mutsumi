/**
 * Notebook lifecycle service: creates a notebook with a wrapped data key and
 * unlocks it back to a plaintext data key, zeroing keys on any failure.
 */
import { randomUUID } from 'node:crypto'
import type { NotebookSummaryDTO } from '@common/diary'
import type { Transaction } from 'sequelize'
import { AppError } from '../errors'
import {
  createDataKey,
  unwrapDataKey,
  wrapDataKey,
  type NotebookKeyEnvelope
} from '../crypto/notebook-crypto'
import type { Notebook } from '../database/models/notebook.model'
import NotebookRepository from '../database/repositories/NotebookRepository'
import DiaryRepository from '../database/repositories/DiaryRepository'
import DiaryImageRepository from '../database/repositories/DiaryImageRepository'
import { registerTransactionGuard } from '../database/transaction'

/** Manages notebook persistence, key wrapping, and ownership checks. */
export class NotebookService {
  constructor(
    private readonly notebooks = new NotebookRepository(),
    private readonly diaries = new DiaryRepository(),
    private readonly images = new DiaryImageRepository()
  ) {}

  /**
   * Creates a notebook and wraps a freshly generated data key under the user's
   * password (via scrypt). The plaintext data key is returned for use this
   * session and is zeroed if persistence fails.
   */
  async create(
    userId: number,
    name: string,
    password: string,
    guard?: () => void
  ): Promise<{ dto: NotebookSummaryDTO; dataKey: Buffer }> {
    guard?.()
    const uuid = randomUUID()
    const dataKey = createDataKey()
    try {
      guard?.()
      const envelope = await wrapDataKey(password, uuid, dataKey)
      guard?.()
      const notebook = await this.notebooks.transaction(async (transaction) => {
        registerTransactionGuard(transaction, guard)
        guard?.()
        const created = await this.notebooks.create(
          { uuid, userId, name, ...envelope },
          { transaction }
        )
        guard?.()
        return created
      })
      guard?.()
      return { dto: this.toSummary(notebook), dataKey }
    } catch (error) {
      dataKey.fill(0)
      throw error
    }
  }

  async list(userId: number, guard?: () => void): Promise<NotebookSummaryDTO[]> {
    guard?.()
    const notebooks = await this.notebooks.findAllOwned(userId)
    guard?.()
    return notebooks.map((notebook) => this.toSummary(notebook))
  }

  /** Loads a notebook owned by the user, or throws NOTEBOOK_NOT_FOUND. */
  async requireOwned(
    userId: number,
    notebookId: number,
    guard?: () => void,
    transaction?: Transaction
  ): Promise<Notebook> {
    guard?.()
    const notebook = await this.notebooks.findOwnedById(userId, notebookId, { transaction })
    guard?.()
    if (!notebook) throw new AppError('Notebook not found.', 'NOTEBOOK_NOT_FOUND')
    return notebook
  }

  /** Authenticates the password and recovers the notebook's data key. */
  async unlock(
    userId: number,
    notebookId: number,
    password: string,
    guard?: () => void
  ): Promise<{ dto: NotebookSummaryDTO; dataKey: Buffer }> {
    guard?.()
    const notebook = await this.requireOwned(userId, notebookId, guard)
    guard?.()
    const dataKey = await unwrapDataKey(password, notebook.uuid, this.envelope(notebook))
    try {
      guard?.()
      return { dto: this.toSummary(notebook), dataKey }
    } catch (error) {
      dataKey.fill(0)
      throw error
    }
  }

  /** Renames a notebook owned by the user; only the display name changes. */
  async rename(
    userId: number,
    notebookId: number,
    name: string,
    guard?: () => void
  ): Promise<NotebookSummaryDTO> {
    guard?.()
    const trimmed = name.trim()
    return this.notebooks.transaction(async (transaction) => {
      registerTransactionGuard(transaction, guard)
      await this.requireOwned(userId, notebookId, guard, transaction)
      const updated = await this.notebooks.update(notebookId, { name: trimmed }, { transaction })
      guard?.()
      if (!updated) throw new AppError('Notebook not found.', 'NOTEBOOK_NOT_FOUND')
      const refreshed = await this.requireOwned(userId, notebookId, guard, transaction)
      return this.toSummary(refreshed)
    })
  }

  /** Permanently deletes a notebook and all of its diaries and images, after re-authenticating with the password. */
  async delete(
    userId: number,
    notebookId: number,
    password: string,
    guard?: () => void
  ): Promise<boolean> {
    guard?.()
    // Verify the password first; this also confirms ownership.
    const unlocked = await this.unlock(userId, notebookId, password, guard)
    try {
      guard?.()
      return this.notebooks.transaction(async (transaction) => {
        registerTransactionGuard(transaction, guard)
        guard?.()
        const diaries = await this.diaries.findMetadataInNotebook(notebookId, [], { transaction })
        guard?.()
        const diaryIds = diaries.map((diary) => diary.id)
        await this.images.deleteAllForDiaries(diaryIds, { transaction })
        guard?.()
        await this.diaries.deleteAllInNotebook(notebookId, { transaction })
        guard?.()
        return this.notebooks.delete(notebookId, true, { transaction })
      })
    } finally {
      unlocked.dataKey.fill(0)
    }
  }

  toSummary(notebook: Notebook, guard?: () => void): NotebookSummaryDTO {
    guard?.()
    return {
      id: notebook.id,
      uuid: notebook.uuid,
      name: notebook.name,
      createdAt: notebook.createdAt.toISOString(),
      updatedAt: notebook.updatedAt.toISOString()
    }
  }

  /** Maps a notebook row's crypto columns back into a {@link NotebookKeyEnvelope}. */
  envelope(notebook: Notebook, guard?: () => void): NotebookKeyEnvelope {
    guard?.()
    return {
      cryptoVersion: notebook.cryptoVersion,
      kdfAlgorithm: notebook.kdfAlgorithm as NotebookKeyEnvelope['kdfAlgorithm'],
      kdfSalt: notebook.kdfSalt,
      kdfN: notebook.kdfN,
      kdfR: notebook.kdfR,
      kdfP: notebook.kdfP,
      wrappedKey: notebook.wrappedKey,
      wrappedKeyNonce: notebook.wrappedKeyNonce,
      wrappedKeyTag: notebook.wrappedKeyTag
    }
  }
}

export default NotebookService
