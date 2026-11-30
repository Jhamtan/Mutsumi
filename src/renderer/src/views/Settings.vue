<script setup lang="ts">
import { useI18nStore } from '@renderer/store/i18n'
import { useUserStore } from '@renderer/store/user'
import { useSessionOperation } from '@renderer/composables/useSessionOperation'
import { formatDate } from '@renderer/utils/date'
import type { CloseAction, UpdateInfoDTO, UpdateStatusDTO } from '@common/types'

const i18nStore = useI18nStore()
const userStore = useUserStore()
const operations = useSessionOperation()

const user = computed(() => userStore.currentUser)

// Close-app behavior (minimize to tray / quit), loaded from the main process's persisted store.
const closeAction = ref<CloseAction>('tray')

// About / update state, loaded from the main process.
const appInfo = ref<UpdateInfoDTO>({ name: 'Mutsumi', version: '', repoUrl: '', isPackaged: false })
const updateStatus = ref<UpdateStatusDTO>({ state: 'idle' })
const autoCheck = ref(true)
const checkPending = ref(false)
let updateRevision = 0
let autoCheckChanged = false
let closeActionChanged = false
let unsubscribeUpdate: (() => void) | undefined

onMounted(async () => {
  const operation = operations.capture()
  unsubscribeUpdate = window.api.onUpdateStatus((status) => {
    if (!operation.isActive()) return
    updateRevision++
    updateStatus.value = status
  })

  // A newer event or manual check takes precedence over the initial snapshot.
  const revision = updateRevision
  await Promise.allSettled([
    operation
      .call(() => window.api.getUpdateStatus())
      .then((response) => {
        if (!operation.isActive() || revision !== updateRevision) return
        if (response?.success && response.data) updateStatus.value = response.data
      }),
    operation
      .call(() => window.api.getAppInfo())
      .then((response) => {
        if (operation.isActive() && response?.success && response.data)
          appInfo.value = response.data
      }),
    operation
      .call(() => window.api.getUpdateSettings())
      .then((response) => {
        if (operation.isActive() && !autoCheckChanged && response?.success && response.data) {
          autoCheck.value = response.data.autoCheck
        }
      }),
    operation
      .call(() => window.api.getCloseBehavior())
      .then((response) => {
        if (operation.isActive() && !closeActionChanged && response?.success && response.data) {
          closeAction.value = response.data.action
        }
      })
  ])
})

onBeforeUnmount(() => {
  unsubscribeUpdate?.()
})

// Human-readable status line for the update section.
const statusText = computed(() => {
  const t = i18nStore.t.settings
  switch (updateStatus.value.state) {
    case 'checking':
      return t.checking
    case 'available':
      return t.updateAvailable.replace('{version}', updateStatus.value.version ?? '')
    case 'downloading':
      return t.downloading.replace('{percent}', String(updateStatus.value.percent ?? 0))
    case 'downloaded':
      return t.updateDownloaded.replace('{version}', updateStatus.value.version ?? '')
    case 'not-available':
      return t.upToDate
    case 'error':
      return appInfo.value.isPackaged ? t.checkFail : t.devModeHint
    default:
      return ''
  }
})

const checkingUpdate = computed(
  () =>
    checkPending.value ||
    updateStatus.value.state === 'checking' ||
    updateStatus.value.state === 'available' ||
    updateStatus.value.state === 'downloading'
)

async function handleCheckUpdate() {
  const operation = operations.capture()
  if (!operation.isActive() || checkingUpdate.value) return
  if (!appInfo.value.isPackaged) {
    ElMessage.info(i18nStore.t.settings.devModeHint)
    return
  }

  const revision = updateRevision
  checkPending.value = true
  try {
    const response = await operation.call(() => window.api.checkForUpdates())
    if (!operation.isActive() || !response) return
    if (!response.success) ElMessage.error(i18nStore.t.settings.checkFail)
    else if (revision === updateRevision && response.data) {
      updateRevision++
      updateStatus.value = response.data
    }
  } catch {
    if (operation.isActive()) ElMessage.error(i18nStore.t.settings.checkFail)
  } finally {
    checkPending.value = false
  }
}

function saveAutoCheck(value: string | number | boolean) {
  const operation = operations.capture()
  if (!operation.isActive()) return
  const enabled = value === true
  autoCheckChanged = true
  autoCheck.value = enabled
  void operation.call(() => window.api.setAutoCheck(enabled)).catch(() => undefined)
}

async function handleInstallUpdate(): Promise<void> {
  if (updateStatus.value.state !== 'downloaded') return
  const operation = operations.capture()
  try {
    const response = await operation.call(() => window.api.installUpdate())
    if (operation.isActive() && response && !response.success) {
      ElMessage.error(i18nStore.t.settings.installFail)
    }
  } catch {
    if (operation.isActive()) ElMessage.error(i18nStore.t.settings.installFail)
  }
}

// Persist immediately on change; only the action changes, never the "remember choice" flag.
function saveCloseAction(value: unknown) {
  if (value !== 'tray' && value !== 'quit') return
  const operation = operations.capture()
  if (!operation.isActive()) return
  closeActionChanged = true
  closeAction.value = value
  void operation.call(() => window.api.setCloseBehavior({ action: value })).catch(() => undefined)
}
</script>

<template>
  <div class="page-container">
    <div class="mx-auto grid max-w-[960px] items-start gap-[18px] md:grid-cols-2">
      <section class="app-surface rounded-[18px] p-6">
        <h2 class="mb-4 text-[15px] font-semibold">{{ i18nStore.t.settings.account }}</h2>
        <dl class="m-0 grid gap-1">
          <div
            class="flex min-w-0 items-center justify-between gap-4 border-b border-[#eef5f3] py-2.5 last:border-b-0"
          >
            <dt class="shrink-0 text-xs text-ink-soft">{{ i18nStore.t.settings.name }}</dt>
            <dd class="m-0 text-[13px] font-medium">{{ user?.name }}</dd>
          </div>
          <div
            class="flex min-w-0 items-center justify-between gap-4 border-b border-[#eef5f3] py-2.5 last:border-b-0"
          >
            <dt class="shrink-0 text-xs text-ink-soft">{{ i18nStore.t.settings.email }}</dt>
            <dd class="m-0 truncate text-[13px] font-medium">{{ user?.email }}</dd>
          </div>
          <div
            class="flex min-w-0 items-center justify-between gap-4 border-b border-[#eef5f3] py-2.5 last:border-b-0"
          >
            <dt class="shrink-0 text-xs text-ink-soft">{{ i18nStore.t.settings.joined }}</dt>
            <dd class="m-0 text-[13px] font-medium">
              {{ user ? formatDate(user.createdAt, i18nStore.locale) : '' }}
            </dd>
          </div>
        </dl>
      </section>

      <section class="app-surface rounded-[18px] p-6">
        <h2 class="mb-4 text-[15px] font-semibold">{{ i18nStore.t.settings.preferences }}</h2>
        <div class="flex items-center justify-between gap-4 py-1">
          <span class="text-sm font-semibold">{{ i18nStore.t.settings.language }}</span>
          <button type="button" class="locale-button" @click="i18nStore.toggleLocale()">
            <span class="i-carbon-language text-base" aria-hidden="true"></span>
            {{ i18nStore.t.common.switchLanguage }}
          </button>
        </div>
        <div class="border-t border-[#eef5f3]"></div>
        <div class="flex items-center justify-between gap-4 py-1">
          <span class="text-sm font-semibold">{{ i18nStore.t.settings.closeBehavior }}</span>
          <el-radio-group v-model="closeAction" @change="saveCloseAction">
            <el-radio value="tray">{{ i18nStore.t.close.tray }}</el-radio>
            <el-radio value="quit">{{ i18nStore.t.close.quit }}</el-radio>
          </el-radio-group>
        </div>
      </section>

      <section class="app-surface rounded-[18px] p-6">
        <div class="flex flex-wrap items-center justify-between gap-3">
          <h2 class="m-0 text-[15px] font-semibold">{{ i18nStore.t.settings.about }}</h2>
          <div class="flex flex-wrap items-center gap-2">
            <span
              v-if="appInfo.version"
              class="inline-flex items-center rounded-full border border-solid border-brand-200 bg-brand-50 px-2.5 py-1 text-xs font-semibold text-brand-700"
            >
              v{{ appInfo.version }}
            </span>
            <span
              class="inline-flex items-center rounded-full border border-solid border-[#e3efee] bg-[#f8fbfa] px-2.5 py-1 text-xs font-semibold text-ink-muted"
            >
              GPL-3.0
            </span>
            <a class="text-link" :href="appInfo.repoUrl" target="_blank" rel="noreferrer">
              <span class="i-ep-link" aria-hidden="true"></span>
              {{ i18nStore.t.settings.repo }}
            </a>
          </div>
        </div>

        <div
          class="mt-4 flex flex-wrap items-center justify-between gap-4 border-t border-[#eef5f3] pt-4"
        >
          <div class="flex min-w-0 items-center gap-2">
            <span
              v-if="updateStatus.state === 'downloading'"
              class="i-ep-loading inline-block animate-spin text-base text-ink-soft"
              aria-hidden="true"
            ></span>
            <span class="min-w-0 truncate text-[13px] text-ink-muted">{{ statusText }}</span>
          </div>
          <div class="flex items-center gap-4">
            <div class="flex items-center gap-2" :title="i18nStore.t.settings.autoCheckHint">
              <span class="text-[13px] font-medium">{{ i18nStore.t.settings.autoCheck }}</span>
              <el-switch v-model="autoCheck" @change="saveAutoCheck" />
            </div>
            <button
              v-if="updateStatus.state === 'downloaded'"
              type="button"
              class="btn-primary check-button shrink-0"
              @click="handleInstallUpdate"
            >
              {{ i18nStore.t.settings.restartInstall }}
            </button>
            <button
              v-else
              type="button"
              class="btn-secondary check-button shrink-0"
              :disabled="checkingUpdate"
              @click="handleCheckUpdate"
            >
              <span class="i-ep-refresh text-base" aria-hidden="true"></span>
              {{
                checkingUpdate ? i18nStore.t.settings.checking : i18nStore.t.settings.checkUpdate
              }}
            </button>
          </div>
        </div>
      </section>
    </div>
  </div>
</template>

<style scoped>
/* Compact update buttons; btn-* shortcuts default to full width. */
.check-button {
  width: auto;
  min-height: 38px;
  padding: 0 16px;
}
</style>
