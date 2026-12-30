<script setup lang="ts">
/** Read-only diary view with rendered Markdown, edit navigation and confirmed deletion. */
import type { DiaryDTO } from '@common/types'
import { useI18nStore } from '@renderer/i18n'
import { formatDateTime } from '@renderer/utils/date'
import { renderMarkdown } from '@renderer/utils/markdown'
import { useSessionOperation } from '@renderer/composables/useSessionOperation'

const props = defineProps<{ notebookId: string; diaryId: string }>()

const router = useRouter()
const operations = useSessionOperation()
const i18nStore = useI18nStore()

const notebookId = computed(() => Number(props.notebookId))
const diaryId = computed(() => Number(props.diaryId))

const diary = ref<DiaryDTO | null>(null)
const loading = ref(true)
const notFound = ref(false)
const deleteVisible = ref(false)
const deleting = ref(false)

// Resolve `diary-image://` references to the decrypted data URLs returned with the diary.
const contentHtml = computed(() => {
  if (!diary.value) return ''
  const imageMap = new Map(diary.value.images.map((image) => [image.reference, image.dataUrl]))
  return renderMarkdown(diary.value.markdown, (reference) => imageMap.get(reference))
})

async function load() {
  const operation = operations.capture()
  if (!operation.isActive()) return
  const id = notebookId.value
  loading.value = true
  try {
    const res = await operation.call(() => window.api.getDiary(id, diaryId.value), id)
    if (!operation.isActive() || !res) return
    if (!res.success || !res.data) {
      notFound.value = true
      return
    }
    diary.value = res.data
  } catch {
    if (operation.isActive()) notFound.value = true
  } finally {
    if (operation.isActive()) loading.value = false
  }
}

function goEdit() {
  if (!operations.capture().isActive()) return
  router.push(`/notebooks/${notebookId.value}/diaries/${diaryId.value}/edit`)
}

function openDelete() {
  if (!operations.capture().isActive()) return
  deleteVisible.value = true
}

async function confirmDelete() {
  if (deleting.value) return
  const operation = operations.capture()
  if (!operation.isActive()) return
  const id = notebookId.value
  deleting.value = true
  try {
    const res = await operation.call(() => window.api.deleteDiary(id, diaryId.value), id)
    if (!operation.isActive() || !res) return
    if (!res.success) {
      ElMessage.error(res.message || i18nStore.t.diary.deleteFail)
      return
    }
    ElMessage.success(i18nStore.t.diary.deleteSuccess)
    deleteVisible.value = false
    await router.push(`/notebooks/${notebookId.value}/diaries`)
  } catch {
    if (operation.isActive()) ElMessage.error(i18nStore.t.diary.deleteFail)
  } finally {
    if (operation.isActive()) deleting.value = false
  }
}

onMounted(load)
</script>

<template>
  <div class="page-container flex min-h-full flex-col">
    <header class="mb-5 flex shrink-0 flex-wrap items-center justify-between gap-4">
      <button
        type="button"
        class="back-link"
        @click="router.push(`/notebooks/${notebookId}/diaries`)"
      >
        <span class="i-ep-arrow-left" aria-hidden="true"></span>
        {{ i18nStore.t.diary.back }}
      </button>
      <div v-if="diary" class="flex gap-2.5">
        <button type="button" class="btn-secondary btn-compact" @click="goEdit">
          <span class="i-ep-edit" aria-hidden="true"></span>
          {{ i18nStore.t.diary.editTitle }}
        </button>
        <button type="button" class="btn-danger btn-compact" @click="openDelete">
          <span class="i-ep-delete" aria-hidden="true"></span>
          {{ i18nStore.t.diary.delete }}
        </button>
      </div>
    </header>

    <div v-if="loading" class="app-surface flex-1 rounded-2xl px-6 py-8 md:px-10 md:py-10">
      <el-skeleton :rows="8" animated />
    </div>

    <div v-else-if="notFound || !diary" class="panel-empty empty-state flex-1">
      <span class="panel-empty-icon" aria-hidden="true"><span class="i-ep-warning"></span></span>
      <p class="panel-empty-title">{{ i18nStore.t.diary.notFound }}</p>
    </div>

    <article v-else class="app-surface flex-1 rounded-2xl px-6 py-8 md:px-10 md:py-10">
      <time class="mb-5 block text-[13px] font-semibold text-accent-ink">
        {{ formatDateTime(diary.occurredAt, i18nStore.locale) }}
      </time>
      <div
        class="markdown-body break-words text-[15px] leading-[1.8] text-ink"
        v-html="contentHtml"
      ></div>
    </article>

    <el-dialog
      v-model="deleteVisible"
      :title="i18nStore.t.diary.deleteTitle"
      width="min(380px, 92vw)"
      append-to-body
    >
      <p class="mb-5 text-[13px] leading-[1.7] text-ink-muted">
        {{ i18nStore.t.diary.deleteConfirm }}
      </p>
      <div class="flex justify-end gap-3">
        <button type="button" class="btn-secondary btn-compact" @click="deleteVisible = false">
          {{ i18nStore.t.diary.back }}
        </button>
        <button
          type="button"
          class="btn-danger btn-compact"
          :disabled="deleting"
          @click="confirmDelete"
        >
          {{ i18nStore.t.diary.delete }}
        </button>
      </div>
    </el-dialog>
  </div>
</template>

<style scoped>
.markdown-body :deep(h1),
.markdown-body :deep(h2),
.markdown-body :deep(h3) {
  margin: 1.3em 0 0.55em;
  line-height: 1.3;
}

.markdown-body :deep(h1:first-child),
.markdown-body :deep(h2:first-child),
.markdown-body :deep(h3:first-child),
.markdown-body :deep(p:first-child) {
  margin-top: 0;
}

.markdown-body :deep(h1) {
  padding-bottom: 0.35em;
  border-bottom: 1px solid var(--mt-line);
  font-size: 1.7em;
}

.markdown-body :deep(p),
.markdown-body :deep(ul),
.markdown-body :deep(ol),
.markdown-body :deep(blockquote),
.markdown-body :deep(pre),
.markdown-body :deep(table) {
  margin: 0.8em 0;
}

.markdown-body :deep(blockquote) {
  padding: 0.2em 1em;
  border-left: 4px solid var(--mt-brand);
  color: var(--mt-ink-muted);
}

.markdown-body :deep(code) {
  padding: 0.15em 0.4em;
  border-radius: 5px;
  background: var(--mt-surface-sunken);
  font-family: 'Cascadia Code', 'SFMono-Regular', Consolas, monospace;
  font-size: 0.9em;
}

.markdown-body :deep(pre) {
  overflow: auto;
  padding: 14px;
  border-radius: 10px;
  background: var(--mt-surface-sunken);
}

.markdown-body :deep(pre code) {
  padding: 0;
  background: transparent;
}

.markdown-body :deep(table) {
  width: 100%;
  border-collapse: collapse;
}

.markdown-body :deep(th),
.markdown-body :deep(td) {
  padding: 7px 9px;
  border: 1px solid var(--mt-line);
  text-align: left;
}

.markdown-body :deep(img) {
  display: block;
  max-width: 100%;
  max-height: 560px;
  margin: 1em auto;
  border-radius: 10px;
  object-fit: contain;
}
</style>
