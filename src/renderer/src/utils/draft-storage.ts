/**
 * localStorage-backed draft persistence with defensive reads so corrupt or
 * full storage never blocks the editor.
 */
import { clearDraftImages } from './draft-image-storage'

const DEFAULT_DRAFT = ''
const cleanupPrefix = (userId: number) => `notebook-draft-cleanup:${userId}:`
const cleanupKey = (userId: number, notebookId: number) => `${cleanupPrefix(userId)}${notebookId}`
const unpersistedCleanup = new Map<string, number>()

function storageKeys(): (string | null)[] {
  return Array.from({ length: localStorage.length }, (_, index) => localStorage.key(index))
}

/** Record only the target IDs before sending a permanent-delete request. */
export function markNotebookDraftCleanup(userId: number, notebookId: number): void {
  const key = cleanupKey(userId, notebookId)
  try {
    localStorage.setItem(key, '1')
  } catch {
    // Keep retries possible in this renderer even if storage is full or blocked.
    unpersistedCleanup.set(key, notebookId)
  }
}

export function forgetNotebookDraftCleanup(userId: number, notebookId: number): boolean {
  const key = cleanupKey(userId, notebookId)
  try {
    localStorage.removeItem(key)
    unpersistedCleanup.delete(key)
    return true
  } catch {
    return false
  }
}

/** Remove only this notebook's draft contents and image entries after deletion is confirmed. */
export function clearDeletedNotebookDrafts(userId: number, notebookId: number): boolean {
  try {
    const prefix = `user:${userId}:diary:`
    const draftScope = /^(?:new:([^:]+)|([^:]+):([^:]+))(?::image:[^:]+)?$/
    let cleared = true
    for (const key of storageKeys()) {
      if (!key?.startsWith(prefix)) continue
      const scope = draftScope.exec(key.slice(prefix.length))
      // Older keys use raw route parameters; compare IDs as the editor does for IPC.
      if (!scope || Number(scope[1] ?? scope[2]) !== notebookId) continue
      const diaryId = Number(scope[3])
      if (!scope[1] && (!Number.isSafeInteger(diaryId) || diaryId <= 0)) continue
      try {
        localStorage.removeItem(key)
      } catch {
        cleared = false
      }
    }
    return cleared && forgetNotebookDraftCleanup(userId, notebookId)
  } catch {
    return false
  }
}

/** Retry marked targets only after a fresh, complete list for the same account. */
export function retryNotebookDraftCleanup(
  userId: number,
  existingIds: ReadonlySet<number>
): boolean {
  try {
    const prefix = cleanupPrefix(userId)
    const ids = new Set<number>()
    for (const key of storageKeys()) {
      if (!key?.startsWith(prefix) || localStorage.getItem(key) !== '1') continue
      const suffix = key.slice(prefix.length)
      const id = Number(suffix)
      if (Number.isSafeInteger(id) && id > 0 && String(id) === suffix) ids.add(id)
    }
    for (const [key, id] of unpersistedCleanup) if (key.startsWith(prefix)) ids.add(id)

    let cleared = true
    for (const id of ids) {
      if (!existingIds.has(id) && !clearDeletedNotebookDrafts(userId, id)) cleared = false
    }
    return cleared
  } catch {
    return false
  }
}

/** Read a draft defensively so storage corruption never prevents page startup. */
export function loadDraft(storageKey: string): string {
  try {
    return localStorage.getItem(storageKey) ?? DEFAULT_DRAFT
  } catch {
    return DEFAULT_DRAFT
  }
}

/**
 * Persist the current draft. Callers can surface `false` as a storage warning;
 * quota errors are expected when users embed several large Data URL images.
 */
export function saveDraft(storageKey: string, content: string): boolean {
  try {
    localStorage.setItem(storageKey, content)
    return true
  } catch {
    return false
  }
}

/** Remove a submitted/discarded draft together with its separate image records. */
export function clearDraft(storageKey: string): boolean {
  try {
    localStorage.removeItem(storageKey)
    return clearDraftImages(storageKey)
  } catch {
    return false
  }
}
