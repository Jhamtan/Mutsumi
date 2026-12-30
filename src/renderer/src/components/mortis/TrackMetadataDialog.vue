<script setup lang="ts">
/**
 * Manual metadata editor for a saved track.
 *
 * Automatic recognition is only a guess, so the dialog always shows the preserved raw
 * title and the uncertainty hint. Quick-fill buttons copy one title field into the other;
 * both names are still validated together because either side may be the original song.
 */
import { computed, nextTick, ref, watch } from 'vue'
import type { MusicMetadataDraft, MusicMetadataFields } from '@common/music'
import { useI18nStore } from '@renderer/i18n'
import { mortisPages } from '@renderer/i18n/mortis-pages'

const props = defineProps<{
  track: (MusicMetadataFields & { id?: number }) | null
  busy?: boolean
  error?: string | null
}>()
const emit = defineEmits<{
  save: [input: MusicMetadataDraft]
  close: []
}>()
const i18n = useI18nStore()
const copy = computed(() => mortisPages[i18n.locale].common)
const original = ref('')
const translated = ref('')
const artist = ref('')
const validationError = ref(false)
const dialog = ref<HTMLFormElement | null>(null)
let returnFocus: HTMLElement | null = null
const missingTitle = computed(() => validationError.value && copy.value.metadataRequired)

watch(
  () => props.track,
  (track, previous) => {
    validationError.value = false
    original.value = track?.originalTitle ?? track?.title ?? ''
    translated.value = track?.translatedTitle ?? original.value
    artist.value = track?.artist ?? ''
    if (track && !previous) {
      // Restore focus to the opener after Escape, Cancel, or a successful save.
      returnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null
      void nextTick(() => dialog.value?.focus())
    } else if (!track && previous) {
      returnFocus?.focus()
      returnFocus = null
    }
  },
  { immediate: true }
)
const active = computed(() => !!props.track)
watch(active, (isActive) => {
  document.body.style.overflow = isActive ? 'hidden' : ''
})
onBeforeUnmount(() => {
  document.body.style.overflow = ''
})

function close(): void {
  if (!props.busy) emit('close')
}

function syncFromOriginal(): void {
  translated.value = original.value.trim()
  validationError.value = false
}

function syncFromTranslated(): void {
  original.value = translated.value.trim()
  validationError.value = false
}

function submit(): void {
  const track = props.track
  if (!track || props.busy) return
  const originalTitle = original.value.trim()
  const translatedTitle = translated.value.trim()
  if (!originalTitle && !translatedTitle) {
    validationError.value = true
    return
  }
  validationError.value = false
  emit('save', {
    originalTitle,
    translatedTitle,
    artist: artist.value.trim() || null
  })
}
</script>

<template>
  <Teleport to="body">
    <div
      v-if="track"
      class="fixed inset-0 z-50 flex items-center justify-center bg-[var(--mt-overlay)] p-4"
      @click.self="close"
    >
      <form
        role="dialog"
        aria-modal="true"
        :aria-label="copy.metadataEditTitle"
        data-testid="mortis-metadata-dialog"
        class="max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-2xl border border-solid border-line bg-surface p-5 text-ink shadow-raised"
        tabindex="-1"
        @submit.prevent="submit"
        @keydown.esc.stop="close"
      >
        <div class="mb-4 flex items-start justify-between gap-3">
          <div class="min-w-0">
            <h2 class="m-0 text-base font-semibold text-ink">{{ copy.metadataEditTitle }}</h2>
            <p class="mt-1 mb-0 text-xs text-ink-muted">{{ copy.metadataHint }}</p>
          </div>
          <button
            type="button"
            class="locale-button !px-2"
            :aria-label="copy.cancel"
            :disabled="Boolean(busy)"
            @click="close"
          >
            <span class="i-ep-close" aria-hidden="true" />
          </button>
        </div>

        <div v-if="track.rawTitle" class="mb-4 rounded-xl bg-surface-muted p-3">
          <p class="m-0 text-xs font-semibold text-ink-muted">{{ copy.rawTitle }}</p>
          <p class="mt-1 mb-0 break-words text-sm text-ink" data-testid="mortis-raw-title">
            {{ track.rawTitle }}
          </p>
        </div>
        <p
          v-if="track.metadataSource === 'manual'"
          class="mt-0 mb-4 text-xs text-accent-ink"
          data-testid="mortis-manual-protection"
        >
          {{ copy.metadataManualProtection }}
        </p>

        <div class="flex flex-col gap-3">
          <label class="flex flex-col gap-1.5 text-xs font-semibold text-ink">
            {{ copy.originalTitleLabel }}
            <input
              v-model="original"
              data-testid="mortis-metadata-original"
              maxlength="500"
              :disabled="Boolean(busy)"
              class="min-h-10 rounded-xl border border-solid border-line bg-surface px-3 text-sm text-ink"
            />
          </label>
          <div class="flex flex-wrap gap-2">
            <button
              type="button"
              class="locale-button !px-2.5"
              data-testid="mortis-metadata-sync-original"
              :disabled="Boolean(busy) || !original.trim()"
              @click="syncFromOriginal"
            >
              {{ copy.copyOriginal }}
            </button>
          </div>
          <label class="flex flex-col gap-1.5 text-xs font-semibold text-ink">
            {{ copy.translatedTitleLabel }}
            <input
              v-model="translated"
              data-testid="mortis-metadata-translated"
              maxlength="500"
              :disabled="Boolean(busy)"
              class="min-h-10 rounded-xl border border-solid border-line bg-surface px-3 text-sm text-ink"
            />
          </label>
          <div class="flex flex-wrap gap-2">
            <button
              type="button"
              class="locale-button !px-2.5"
              data-testid="mortis-metadata-sync-translated"
              :disabled="Boolean(busy) || !translated.trim()"
              @click="syncFromTranslated"
            >
              {{ copy.copyTranslated }}
            </button>
          </div>
          <label class="flex flex-col gap-1.5 text-xs font-semibold text-ink">
            {{ copy.artistLabel }}
            <input
              v-model="artist"
              data-testid="mortis-metadata-artist"
              maxlength="200"
              :placeholder="copy.artistPlaceholder"
              :disabled="Boolean(busy)"
              class="min-h-10 rounded-xl border border-solid border-line bg-surface px-3 text-sm text-ink placeholder:text-ink-muted"
            />
          </label>
        </div>

        <p
          v-if="missingTitle || error"
          class="mt-3 mb-0 text-xs text-danger-ink"
          role="alert"
          data-testid="mortis-metadata-error"
        >
          {{ missingTitle || error }}
        </p>

        <div class="mt-5 flex flex-wrap justify-end gap-2">
          <button
            type="button"
            class="btn-secondary !min-h-9 !w-auto !px-3"
            :disabled="Boolean(busy)"
            @click="close"
          >
            {{ copy.cancel }}
          </button>
          <button
            type="submit"
            class="btn-primary !min-h-9 !w-auto !px-3"
            data-testid="mortis-metadata-save"
            :disabled="Boolean(busy)"
          >
            {{ busy ? copy.saving : copy.confirm }}
          </button>
        </div>
      </form>
    </div>
  </Teleport>
</template>
