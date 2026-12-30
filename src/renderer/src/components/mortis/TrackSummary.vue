<script setup lang="ts">
/**
 * One track row: origin badge, title, secondary metadata and duration.
 *
 * The origin is passed explicitly where the row is not a narrowed `MusicTrackDTO`, so a
 * preview candidate and a stored track can share the same presentation.
 */
import { computed } from 'vue'
import type { MusicMetadataSource } from '@common/music'
import { displayMusicTitle, secondaryMusicTitle } from '@common/music-normalize'
import { mortisPages } from '@renderer/i18n/mortis-pages'
import { useI18nStore } from '@renderer/i18n'
import { audioDuration } from './page-state'

const props = defineProps<{
  item: {
    title: string
    rawTitle?: string | null
    originalTitle?: string | null
    translatedTitle?: string | null
    artist: string | null
    album: string | null
    durationSeconds: number | null
    source?: 'local' | 'bilibili'
    sourceUrl?: string | null
    metadataSource?: MusicMetadataSource | null
  }
  source?: 'local' | 'bilibili'
}>()
const emit = defineEmits<{ openSource: [] }>()

const i18n = useI18nStore()
const copy = computed(() => mortisPages[i18n.locale].common)
const origin = computed(() => props.source ?? props.item.source ?? 'local')
const title = computed(() => displayMusicTitle(props.item))
const translated = computed(() => secondaryMusicTitle(props.item))
const detail = computed(() =>
  [props.item.artist, translated.value, props.item.album].filter(Boolean).join(' · ')
)
const rawTitle = computed(() => {
  const raw = props.item.rawTitle?.trim()
  return raw && raw !== title.value ? raw : null
})
const canOpenSource = computed(() => origin.value === 'bilibili' && !!props.item.sourceUrl)
const sourceLabel = computed(() => {
  if (origin.value !== 'bilibili') return null
  switch (props.item.metadataSource) {
    case 'auto':
      return copy.value.metadataAuto
    case 'manual':
      return copy.value.metadataManual
    case 'fallback':
      return copy.value.metadataFallback
    default:
      return null
  }
})
</script>

<template>
  <div class="flex min-w-0 flex-1 items-center gap-3">
    <span
      class="grid h-10 w-10 shrink-0 place-items-center rounded-xl text-lg"
      :class="
        origin === 'local' ? 'bg-brand-tint text-brand-ink' : 'bg-accent-tint text-accent-ink'
      "
      aria-hidden="true"
    >
      <span :class="origin === 'local' ? 'i-ep-headset' : 'i-ep-video-camera'" />
    </span>
    <div class="min-w-0 flex-1">
      <p class="m-0 truncate text-sm font-semibold text-ink" :title="title">
        {{ title }}
      </p>
      <p v-if="detail" class="m-0 mt-0.5 truncate text-xs text-ink-muted" :title="detail">
        {{ detail }}
      </p>
      <button
        v-if="rawTitle && canOpenSource"
        type="button"
        data-testid="mortis-raw-title-link"
        class="m-0 mt-0.5 block max-w-full cursor-pointer truncate border-none bg-transparent p-0 text-left text-[11px] text-ink-muted hover:text-accent-ink"
        :title="`${copy.rawTitle}: ${rawTitle}`"
        :aria-label="`${copy.rawTitle}: ${rawTitle}`"
        @click="emit('openSource')"
      >
        {{ copy.rawTitle }}: {{ rawTitle }}
      </button>
      <p
        v-else-if="rawTitle"
        class="m-0 mt-0.5 max-w-full truncate text-[11px] text-ink-muted"
        :title="`${copy.rawTitle}: ${rawTitle}`"
      >
        {{ copy.rawTitle }}: {{ rawTitle }}
      </p>
      <span
        v-if="sourceLabel"
        class="mt-1 inline-block rounded-full bg-surface-muted px-1.5 py-0.5 text-[10px] font-medium text-ink-muted"
        data-testid="mortis-metadata-source"
      >
        {{ sourceLabel }}
      </span>
    </div>
    <span
      class="shrink-0 rounded-full bg-surface-muted px-2 py-1 text-[11px] font-medium text-ink-muted"
    >
      {{ copy[origin] }}
    </span>
    <span class="min-w-[3.5ch] shrink-0 text-right text-xs tabular-nums text-ink-muted">{{
      audioDuration(item.durationSeconds)
    }}</span>
  </div>
</template>
