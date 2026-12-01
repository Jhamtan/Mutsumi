<script setup lang="ts">
import { useI18nStore } from '@renderer/store/i18n'
import { useThemeStore, type ThemeMode } from '@renderer/store/theme'
import { useUserStore } from '@renderer/store/user'
import { useSessionOperation } from '@renderer/composables/useSessionOperation'
import { formatDate } from '@renderer/utils/date'
import type { CloseAction, UpdateInfoDTO, UpdateStatusDTO } from '@common/types'

const i18nStore = useI18nStore()
const themeStore = useThemeStore()
const userStore = useUserStore()
const operations = useSessionOperation()

const user = computed(() => userStore.currentUser)
const settings = computed(() => i18nStore.t.settings)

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

// Theme choices are rendered as a segmented control; the store persists the choice.
const themeOptions = computed<Array<{ value: ThemeMode; label: string; icon: string }>>(() => [
  { value: 'light', label: settings.value.themeLight, icon: 'i-ep-sunny' },
  { value: 'dark', label: settings.value.themeDark, icon: 'i-ep-moon' },
  { value: 'system', label: settings.value.themeSystem, icon: 'i-ep-monitor' }
])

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

// Shows the repository host instead of repeating the translated row title.
const repoHost = computed(() => {
  try {
    return new URL(appInfo.value.repoUrl).host || i18nStore.t.settings.repo
  } catch {
    return i18nStore.t.settings.repo
  }
})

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

// The main process resizes and centers the window, then persists the new geometry.
const resettingWindow = ref(false)

async function handleResetWindowSize(): Promise<void> {
  const operation = operations.capture()
  if (!operation.isActive() || resettingWindow.value) return
  resettingWindow.value = true
  try {
    const response = await operation.call(() => window.api.resetWindowSize())
    if (!operation.isActive()) return
    if (response?.success) ElMessage.success(settings.value.resetWindowSizeSuccess)
    else ElMessage.error(settings.value.resetWindowSizeFail)
  } catch {
    if (operation.isActive()) ElMessage.error(settings.value.resetWindowSizeFail)
  } finally {
    resettingWindow.value = false
  }
}
</script>

<template>
  <div class="page-container">
    <!-- Account -->
    <section class="setting-group">
      <h2 class="setting-group-title">{{ settings.account }}</h2>
      <div class="setting-list">
        <div class="setting-row">
          <span class="setting-icon" aria-hidden="true"><span class="i-ep-user"></span></span>
          <p class="min-w-0 flex-1 setting-title">{{ settings.name }}</p>
          <span class="setting-value max-w-[60%] truncate">{{ user?.name }}</span>
        </div>
        <div class="setting-row">
          <span class="setting-icon" aria-hidden="true"><span class="i-ep-message"></span></span>
          <p class="min-w-0 flex-1 setting-title">{{ settings.email }}</p>
          <span class="setting-value max-w-[60%] truncate">{{ user?.email }}</span>
        </div>
        <div class="setting-row">
          <span class="setting-icon" aria-hidden="true"><span class="i-ep-clock"></span></span>
          <p class="min-w-0 flex-1 setting-title">{{ settings.joined }}</p>
          <span class="setting-value">
            {{ user ? formatDate(user.createdAt, i18nStore.locale) : '' }}
          </span>
        </div>
      </div>
      <p class="mt-2 px-1.5 text-xs text-ink-soft">{{ settings.accountHint }}</p>
    </section>

    <!-- Appearance and preferences -->
    <section class="setting-group">
      <h2 class="setting-group-title">{{ settings.appearance }}</h2>
      <div class="setting-list">
        <div class="setting-row flex-wrap">
          <span class="setting-icon" aria-hidden="true"><span class="i-ep-brush"></span></span>
          <div class="min-w-0 flex-1">
            <p class="setting-title">{{ settings.theme }}</p>
            <p class="setting-desc">{{ settings.themeHint }}</p>
          </div>
          <div
            class="theme-switch ml-auto inline-flex gap-1 rounded-xl border border-solid border-line bg-surface-muted p-1"
            role="radiogroup"
            :aria-label="settings.theme"
          >
            <button
              v-for="option in themeOptions"
              :key="option.value"
              type="button"
              role="radio"
              :aria-checked="themeStore.mode === option.value"
              class="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg border-none px-3 text-xs font-semibold transition-colors"
              :class="
                themeStore.mode === option.value
                  ? 'bg-brand-tint text-brand-ink'
                  : 'bg-transparent text-ink-muted hover:text-ink'
              "
              @click="themeStore.setMode(option.value)"
            >
              <span :class="option.icon" aria-hidden="true"></span>
              {{ option.label }}
            </button>
          </div>
        </div>

        <div class="setting-row">
          <span class="setting-icon" aria-hidden="true">
            <span class="i-ep-chat-dot-round"></span>
          </span>
          <div class="min-w-0 flex-1">
            <p class="setting-title">{{ settings.language }}</p>
            <p class="setting-desc">{{ settings.languageHint }}</p>
          </div>
          <button type="button" class="locale-button ml-auto" @click="i18nStore.toggleLocale()">
            <span class="i-carbon-language text-base" aria-hidden="true"></span>
            {{ i18nStore.t.common.switchLanguage }}
          </button>
        </div>

        <div class="setting-row flex-wrap">
          <span class="setting-icon" aria-hidden="true">
            <span class="i-ep-switch-button"></span>
          </span>
          <div class="min-w-0 flex-1">
            <p class="setting-title">{{ settings.closeBehavior }}</p>
            <p class="setting-desc">{{ settings.closeBehaviorHint }}</p>
          </div>
          <el-radio-group v-model="closeAction" class="ml-auto" @change="saveCloseAction">
            <el-radio value="tray">{{ i18nStore.t.close.tray }}</el-radio>
            <el-radio value="quit">{{ i18nStore.t.close.quit }}</el-radio>
          </el-radio-group>
        </div>

        <div class="setting-row">
          <span class="setting-icon" aria-hidden="true">
            <span class="i-ep-full-screen"></span>
          </span>
          <div class="min-w-0 flex-1">
            <p class="setting-title">{{ settings.windowSize }}</p>
            <p class="setting-desc">{{ settings.windowSizeHint }}</p>
          </div>
          <button
            type="button"
            class="btn-secondary btn-compact ml-auto"
            data-testid="reset-window-size"
            :disabled="resettingWindow"
            @click="handleResetWindowSize"
          >
            <span class="i-ep-refresh-left text-base" aria-hidden="true"></span>
            {{ settings.resetWindowSize }}
          </button>
        </div>
      </div>
    </section>

    <!-- About and updates -->
    <section class="setting-group">
      <h2 class="setting-group-title">{{ settings.aboutSection }}</h2>
      <div class="setting-list">
        <div class="setting-row">
          <span class="setting-icon"><span class="i-ep-info-filled"></span></span>
          <p class="min-w-0 flex-1 setting-title">{{ settings.version }}</p>
          <div class="ml-auto flex items-center gap-2">
            <span
              v-if="appInfo.version"
              class="inline-flex items-center rounded-full border border-solid border-brand-line bg-brand-tint px-2.5 py-1 text-xs font-semibold text-brand-ink"
            >
              v{{ appInfo.version }}
            </span>
            <span
              class="inline-flex items-center rounded-full border border-solid border-line bg-surface-muted px-2.5 py-1 text-xs font-semibold text-ink-muted"
            >
              GPL-3.0
            </span>
          </div>
        </div>

        <div class="setting-row">
          <span class="setting-icon" aria-hidden="true"><span class="i-ep-link"></span></span>
          <div class="min-w-0 flex-1">
            <p class="setting-title">{{ settings.repo }}</p>
            <p class="setting-desc">{{ settings.repoHint }}</p>
          </div>
          <a class="text-link ml-auto" :href="appInfo.repoUrl" target="_blank" rel="noreferrer">
            {{ repoHost }}
            <span class="i-ep-top-right text-xs" aria-hidden="true"></span>
          </a>
        </div>

        <div class="setting-row">
          <span class="setting-icon" aria-hidden="true"><span class="i-ep-refresh"></span></span>
          <div class="min-w-0 flex-1">
            <p class="setting-title">{{ settings.autoCheck }}</p>
            <p class="setting-desc">{{ settings.autoCheckHint }}</p>
          </div>
          <el-switch v-model="autoCheck" class="ml-auto" @change="saveAutoCheck" />
        </div>

        <div class="setting-row flex-wrap">
          <span class="setting-icon" aria-hidden="true"><span class="i-ep-download"></span></span>
          <div class="min-w-0 flex-1">
            <p class="setting-title">{{ settings.checkUpdate }}</p>
            <p class="setting-desc flex items-center gap-1.5">
              <span
                v-if="updateStatus.state === 'downloading'"
                class="i-ep-loading inline-block animate-spin text-sm"
                aria-hidden="true"
              ></span>
              {{ statusText || settings.checkUpdateHint }}
            </p>
          </div>
          <div class="ml-auto flex shrink-0 items-center gap-2">
            <button
              v-if="updateStatus.state === 'downloaded'"
              type="button"
              class="btn-primary btn-compact check-button"
              @click="handleInstallUpdate"
            >
              {{ settings.restartInstall }}
            </button>
            <button
              v-else
              type="button"
              class="btn-secondary btn-compact check-button"
              :disabled="checkingUpdate"
              @click="handleCheckUpdate"
            >
              <span class="i-ep-refresh text-base" aria-hidden="true"></span>
              {{ checkingUpdate ? settings.checking : settings.checkUpdate }}
            </button>
          </div>
        </div>
      </div>
    </section>
  </div>
</template>

<style scoped>
/* Let the segmented theme control shrink gracefully on narrow windows. */
.theme-switch {
  max-width: 100%;
}

@media (max-width: 560px) {
  .theme-switch {
    width: 100%;
    justify-content: space-between;
  }
}
</style>
