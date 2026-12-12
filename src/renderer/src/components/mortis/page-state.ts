/**
 * Shared state helpers for the Mortis pages.
 *
 * Pages follow the same pattern: a session-scoped operation guard, a request revision that
 * discards older replies, a single busy action key, and notices stored as functions so the
 * text is translated at render time rather than at request time. Grouping it here keeps the
 * views free of duplicated loading, error and confirmation plumbing.
 */
import { computed, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import type { MusicPageDTO, MusicPlaylistDTO, MusicTrackDTO } from '@common/music'
import type { IpcResponse } from '@common/types'
import { useSessionOperation } from '@renderer/composables/useSessionOperation'
import type { SessionOperation } from '@renderer/composables/useSessionOperation'
import { mortisError, mortisPages } from '@renderer/i18n/mortis-pages'
import type { MortisPagesCopy } from '@renderer/i18n/mortis-pages'
import { useI18nStore } from '@renderer/i18n'
import { useUserStore } from '@renderer/store/user'

export type NoticeKind = 'info' | 'success' | 'error' | 'warning'
export type PageMessage = (copy: MortisPagesCopy) => string

/** A newer request can invalidate an older reply without revoking the current login. */
export function latestMortisRequest(capture: () => SessionOperation) {
  let revision = 0
  return {
    clear: () => {
      revision++
    },
    start(): SessionOperation {
      const operation = capture()
      const request = ++revision
      const isActive = () => request === revision && operation.isActive()
      return {
        isActive,
        async call<T>(send: () => Promise<IpcResponse<T>>): Promise<IpcResponse<T> | undefined> {
          if (!isActive()) return undefined
          const response = await operation.call(send)
          return isActive() ? response : undefined
        }
      }
    }
  }
}

export function useMortisContent(onReset: () => void) {
  const i18n = useI18nStore()
  const user = useUserStore()
  const copy = computed(() => mortisPages[i18n.locale])
  const operations = useSessionOperation()
  const actions = latestMortisRequest(operations.capture)
  const action = ref<string | null>(null)
  const notification = shallowRef<{ kind: NoticeKind; message: PageMessage } | null>(null)
  const notice = computed(
    () =>
      notification.value && {
        kind: notification.value.kind,
        message: notification.value.message(copy.value)
      }
  )

  let pendingConfirmation: symbol | undefined
  function closeConfirmation() {
    if (!pendingConfirmation) return
    pendingConfirmation = undefined
    ElMessageBox.close()
  }
  onBeforeUnmount(closeConfirmation)

  function reset() {
    actions.clear()
    closeConfirmation()
    action.value = null
    notification.value = null
    onReset()
  }

  // A cached or reused route must not keep another account's rows, selections, or dialogs.
  watch(() => user.sessionRevision, reset, { flush: 'sync' })

  function notify(kind: NoticeKind, message: PageMessage) {
    notification.value = { kind, message }
  }

  function failure(code: string | undefined, fallback: PageMessage) {
    notify('error', (text) => mortisError(text, code, fallback(text)))
  }

  async function run(
    key: string,
    fallback: PageMessage,
    perform: (operation: SessionOperation) => Promise<void>
  ) {
    if (action.value) return
    const operation = actions.start()
    if (!operation.isActive()) return
    action.value = key
    notification.value = null
    try {
      await perform(operation)
    } catch {
      if (operation.isActive()) failure(undefined, fallback)
    } finally {
      if (operation.isActive()) action.value = null
    }
  }

  async function confirm(message: string, title: string, label: string): Promise<boolean> {
    const id = Symbol('mortis-confirmation')
    pendingConfirmation = id
    try {
      await ElMessageBox.confirm(message, title, {
        confirmButtonText: label,
        cancelButtonText: copy.value.common.cancel,
        type: 'warning'
      })
      return pendingConfirmation === id
    } catch {
      return false
    } finally {
      if (pendingConfirmation === id) pendingConfirmation = undefined
    }
  }

  function clearNotice() {
    notification.value = null
  }

  return {
    capture: operations.capture,
    copy,
    i18n,
    action,
    notice,
    notify,
    failure,
    run,
    confirm,
    reset,
    clearNotice
  }
}

export function useMortisList<Row>(
  capture: () => SessionOperation,
  fetch: (offset: number) => Promise<IpcResponse<MusicPageDTO<Row>>>,
  id: (row: Row) => number,
  didLoad: (rows: Row[]) => void
) {
  const request = latestMortisRequest(capture)
  const rows = shallowRef<Row[]>([])
  const nextOffset = ref<number | null>(null)
  const loading = ref(false)
  const error = ref<{ code?: string; append: boolean } | null>(null)

  function reset() {
    request.clear()
    rows.value = []
    nextOffset.value = null
    loading.value = false
    error.value = null
  }

  async function load(append = false) {
    const offset = append ? nextOffset.value : 0
    if (offset === null || (append && loading.value)) return
    const operation = request.start()
    if (!operation.isActive()) return
    if (!append) {
      rows.value = []
      nextOffset.value = null
    }
    loading.value = true
    error.value = null
    try {
      const response = await operation.call(() => fetch(offset))
      if (!operation.isActive() || !response) return
      if (!response.success || !response.data) {
        error.value = { code: response.code, append }
        return
      }
      const items = response.data.items
      didLoad(items)
      const merged = new Map(rows.value.map((row) => [id(row), row]))
      for (const item of items) merged.set(id(item), item)
      rows.value = [...merged.values()]
      nextOffset.value = response.data.nextOffset
    } catch {
      if (operation.isActive()) error.value = { append }
    } finally {
      if (operation.isActive()) loading.value = false
    }
  }

  return { rows, nextOffset, loading, error, reset, load }
}

export function playlistLabel(playlist: MusicPlaylistDTO, copy: MortisPagesCopy): string {
  return playlist.kind === 'favorites' ? copy.common.favorites : playlist.name
}

export function orderedPlaylistTracks(
  trackIds: number[],
  tracks: MusicTrackDTO[]
): MusicTrackDTO[] | null {
  const byId = new Map(tracks.map((track) => [track.id, track]))
  const ordered: MusicTrackDTO[] = []
  for (const id of trackIds) {
    const track = byId.get(id)
    if (!track) return null
    ordered.push(track)
  }
  return ordered
}

export function audioDuration(durationSeconds: number | null): string {
  if (durationSeconds === null || !Number.isFinite(durationSeconds) || durationSeconds < 0)
    return '—'
  const seconds = Math.floor(durationSeconds)
  const minutes = Math.floor(seconds / 60)
  const tail = String(seconds % 60).padStart(2, '0')
  return minutes < 60
    ? `${minutes}:${tail}`
    : `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, '0')}:${tail}`
}
