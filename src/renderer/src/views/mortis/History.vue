<script setup lang="ts">
/**
 * Mortis history page: recently played tracks with play counts, replay and a confirmed clear.
 *
 * Entries are paged and their track metadata is shared with the player through the music
 * store, so replaying a row does not need another lookup.
 */
import { computed, onMounted, ref } from 'vue'
import type { MusicHistoryDTO, MusicMetadataDraft, MusicTrackDTO } from '@common/music'
import { mortisError } from '@renderer/i18n/mortis-pages'
import { useMusicStore } from '@renderer/store/music'
import ContentNotice from '@renderer/components/mortis/ContentNotice.vue'
import TrackSummary from '@renderer/components/mortis/TrackSummary.vue'
import TrackMetadataDialog from '@renderer/components/mortis/TrackMetadataDialog.vue'
import { useMortisContent, useMortisList } from '@renderer/components/mortis/page-state'

const music = useMusicStore()
const editingTrack = ref<MusicTrackDTO | null>(null)
const metadataError = ref<string | null>(null)
const { capture, copy, i18n, action, notice, notify, failure, run, confirm } = useMortisContent(
  () => {
    list.reset()
    editingTrack.value = null
    metadataError.value = null
  }
)
const list = useMortisList<MusicHistoryDTO>(
  capture,
  (offset) => window.api.music.listHistory({ limit: 50, offset }),
  (entry) => entry.track.id,
  (entries) => music.rememberTracks(entries.map((entry) => entry.track))
)
const { rows, nextOffset, loading, error, load } = list
const loadError = computed(() =>
  error.value ? mortisError(copy.value, error.value.code, copy.value.history.loadError) : ''
)
const formatter = computed(
  () =>
    new Intl.DateTimeFormat(i18n.locale === 'zh' ? 'zh-CN' : 'en', {
      dateStyle: 'medium',
      timeStyle: 'short'
    })
)

function lastPlayed(value: string) {
  const date = Date.parse(value)
  return Number.isFinite(date) ? copy.value.history.lastPlayed(formatter.value.format(date)) : ''
}

function replay(entry: MusicHistoryDTO) {
  void run(
    'replay',
    (text) => text.common.playError,
    async (operation) => {
      const started = await music.playTracks(
        [entry.track],
        entry.track.id,
        undefined,
        operation.isActive
      )
      if (operation.isActive() && !started) failure(undefined, (text) => text.common.playError)
    }
  )
}

function clearHistory() {
  void run(
    'clear',
    (text) => text.history.clearError,
    async (operation) => {
      const { history } = copy.value
      const approved = await confirm(history.clearConfirm, history.clearTitle, history.clear)
      if (!approved || !operation.isActive()) return
      const response = await operation.call(() => window.api.music.clearHistory())
      if (!operation.isActive() || !response) return
      if (!response.success) {
        failure(response.code, (text) => text.history.clearError)
        return
      }
      list.reset()
      notify('success', (text) => text.history.cleared)
    }
  )
}

function openSource(track: MusicTrackDTO) {
  void run(
    'source',
    (text) => text.common.openSourceError,
    async (operation) => {
      const response = await operation.call(() =>
        window.api.music.openBilibiliSource({ trackId: track.id })
      )
      if (response && !response.success)
        failure(response.code, (text) => text.common.openSourceError)
    }
  )
}

function editMetadata(track: MusicTrackDTO) {
  metadataError.value = null
  editingTrack.value = track
}

function saveMetadata(input: MusicMetadataDraft) {
  const track = editingTrack.value
  if (!track) return
  void run(
    'metadata',
    (text) => text.common.metadataSaveError,
    async (operation) => {
      const response = await operation.call(() =>
        window.api.music.updateMetadata({ trackId: track.id, ...input })
      )
      if (!operation.isActive() || !response) return
      if (!response.success || !response.data) {
        metadataError.value = mortisError(
          copy.value,
          response.code,
          copy.value.common.metadataSaveError
        )
        return
      }
      const updated = response.data
      rows.value = rows.value.map((entry) =>
        entry.track.id === updated.id ? { ...entry, track: updated } : entry
      )
      music.rememberTracks([updated])
      editingTrack.value = null
      notify('success', (text) => text.common.metadataSaved)
    }
  )
}

onMounted(() => {
  void load()
})
</script>

<template>
  <div class="page-container space-y-5">
    <header class="page-head !mb-0">
      <div>
        <p class="eyebrow m-0">{{ copy.history.eyebrow }}</p>
        <h1 class="page-head-title mb-0">{{ copy.history.title }}</h1>
        <p class="page-subtitle mb-0">{{ copy.history.subtitle }}</p>
      </div>
      <button
        type="button"
        data-testid="mortis-clear-history"
        class="btn-danger !min-h-10 !w-auto"
        :disabled="Boolean(action) || !rows.length"
        @click="clearHistory"
      >
        <span class="i-ep-delete" aria-hidden="true" />{{ copy.history.clear }}
      </button>
    </header>
    <ContentNotice :notice="notice" />
    <section class="space-y-3" :aria-label="copy.history.title" :aria-busy="loading">
      <div v-if="loadError" class="flex flex-wrap items-center gap-3">
        <ContentNotice :notice="{ kind: 'error', message: loadError }" />
        <button type="button" class="locale-button" @click="load(error?.append ?? false)">
          {{ copy.common.retry }}
        </button>
      </div>
      <div v-else-if="!loading && !rows.length" class="panel-empty !min-h-44 px-5 py-8">
        <span class="panel-empty-icon" aria-hidden="true"><span class="i-ep-clock" /></span>
        <p class="panel-empty-title m-0">{{ copy.history.empty }}</p>
        <p class="panel-empty-hint m-0 mt-1">{{ copy.history.emptyHint }}</p>
      </div>
      <ul v-if="rows.length" class="app-surface m-0 list-none rounded-2xl p-0">
        <li
          v-for="entry in rows"
          :key="entry.track.id"
          class="flex flex-wrap items-center gap-3 border-0 border-b border-solid border-line px-3 py-3 last:border-0 sm:px-4"
        >
          <TrackSummary
            :item="entry.track"
            class="min-w-45"
            @open-source="openSource(entry.track)"
          />
          <div class="flex min-w-32 flex-col text-xs text-ink-muted">
            <time :datetime="entry.lastPlayedAt">{{ lastPlayed(entry.lastPlayedAt) }}</time>
            <span>{{ copy.history.plays(entry.playCount) }}</span>
          </div>
          <button
            type="button"
            data-testid="mortis-history-replay"
            class="locale-button"
            :aria-label="copy.common.trackAction(copy.history.replay, entry.track.title)"
            :disabled="Boolean(action)"
            @click="replay(entry)"
          >
            {{ copy.history.replay }}
          </button>
          <button
            type="button"
            data-testid="mortis-history-edit-metadata"
            class="locale-button"
            :aria-label="copy.common.trackAction(copy.common.metadataEdit, entry.track.title)"
            :disabled="Boolean(action)"
            @click="editMetadata(entry.track)"
          >
            <span class="i-ep-edit" aria-hidden="true" />
          </button>
        </li>
      </ul>
      <p v-if="loading" class="m-0 text-sm text-ink-muted" role="status">
        {{ copy.common.loading }}
      </p>
      <button
        v-if="nextOffset !== null && !error"
        type="button"
        class="btn-secondary !min-h-9 !w-auto"
        :disabled="loading || Boolean(action)"
        @click="load(true)"
      >
        {{ copy.common.loadMore }}
      </button>
    </section>
    <TrackMetadataDialog
      :track="editingTrack"
      :busy="action === 'metadata'"
      :error="metadataError"
      @save="saveMetadata"
      @close="editingTrack = null"
    />
  </div>
</template>
