<script setup lang="ts">
/**
 * Settings page shared by both workspaces: workspace switch, language and theme, close
 * behavior, window reset, auto-update preferences and Mortis music storage.
 */
import { useI18nStore } from '@renderer/i18n'
import { useThemeStore, type ThemeMode } from '@renderer/store/theme'
import { useUpdateStore } from '@renderer/store/update'
import { useUserStore } from '@renderer/store/user'
import { useSessionOperation } from '@renderer/composables/useSessionOperation'
import { formatDate } from '@renderer/utils/date'
import type { CloseAction } from '@common/types'
import { mortisWorkspace } from '@renderer/i18n/mortis-workspace'

const route = useRoute()
const router = useRouter()
const i18nStore = useI18nStore()
const themeStore = useThemeStore()
const updates = useUpdateStore()
const userStore = useUserStore()
const operations = useSessionOperation()

const user = computed(() => userStore.currentUser)
const settings = computed(() => i18nStore.t.settings)
const mortis = computed(() => mortisWorkspace[i18nStore.locale])
const isMortis = computed(() => route.meta.workspace === 'mortis')

/** Moves between the diary and music settings, which share this view and its close behavior. */
function switchWorkspace(): void {
  void router.push(isMortis.value ? '/settings' : '/mortis/settings')
}

// Close-app behavior (minimize to tray / quit), loaded from the main process's persisted store.
const closeAction = ref<CloseAction>('tray')
const autoCheck = ref(true)
// Track user edits so a late settings response cannot overwrite a choice made after mount.
let autoCheckChanged = false
let closeActionChanged = false

// Theme choices are rendered as a segmented control; the store persists the choice.
const themeOptions = computed<Array<{ value: ThemeMode; label: string; icon: string }>>(() => [
  { value: 'light', label: settings.value.themeLight, icon: 'i-ep-sunny' },
  { value: 'dark', label: settings.value.themeDark, icon: 'i-ep-moon' },
  { value: 'system', label: settings.value.themeSystem, icon: 'i-ep-monitor' }
])

onMounted(async () => {
  const operation = operations.capture()
  await Promise.allSettled([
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

// Shows the repository host instead of repeating the translated row title.
const repoHost = computed(() => {
  try {
    return new URL(updates.appInfo.repoUrl).host || i18nStore.t.settings.repo
  } catch {
    return i18nStore.t.settings.repo
  }
})

function handleCheckUpdate(): void {
  if (operations.capture().isActive()) void updates.checkForUpdates()
}

function saveAutoCheck(value: string | number | boolean) {
  const operation = operations.capture()
  if (!operation.isActive()) return
  const enabled = value === true
  autoCheckChanged = true
  autoCheck.value = enabled
  void operation.call(() => window.api.setAutoCheck(enabled)).catch(() => undefined)
}

function handleInstallUpdate(): void {
  if (operations.capture().isActive()) void updates.installUpdate()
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
    <section class="setting-group" aria-labelledby="workspace-mode-title">
      <h2 id="workspace-mode-title" class="setting-group-title">{{ mortis.mode }}</h2>
      <div class="setting-list rounded-xl">
        <div class="setting-row flex-wrap">
          <span class="setting-icon bg-accent-tint text-accent-ink" aria-hidden="true"
            ><span class="i-ep-headset"
          /></span>
          <div class="min-w-0 flex-1">
            <p class="setting-title">{{ isMortis ? 'Mortis' : 'Mutsumi' }}</p>
            <p class="setting-desc">{{ mortis.modeHint }}</p>
          </div>
          <button
            type="button"
            class="btn-secondary btn-compact ml-auto"
            data-testid="switch-workspace"
            @click="switchWorkspace"
          >
            {{ isMortis ? mortis.switchToMutsumi : mortis.switchToMortis }}
          </button>
        </div>
      </div>
    </section>
    <MusicStorageSettings v-if="isMortis" />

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
              v-if="updates.appInfo.version"
              class="inline-flex items-center rounded-full border border-solid border-brand-line bg-brand-tint px-2.5 py-1 text-xs font-semibold text-brand-ink"
            >
              v{{ updates.appInfo.version }}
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
          <a
            class="text-link ml-auto"
            :href="updates.appInfo.repoUrl"
            target="_blank"
            rel="noreferrer"
          >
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
                v-if="updates.status.state === 'downloading'"
                class="i-ep-loading inline-block animate-spin text-sm"
                aria-hidden="true"
              ></span>
              {{ updates.statusText || settings.checkUpdateHint }}
            </p>
            <p v-if="updates.needsManualDownload" class="mt-1 setting-desc">
              {{ settings.manualUpdateHint }}
            </p>
          </div>
          <div class="ml-auto flex shrink-0 items-center gap-2">
            <button
              v-if="updates.canInstall"
              type="button"
              class="btn-primary btn-compact check-button"
              :disabled="updates.installPending"
              :aria-busy="updates.installPending"
              @click="handleInstallUpdate"
            >
              {{ updates.installLabel }}
            </button>
            <a
              v-else-if="updates.needsManualDownload && updates.releaseUrl"
              class="btn-secondary btn-compact no-underline"
              :href="updates.releaseUrl"
              target="_blank"
              rel="noreferrer"
            >
              {{ settings.openReleases }}
            </a>
            <button
              v-else
              type="button"
              class="btn-secondary btn-compact check-button"
              :disabled="updates.checking"
              @click="handleCheckUpdate"
            >
              <span class="i-ep-refresh text-base" aria-hidden="true"></span>
              {{ updates.checking ? settings.checking : settings.checkUpdate }}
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
