import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  clearDeletedNotebookDrafts,
  clearDraft,
  loadDraft,
  markNotebookDraftCleanup,
  retryNotebookDraftCleanup,
  saveDraft
} from '../../../src/renderer/src/utils/draft-storage'

beforeEach(() => localStorage.clear())
afterEach(() => vi.restoreAllMocks())

/**
 * Tests Markdown draft persistence: save/load/clear and containment of
 * localStorage failures (quota, blocked access).
 */
describe('draft storage', () => {
  it('saves, restores and clears a Markdown draft with its images', () => {
    localStorage.setItem('draft:image:stored', 'data:image/png;base64,aW1hZ2U=')
    expect(loadDraft('draft')).toBe('')
    expect(saveDraft('draft', '# Restored')).toBe(true)
    expect(loadDraft('draft')).toBe('# Restored')
    expect(clearDraft('draft')).toBe(true)
    expect(loadDraft('draft')).toBe('')
    // Clearing a draft also removes any stored images it referenced.
    expect(localStorage.getItem('draft:image:stored')).toBeNull()
  })

  it('clears only the target notebook drafts, aliases and orphan images', () => {
    const removed = [
      'user:42:diary:new:7',
      'user:42:diary:new:07:image:new-image',
      'user:42:diary:7:16',
      'user:42:diary:7:17:image:orphan'
    ]
    const retained = [
      'user:42:diary:new:70',
      'user:42:diary:70:16:image:other-notebook',
      'user:421:diary:7:16',
      'user:41:diary:new:7:image:other-account',
      'user:42:diary:7:settings',
      'backup.zip'
    ]
    for (const key of [...removed, ...retained]) localStorage.setItem(key, 'data')
    markNotebookDraftCleanup(42, 7)
    expect(clearDeletedNotebookDrafts(42, 7)).toBe(true)
    for (const key of removed) expect(localStorage.getItem(key)).toBeNull()
    for (const key of retained) expect(localStorage.getItem(key)).toBe('data')
  })

  it('retries a failed cleanup without touching a still-existing or unmarked notebook', () => {
    const draft = 'user:42:diary:new:7'
    const image = 'user:42:diary:new:7:image:photo'
    const existingNotebookDraft = 'user:42:diary:new:8'
    const unmarkedNotebookDraft = 'user:42:diary:new:9'
    for (const key of [draft, image, existingNotebookDraft, unmarkedNotebookDraft]) {
      localStorage.setItem(key, 'data')
    }
    markNotebookDraftCleanup(42, 7)
    markNotebookDraftCleanup(42, 8)
    const remove = Storage.prototype.removeItem
    const failure = vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(function (
      this: Storage,
      key
    ) {
      if (key === image) throw new DOMException('blocked')
      remove.call(this, key)
    })
    expect(clearDeletedNotebookDrafts(42, 7)).toBe(false)
    expect(localStorage.getItem(draft)).toBeNull()
    expect(localStorage.getItem(image)).toBe('data')
    failure.mockRestore()
    expect(retryNotebookDraftCleanup(41, new Set())).toBe(true)
    expect(localStorage.getItem(image)).toBe('data')
    expect(retryNotebookDraftCleanup(42, new Set([8]))).toBe(true)
    expect(localStorage.getItem(image)).toBeNull()
    expect(localStorage.getItem(existingNotebookDraft)).toBe('data')
    expect(localStorage.getItem(unmarkedNotebookDraft)).toBe('data')
  })

  it('contains storage and quota failures', () => {
    const getItem = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new DOMException('blocked')
    })
    expect(loadDraft('draft')).toBe('')
    getItem.mockRestore()

    const setItem = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('quota')
    })
    expect(saveDraft('draft', 'content')).toBe(false)
    setItem.mockRestore()

    vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => {
      throw new DOMException('blocked')
    })
    expect(clearDraft('draft')).toBe(false)
  })
})
