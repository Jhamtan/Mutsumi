<script setup lang="ts">
/**
 * Storage section of the Mortis settings: shows the active root, picks a new folder and
 * starts a move or copy migration.
 *
 * The folder is chosen through the main process first and only that exact selection may be
 * migrated, so a typed path cannot be used here. Progress events are accepted only while
 * this component's own migration is still active, and the root shown afterwards is read
 * back from the backend because a successful IPC reply can still describe a partial
 * migration.
 */
import type {
  MusicMigrationMode,
  MusicMigrationProgress,
  MusicMigrationResult,
  MusicStorageDTO
} from '@common/music'
import {
  useSessionOperation,
  type SessionOperation
} from '@renderer/composables/useSessionOperation'
import { mortisWorkspace } from '@renderer/i18n/mortis-workspace'
import { useI18nStore } from '@renderer/i18n'

const locale = useI18nStore()
const operations = useSessionOperation()
const text = computed(() => mortisWorkspace[locale.locale])
const storage = shallowRef<MusicStorageDTO>()
const destination = shallowRef<{ parent: string | null }>()
const mode = ref<MusicMigrationMode>('move')
const waiting = ref(false)
const loading = ref(true)
const loadFailed = ref(false)
const progress = shallowRef<MusicMigrationProgress>()
const result = shallowRef<MusicMigrationResult>()
let transfer: SessionOperation | undefined
let unsubscribe: (() => void) | undefined

const details = computed(() => result.value ?? progress.value)
const phaseText = computed(() => {
  const change = details.value
  if (!change) return waiting.value && transfer ? text.value.preparing : ''
  if (change.phase === 'done' && change.failed) return text.value.partial
  return text.value[change.phase]
})
const percentage = computed(() => {
  const change = details.value
  if (!change) return 0
  if (change.phase === 'done') return 100
  if (!change.total) return 0
  return Math.min(100, Math.floor(((change.copied + change.skipped) / change.total) * 100))
})
const stageNames = computed(() => ({
  copy: text.value.copyStage,
  commit: text.value.commitStage,
  rollback: text.value.rollbackStage,
  cleanup: text.value.cleanupStage
}))

function failureText(code?: string): string {
  switch (code) {
    case 'MUSIC_STORAGE_INVALID':
      return text.value.invalidLocation
    case 'MUSIC_STORAGE_UNAVAILABLE':
      return text.value.offlineStorage
    case 'MUSIC_STORAGE_SELECTION_REQUIRED':
      return text.value.selectAgain
    case 'MUSIC_FILE_MISSING':
      return text.value.missingFile
    default:
      return text.value.storageError
  }
}

async function load(operation = operations.capture()): Promise<void> {
  if (!operation.isActive()) return
  loading.value = true
  loadFailed.value = false
  try {
    const reply = await operation.call(() => window.api.music.getStorage())
    if (!operation.isActive()) return
    if (reply?.success && reply.data) storage.value = reply.data
    else loadFailed.value = true
  } catch {
    if (operation.isActive()) loadFailed.value = true
  } finally {
    if (operation.isActive()) loading.value = false
  }
}

function select(parent: string | null): void {
  destination.value = { parent }
  result.value = undefined
  progress.value = undefined
}

async function chooseDirectory(): Promise<void> {
  const operation = operations.capture()
  if (waiting.value || !operation.isActive()) return
  waiting.value = true
  try {
    const reply = await operation.call(() => window.api.music.chooseStorage())
    if (!operation.isActive()) return
    if (!reply?.success) ElMessage.error(failureText(reply?.code))
    else if (reply.data) select(reply.data)
  } catch {
    if (operation.isActive()) ElMessage.error(text.value.storageError)
  } finally {
    if (operation.isActive()) waiting.value = false
  }
}

async function migrate(): Promise<void> {
  const selection = destination.value
  const operation = operations.capture()
  if (!selection || waiting.value || !operation.isActive()) return
  waiting.value = true
  transfer = operation
  progress.value = undefined
  result.value = undefined
  try {
    const reply = await operation.call(() =>
      window.api.music.migrateStorage({ parent: selection.parent, mode: mode.value })
    )
    if (!operation.isActive()) return
    if (!reply?.success || !reply.data) {
      ElMessage.error(failureText(reply?.code))
      return
    }
    result.value = reply.data
    if (storage.value) {
      const root = reply.data.root
      storage.value = { ...storage.value, root, isDefault: root === storage.value.defaultRoot }
    }
    destination.value = undefined
    if (reply.data.phase !== 'done') ElMessage.error(text.value.failed)
    else if (reply.data.failed) ElMessage.warning(text.value.partial)
    else ElMessage.success(text.value.done)
    // An IPC success can still report a partial migration; read the actual active root.
    await load(operation)
  } catch {
    if (operation.isActive()) ElMessage.error(text.value.storageError)
  } finally {
    transfer = undefined
    if (operation.isActive()) waiting.value = false
  }
}

onMounted(() => {
  if (typeof window.api?.music?.onStorageProgress === 'function') {
    unsubscribe = window.api.music.onStorageProgress((change) => {
      if (transfer?.isActive()) progress.value = change
    })
  }
  void load()
})
onBeforeUnmount(() => unsubscribe?.())
</script>

<template>
  <section class="setting-group" aria-labelledby="music-storage-title">
    <h2 id="music-storage-title" class="setting-group-title">{{ text.storage }}</h2>
    <div class="setting-list rounded-xl">
      <div class="setting-row flex-wrap items-start gap-y-4">
        <span class="setting-icon bg-accent-tint text-accent-ink" aria-hidden="true"
          ><span class="i-ep-folder"
        /></span>
        <div class="min-w-0 flex-1">
          <p class="setting-title">{{ text.storage }}</p>
          <p class="setting-desc">{{ text.storageHint }}</p>
          <p v-if="loading && !storage" class="mt-2 text-sm text-ink-muted" role="status">
            {{ text.storageLoading }}
          </p>
          <template v-if="storage">
            <p class="mt-3 text-xs font-semibold text-accent-ink">
              {{ storage.isDefault ? text.defaultStorage : text.customStorage }}
            </p>
            <p class="mt-1 break-all text-sm text-ink" data-testid="music-storage-root">
              {{ storage.root }}
            </p>
            <p v-if="!storage.available" class="mt-2 text-xs text-danger-ink" role="alert">
              {{ text.offlineStorage }}
            </p>
          </template>
          <p v-if="loadFailed" class="mt-2 text-xs text-danger-ink" role="alert">
            {{ text.storageLoadFailed }}
          </p>
        </div>
        <div class="ml-auto flex flex-wrap gap-2">
          <button
            v-if="loadFailed || storage?.available === false"
            type="button"
            class="btn-secondary btn-compact"
            :disabled="waiting || loading"
            @click="load()"
          >
            {{ text.retry }}
          </button>
          <button
            v-if="storage && !storage.isDefault"
            type="button"
            class="btn-secondary btn-compact"
            :disabled="waiting || loading || !storage.available"
            @click="select(null)"
          >
            {{ text.restoreDefault }}
          </button>
          <button
            type="button"
            class="btn-secondary btn-compact"
            :disabled="waiting || loading || !storage?.available"
            data-testid="music-storage-choose"
            @click="chooseDirectory"
          >
            <span class="i-ep-folder-opened text-base" aria-hidden="true" />{{ text.chooseFolder }}
          </button>
        </div>
      </div>

      <div v-if="destination" class="setting-row flex-col items-start bg-surface-muted">
        <div class="min-w-0 w-full">
          <p class="setting-title">{{ text.target }}</p>
          <p class="mt-1 break-all text-sm text-ink-muted">
            {{ destination.parent ?? storage?.defaultRoot }}
          </p>
        </div>
        <div class="flex flex-wrap items-center gap-3">
          <label
            v-for="option in ['move', 'copy'] as const"
            :key="option"
            class="flex cursor-pointer items-center gap-2 rounded-lg bg-surface px-3 py-2 text-sm text-ink"
          >
            <input
              v-model="mode"
              type="radio"
              :value="option"
              class="accent-[var(--mt-accent)]"
              :disabled="waiting"
            />{{ text[option] }}
          </label>
        </div>
        <p class="text-xs text-ink-muted">{{ mode === 'move' ? text.moveHint : text.copyHint }}</p>
        <div class="flex flex-wrap gap-2">
          <button
            type="button"
            class="btn-primary btn-compact"
            :disabled="waiting"
            data-testid="music-storage-migrate"
            @click="migrate"
          >
            {{ text.migrate }}
          </button>
          <button
            type="button"
            class="btn-secondary btn-compact"
            :disabled="waiting"
            @click="destination = undefined"
          >
            {{ text.cancel }}
          </button>
        </div>
      </div>

      <div
        v-if="phaseText || details"
        class="setting-row flex-col items-start gap-2"
        data-testid="music-storage-progress"
      >
        <p class="setting-title" role="status">{{ phaseText }}</p>
        <progress
          v-if="waiting && transfer"
          class="h-2 w-full accent-[var(--mt-accent)]"
          max="100"
          :value="details ? percentage : undefined"
          :aria-label="text.migrate"
        />
        <p v-if="details" class="flex flex-wrap gap-x-4 gap-y-1 text-xs text-ink-muted">
          <span>{{ text.total }}: {{ details.total }}</span
          ><span>{{ text.copied }}: {{ details.copied }}</span>
          <span>{{ text.skipped }}: {{ details.skipped }}</span
          ><span>{{ text.removed }}: {{ details.removed }}</span>
          <span :class="details.failed ? 'text-danger-ink' : ''"
            >{{ text.issues }}: {{ details.failed }}</span
          >
        </p>
        <ul v-if="result?.issues.length" class="m-0 list-none p-0 text-xs text-ink-muted">
          <li v-for="issue in result.issues" :key="`${issue.stage}:${issue.code}`">
            {{ stageNames[issue.stage] }} · {{ issue.count }} · {{ failureText(issue.code) }}
            <code>({{ issue.code }})</code>
          </li>
        </ul>
      </div>
    </div>
  </section>
</template>
