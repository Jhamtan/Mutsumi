<script setup lang="ts">
/**
 * Diary list for one notebook: paged entries, notebook lock/rename/delete actions and diary
 * backup export.
 */
import { DIARY_PAGE_SIZE_DEFAULT, DIARY_PAGE_SIZE_MAX, type DiarySummaryDTO } from '@common/diary'
import { useI18nStore } from '@renderer/i18n'
import { useNotebookStore } from '@renderer/store/notebook'
import { useUserStore } from '@renderer/store/user'
import { isValidNotebookPassword } from '@common/notebook-password'
import { formatDateTime } from '@renderer/utils/date'
import {
  clearDeletedNotebookDrafts,
  forgetNotebookDraftCleanup,
  markNotebookDraftCleanup
} from '@renderer/utils/draft-storage'
import { useSessionOperation } from '@renderer/composables/useSessionOperation'

const props = defineProps<{ notebookId: string }>()

const router = useRouter()
const operations = useSessionOperation()
const i18nStore = useI18nStore()
const notebookStore = useNotebookStore()
const userStore = useUserStore()

const notebookId = computed(() => Number(props.notebookId))
const notebookName = computed(() => notebookStore.current?.name ?? '')

const diaries = ref<DiarySummaryDTO[]>([])
const loading = ref(true)
const locking = ref(false)
const exporting = ref(false)
const renaming = ref(false)
const renameVisible = ref(false)
const renameName = ref('')
const deleting = ref(false)
const deleteVisible = ref(false)
const deletePassword = ref('')
const page = ref(1)
const pageSize = ref(DIARY_PAGE_SIZE_DEFAULT)
const pageSizeInput = ref<number | string>(DIARY_PAGE_SIZE_DEFAULT)
const total = ref(0)
const hasLoaded = ref(false)
const loadFailed = ref(false)
const pages = computed(() => Math.max(1, Math.ceil(total.value / pageSize.value)))
const validPageSize = computed(
  () =>
    typeof pageSizeInput.value === 'number' &&
    Number.isSafeInteger(pageSizeInput.value) &&
    pageSizeInput.value >= 1 &&
    pageSizeInput.value <= DIARY_PAGE_SIZE_MAX
)
// Monotonic request id: a response from an older page request must not overwrite a newer one.
let requestSequence = 0
let retryPage = 1
let retryPageSize = DIARY_PAGE_SIZE_DEFAULT

async function load(targetPage = page.value, targetPageSize = pageSize.value) {
  const operation = operations.capture()
  if (!operation.isActive() || locking.value) return
  const request = ++requestSequence
  // Current only while the page is still authorized and no newer request has started.
  const isCurrent = () => operation.isActive() && request === requestSequence
  const id = notebookId.value
  retryPage = targetPage
  retryPageSize = targetPageSize
  loading.value = true
  loadFailed.value = false
  try {
    // Load one page, guarding against stale or out-of-order responses.
    const res = await operation.call(
      () => window.api.listDiaryPage(id, { page: targetPage, pageSize: targetPageSize }),
      id
    )
    if (!isCurrent() || !res) return
    if (!res.success || !res.data) {
      loadFailed.value = true
      ElMessage.error(res.message || i18nStore.t.diary.loadFail)
      return
    }
    diaries.value = res.data.items
    total.value = res.data.total
    page.value = res.data.page
    pageSize.value = res.data.pageSize
    hasLoaded.value = true
  } catch {
    if (isCurrent()) {
      loadFailed.value = true
      ElMessage.error(i18nStore.t.diary.loadFail)
    }
  } finally {
    if (isCurrent()) loading.value = false
  }
}

function applyPageSize() {
  if (!validPageSize.value) return
  void load(1, Number(pageSizeInput.value))
}

function retryLoad() {
  void load(retryPage, retryPageSize)
}

function openDiary(diary: DiarySummaryDTO) {
  if (deleting.value || !operations.capture().isActive()) return
  router.push(`/notebooks/${notebookId.value}/diaries/${diary.id}`)
}

function goNew() {
  if (deleting.value || !operations.capture().isActive()) return
  router.push(`/notebooks/${notebookId.value}/diaries/new`)
}

async function exportBackup() {
  if (exporting.value || locking.value) return
  const operation = operations.capture()
  if (!operation.isActive()) return
  const id = notebookId.value
  exporting.value = true
  try {
    // Instead of passing paginated diary IDs, the main process exports the entire diary
    // and images and selects the save path.
    const response = await operation.call(
      () => window.api.exportDiaryBackup({ notebookId: id }),
      id
    )
    if (!operation.isActive() || !response) return
    if (!response.success || !response.data) {
      ElMessage.error(i18nStore.t.backup.exportFail)
      return
    }
    if (response.data.canceled) return
    ElMessage.success(
      i18nStore.t.backup.exportSuccess.replace('{count}', String(response.data.diaryCount ?? 0))
    )
  } catch {
    if (operation.isActive()) ElMessage.error(i18nStore.t.backup.exportFail)
  } finally {
    if (operation.isActive()) exporting.value = false
  }
}

async function handleLock() {
  if (locking.value || exporting.value) return
  const operation = operations.capture()
  if (!operation.isActive()) return
  const id = notebookId.value
  locking.value = true
  try {
    const response = await operation.call(() => window.api.lockNotebook(id), id)
    if (!operation.isActive() || !response) return
    if (!response.success) {
      ElMessage.error(response.message || i18nStore.t.notebook.lockFail)
      return
    }
    // Invalidate any in-flight page loads, clear the list, and return to notebooks.
    requestSequence++
    notebookStore.lockNotebook(id)
    diaries.value = []
    total.value = 0
    page.value = 1
    hasLoaded.value = false
    loadFailed.value = false
    ElMessage.success(i18nStore.t.notebook.lockSuccess)
    await router.push('/notebooks')
  } catch {
    if (operation.isActive()) ElMessage.error(i18nStore.t.notebook.lockFail)
  } finally {
    if (operation.isActive()) locking.value = false
  }
}

function openRename() {
  if (locking.value || exporting.value || renaming.value) return
  if (!operations.capture().isActive()) return
  renameName.value = notebookName.value
  renameVisible.value = true
}

async function submitRename() {
  if (renaming.value || locking.value) return
  const name = renameName.value.trim()
  if (!name) {
    ElMessage.warning(i18nStore.t.notebook.nameReq)
    return
  }
  const operation = operations.capture()
  if (!operation.isActive()) return
  renaming.value = true
  try {
    const res = await operation.call(
      () => window.api.renameNotebook({ notebookId: notebookId.value, name }),
      notebookId.value
    )
    if (!operation.isActive() || !res) return
    if (!res.success || !res.data) {
      ElMessage.error(res.message || i18nStore.t.notebook.renameFail)
      return
    }
    notebookStore.setCurrent(res.data)
    renameVisible.value = false
    ElMessage.success(i18nStore.t.notebook.renameSuccess)
  } catch {
    if (operation.isActive()) ElMessage.error(i18nStore.t.notebook.renameFail)
  } finally {
    if (operation.isActive()) renaming.value = false
  }
}

function setDeleteVisible(visible: boolean) {
  if (deleting.value) return
  deleteVisible.value = visible
  if (!visible) deletePassword.value = ''
}

function openDelete() {
  if (locking.value || exporting.value || renaming.value || deleting.value) return
  if (!operations.capture().isActive()) return
  setDeleteVisible(true)
}

function requestDelete(id: number) {
  const password = deletePassword.value
  deletePassword.value = ''
  return window.api.deleteNotebook(id, password)
}

async function submitDelete() {
  if (deleting.value || locking.value || !deleteVisible.value) return
  if (!isValidNotebookPassword(deletePassword.value)) {
    ElMessage.warning(
      deletePassword.value ? i18nStore.t.notebook.passLen : i18nStore.t.notebook.passReq
    )
    return
  }
  const operation = operations.capture()
  const userId = userStore.captureSession().userId
  const id = notebookId.value
  if (!operation.isActive() || userId === null || !Number.isSafeInteger(id) || id <= 0) return
  deleting.value = true
  let draftsCleared = false
  try {
    const res = await operation.call(async () => {
      markNotebookDraftCleanup(userId, id)
      const result = await requestDelete(id)
      // Cleanup belongs to the captured target, even if the page or session is now stale.
      if (result.success && result.data === true) {
        draftsCleared = clearDeletedNotebookDrafts(userId, id)
      } else if (
        (result.success && result.data === false) ||
        result.code === 'INVALID_NOTEBOOK_PASSWORD' ||
        result.code === 'RATE_LIMITED' ||
        result.code === 'INVALID_INPUT'
      ) {
        forgetNotebookDraftCleanup(userId, id)
      }
      // A rejected call or a revocation can hide a committed delete. Keep the marker
      // until a complete notebook list for this account confirms the target is absent.
      return result
    }, id)
    if (!operation.isActive() || !res || id !== notebookId.value) return
    if (!res.success || res.data !== true) {
      ElMessage.error(
        res.code === 'INVALID_NOTEBOOK_PASSWORD'
          ? i18nStore.t.notebook.deletePasswordWrong
          : i18nStore.t.notebook.deleteFail
      )
      return
    }
  } catch {
    if (operation.isActive()) ElMessage.error(i18nStore.t.notebook.deleteFail)
    return
  } finally {
    if (operation.isActive()) deleting.value = false
  }

  // Clear the deleted notebook from the store and return to the notebook list.
  requestSequence++
  notebookStore.lockNotebook(id)
  diaries.value = []
  total.value = 0
  hasLoaded.value = false
  loadFailed.value = false
  setDeleteVisible(false)
  if (draftsCleared) ElMessage.success(i18nStore.t.notebook.deleteSuccess)
  else ElMessage.warning(i18nStore.t.notebook.deleteDraftCleanupFail)
  await router.push('/notebooks').catch(() => undefined)
}

watch(
  () => [router.currentRoute.value.fullPath, userStore.sessionRevision, props.notebookId],
  () => {
    deletePassword.value = ''
    deleteVisible.value = false
  },
  { flush: 'sync' }
)
onBeforeUnmount(() => {
  deletePassword.value = ''
})

onMounted(load)
</script>

<template>
  <div class="page-container">
    <header class="page-head">
      <div>
        <button type="button" class="back-link" @click="router.push('/notebooks')">
          <span class="i-ep-arrow-left" aria-hidden="true"></span>
          {{ i18nStore.t.diary.back }}
        </button>
        <p class="eyebrow mt-3">{{ i18nStore.t.diary.listTitle }}</p>
        <h1 class="page-head-title break-words">{{ notebookName }}</h1>
      </div>
      <div class="flex flex-wrap items-center gap-2.5">
        <button
          type="button"
          class="btn-secondary btn-compact"
          data-testid="export-backup"
          :disabled="exporting || locking"
          :aria-busy="exporting"
          :title="i18nStore.t.backup.exportHint"
          @click="exportBackup"
        >
          <span v-if="exporting" class="i-ep-loading animate-spin" aria-hidden="true"></span>
          {{ exporting ? i18nStore.t.backup.exporting : i18nStore.t.backup.export }}
        </button>
        <button
          type="button"
          class="btn-secondary btn-compact lock-button"
          data-testid="lock-notebook"
          :disabled="locking || exporting"
          @click="handleLock"
        >
          <span class="i-ep-lock" aria-hidden="true"></span>
          {{ i18nStore.t.notebook.lock }}
        </button>
        <button
          type="button"
          class="btn-secondary btn-compact"
          data-testid="rename-notebook"
          :disabled="renaming || locking || exporting"
          @click="openRename"
        >
          <span class="i-ep-edit" aria-hidden="true"></span>
          {{ i18nStore.t.notebook.rename }}
        </button>
        <button
          type="button"
          class="btn-danger btn-compact"
          data-testid="delete-notebook"
          :disabled="deleting || locking || exporting"
          @click="openDelete"
        >
          <span class="i-ep-delete" aria-hidden="true"></span>
          {{ i18nStore.t.notebook.deleteNotebook }}
        </button>
        <button type="button" class="btn-primary btn-compact" @click="goNew">
          <span class="i-ep-edit-pen" aria-hidden="true"></span>
          {{ i18nStore.t.diary.create }}
        </button>
      </div>
    </header>

    <div
      v-if="loadFailed"
      class="mb-5 flex flex-wrap items-center gap-3 rounded-xl border border-solid border-danger-line bg-danger-tint px-4 py-3 text-[13px] text-danger-ink"
      role="alert"
    >
      <p>{{ i18nStore.t.diary.loadFail }}</p>
      <button
        type="button"
        class="btn-secondary btn-toolbar"
        data-testid="retry-page"
        @click="retryLoad"
      >
        {{ i18nStore.t.photowall.retry }}
      </button>
    </div>

    <div v-if="loading" class="card-grid grid-cols-[repeat(auto-fill,minmax(250px,1fr))]">
      <div v-for="n in 4" :key="n" class="app-surface diary-card skeleton-card">
        <el-skeleton :rows="4" animated />
      </div>
    </div>

    <div v-else-if="hasLoaded && diaries.length === 0" class="panel-empty empty-state">
      <span class="panel-empty-icon" aria-hidden="true"><span class="i-ep-tickets"></span></span>
      <p class="panel-empty-title">{{ i18nStore.t.diary.empty }}</p>
      <p class="panel-empty-hint">{{ i18nStore.t.diary.emptyHint }}</p>
    </div>

    <div v-else class="card-grid grid-cols-[repeat(auto-fill,minmax(250px,1fr))]">
      <button
        v-for="diary in diaries"
        :key="diary.id"
        type="button"
        class="app-surface diary-card"
        data-testid="diary-card"
        @click="openDiary(diary)"
      >
        <time class="text-xs font-semibold text-accent-ink">
          {{ formatDateTime(diary.occurredAt, i18nStore.locale) }}
        </time>
        <h2 class="mt-2.5 break-words text-[17px] font-semibold tracking-[-0.01em]">
          {{ diary.title || i18nStore.t.diary.untitled }}
        </h2>
        <p class="mt-2 line-clamp-3 text-[13px] leading-[1.6] text-ink-muted">
          {{ diary.preview || '' }}
        </p>
      </button>
    </div>

    <section class="pagination-controls" :aria-label="i18nStore.t.diary.pageSize">
      <label class="flex items-center gap-2">
        {{ i18nStore.t.diary.pageSize }}
        <input
          v-model.number="pageSizeInput"
          type="number"
          min="1"
          :max="DIARY_PAGE_SIZE_MAX"
          step="1"
          class="page-size-input"
          data-testid="page-size"
          :aria-label="i18nStore.t.diary.pageSize"
          :title="i18nStore.t.diary.pageSizeHint"
          @keydown.enter.prevent="applyPageSize"
        />
      </label>
      <button
        type="button"
        class="btn-secondary btn-toolbar"
        data-testid="apply-page-size"
        :disabled="!validPageSize || locking"
        @click="applyPageSize"
      >
        {{ i18nStore.t.diary.applyPageSize }}
      </button>
      <span class="text-xs text-ink-muted">{{ i18nStore.t.diary.pageSizeHint }}</span>
      <template v-if="hasLoaded">
        <span data-testid="diary-total">
          {{ i18nStore.t.diary.totalCount.replace('{count}', String(total)) }}
        </span>
        <span data-testid="page-status">
          {{
            i18nStore.t.diary.pageStatus
              .replace('{page}', String(page))
              .replace('{pages}', String(pages))
          }}
        </span>
        <button
          type="button"
          class="btn-secondary btn-toolbar"
          data-testid="previous-page"
          :disabled="page <= 1 || locking"
          @click="load(page - 1)"
        >
          {{ i18nStore.t.diary.previousPage }}
        </button>
        <button
          type="button"
          class="btn-secondary btn-toolbar"
          data-testid="next-page"
          :disabled="page >= pages || locking"
          @click="load(page + 1)"
        >
          {{ i18nStore.t.diary.nextPage }}
        </button>
      </template>
    </section>

    <el-dialog
      v-model="renameVisible"
      :title="i18nStore.t.notebook.renameTitle"
      width="min(400px, 92vw)"
      append-to-body
      data-testid="rename-notebook-dialog"
    >
      <el-form label-position="top" class="custom-form" @submit.prevent="submitRename">
        <el-form-item :label="i18nStore.t.notebook.name">
          <el-input
            v-model="renameName"
            maxlength="80"
            :placeholder="i18nStore.t.notebook.namePlaceholder"
          />
        </el-form-item>
        <button type="submit" class="btn-primary" :disabled="renaming" :aria-busy="renaming">
          <span v-if="renaming" class="i-ep-loading animate-spin" aria-hidden="true"></span>
          {{ i18nStore.t.notebook.renameSubmit }}
        </button>
      </el-form>
    </el-dialog>

    <el-dialog
      :model-value="deleteVisible"
      :title="i18nStore.t.notebook.deleteTitle"
      width="min(400px, 92vw)"
      append-to-body
      data-testid="delete-notebook-dialog"
      :show-close="!deleting"
      :close-on-click-modal="!deleting"
      :close-on-press-escape="!deleting"
      @update:model-value="setDeleteVisible"
    >
      <p class="mb-[14px] text-[13px] text-ink-muted">{{ i18nStore.t.notebook.deletePrompt }}</p>
      <el-form label-position="top" class="custom-form" @submit.prevent="submitDelete">
        <el-form-item :label="i18nStore.t.notebook.password">
          <el-input
            v-model="deletePassword"
            type="password"
            autocomplete="off"
            :disabled="deleting"
            :placeholder="i18nStore.t.notebook.enterPasswordPlaceholder"
          />
        </el-form-item>
        <p class="mb-4 text-xs text-ink-muted">{{ i18nStore.t.notebook.passLen }}</p>
        <div class="flex gap-2.5">
          <button
            type="button"
            class="btn-secondary"
            data-testid="cancel-delete-notebook"
            :disabled="deleting"
            @click="setDeleteVisible(false)"
          >
            {{ i18nStore.t.close.cancel }}
          </button>
          <button type="submit" class="btn-primary" :disabled="deleting" :aria-busy="deleting">
            <span v-if="deleting" class="i-ep-loading animate-spin" aria-hidden="true"></span>
            {{ i18nStore.t.notebook.deleteSubmit }}
          </button>
        </div>
      </el-form>
    </el-dialog>
  </div>
</template>

<style scoped>
.pagination-controls {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 12px;
  margin-top: 24px;
  padding-top: 16px;
  border-top: 1px solid var(--mt-line);
  color: var(--mt-ink-muted);
  font-size: 13px;
}

.page-size-input {
  width: 76px;
  padding: 8px 10px;
  border: 1px solid var(--mt-line);
  border-radius: 8px;
  background: var(--mt-surface);
  color: var(--mt-ink);
}

.page-size-input:focus {
  outline: none;
  border-color: var(--mt-accent);
  box-shadow: 0 0 0 3px var(--mt-accent-tint);
}

.diary-card {
  display: flex;
  min-height: 176px;
  flex-direction: column;
  align-items: flex-start;
  padding: 20px;
  border-radius: 16px;
  text-align: left;
  cursor: pointer;
  transition:
    border-color 0.16s ease,
    background-color 0.16s ease;
}

/* Unified card hover: border + tint, no lift and no raised shadow. */
.diary-card:hover {
  border-color: var(--mt-line-strong);
  background-color: var(--mt-hover-bg);
}

.skeleton-card {
  cursor: default;
}
</style>
