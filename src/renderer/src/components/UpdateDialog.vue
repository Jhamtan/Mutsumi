<script setup lang="ts">
/**
 * Global auto-update dialog: download progress, ready-to-install prompt and manual download
 * or install actions, driven by the update store.
 */
import { useI18nStore } from '@renderer/i18n'
import { useUpdateStore } from '@renderer/store/update'

const i18n = useI18nStore()
const updates = useUpdateStore()
const t = computed(() => i18n.t.settings)
// Platform and state decide whether this is a progress notice, a ready-to-install prompt, or a manual download.
const title = computed(() => {
  if (updates.dialog === 'progress') return t.value.updateProgressTitle
  return updates.needsManualDownload ? t.value.manualUpdateTitle : t.value.updateReadyTitle
})
const installHint = computed(() => {
  if (updates.mode === 'restart') return t.value.restartInstallHint
  if (updates.mode === 'quit') return t.value.linuxInstallHint
  return t.value.installHint
})

function closeDialog(): void {
  // Let model-value close the dialog. Element Plus's done callback hides immediately,
  // which can swallow a ready notice arriving in the same render cycle.
  updates.dismissDialog()
}
</script>

<template>
  <el-dialog
    :model-value="updates.dialog !== null"
    :title="title"
    :show-close="!updates.installPending"
    :close-on-click-modal="false"
    :close-on-press-escape="!updates.installPending"
    :before-close="closeDialog"
    width="min(440px, 92vw)"
    append-to-body
  >
    <div v-if="updates.dialog === 'progress'" class="flex flex-col gap-3">
      <div class="flex flex-wrap items-baseline justify-between gap-2">
        <p class="text-sm font-medium text-ink">{{ updates.statusText }}</p>
        <span
          v-if="updates.status.state === 'available'"
          class="text-sm font-semibold tabular-nums text-accent-ink"
          aria-hidden="true"
          >{{ updates.progress }}%</span
        >
      </div>
      <progress
        class="h-2 w-full accent-accent"
        :aria-label="t.updateProgressTitle"
        :value="updates.progress"
        max="100"
      ></progress>
      <p class="text-sm leading-relaxed text-ink-muted">{{ t.downloadBackgroundHint }}</p>
    </div>
    <div v-else-if="updates.dialog === 'ready'" class="flex flex-col gap-2">
      <p class="text-sm font-medium text-ink">{{ updates.statusText }}</p>
      <p v-if="updates.needsManualDownload" class="text-sm leading-relaxed text-ink-muted">
        {{ t.manualUpdateHint }}
      </p>
      <template v-else>
        <p class="text-sm leading-relaxed text-ink-muted">{{ installHint }}</p>
        <p class="text-sm leading-relaxed text-ink-muted">
          {{ updates.installOnQuit ? t.installOnQuitHint : t.deferInstallHint }}
        </p>
      </template>
    </div>

    <template #footer>
      <div v-if="updates.dialog !== null" class="flex flex-wrap justify-end gap-2">
        <button
          type="button"
          class="btn-secondary btn-compact"
          :disabled="updates.installPending"
          data-testid="dismiss-update"
          @click="updates.dismissDialog"
        >
          {{ updates.dialog === 'progress' ? t.downloadInBackground : t.later }}
        </button>
        <a
          v-if="updates.dialog === 'ready' && updates.needsManualDownload && updates.releaseUrl"
          class="btn-primary btn-compact no-underline"
          :href="updates.releaseUrl"
          target="_blank"
          rel="noreferrer"
          @click="updates.dismissDialog"
        >
          {{ t.openReleases }}
        </a>
        <button
          v-else-if="updates.dialog === 'ready' && updates.canInstall"
          type="button"
          class="btn-primary btn-compact"
          :disabled="updates.installPending"
          :aria-busy="updates.installPending"
          data-testid="install-update"
          @click="updates.installUpdate"
        >
          {{ updates.installLabel }}
        </button>
      </div>
    </template>
  </el-dialog>
</template>
