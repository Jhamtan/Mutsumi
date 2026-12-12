<script setup lang="ts">
/**
 * One track row: origin badge, title, secondary metadata and duration.
 *
 * The origin is passed explicitly where the row is not a narrowed `MusicTrackDTO`, so a
 * preview candidate and a stored track can share the same presentation.
 */
import { computed } from 'vue'
import { mortisPages } from '@renderer/i18n/mortis-pages'
import { useI18nStore } from '@renderer/i18n'
import { audioDuration } from './page-state'

const props = defineProps<{
  item: {
    title: string
    artist: string | null
    album: string | null
    durationSeconds: number | null
    source?: 'local' | 'bilibili'
  }
  source?: 'local' | 'bilibili'
}>()

const i18n = useI18nStore()
const copy = computed(() => mortisPages[i18n.locale].common)
const origin = computed(() => props.source ?? props.item.source ?? 'local')
const detail = computed(() => [props.item.artist, props.item.album].filter(Boolean).join(' · '))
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
      <p class="m-0 truncate text-sm font-semibold text-ink" :title="item.title">
        {{ item.title }}
      </p>
      <p v-if="detail" class="m-0 mt-0.5 truncate text-xs text-ink-muted" :title="detail">
        {{ detail }}
      </p>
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
