<script setup lang="ts">
/**
 * Mortis library page: paged search over stored tracks, local import, selection-driven
 * playback, playlist insertion and removal.
 *
 * Selection is capped so a queue or playlist request stays within the backend limit, and
 * removal refreshes playlists and the live queue as well, because deleting a track also
 * drops it from saved playlists and stops it if it is playing.
 */
import { computed, onMounted, ref, shallowRef } from 'vue'
import type { MusicImportResult, MusicMetadataDraft, MusicTrackDTO } from '@common/music'
import { mortisError } from '@renderer/i18n/mortis-pages'
import { useMusicStore } from '@renderer/store/music'
import ContentNotice from '@renderer/components/mortis/ContentNotice.vue'
import PlaylistDestination from '@renderer/components/mortis/PlaylistDestination.vue'
import TrackSummary from '@renderer/components/mortis/TrackSummary.vue'
import TrackMetadataDialog from '@renderer/components/mortis/TrackMetadataDialog.vue'
import { useMortisContent, useMortisList } from '@renderer/components/mortis/page-state'

const pageSize = 50
const selectionLimit = 1_000
const music = useMusicStore()
const query = ref('')
const appliedQuery = ref('')
const selected = shallowRef(new Set<number>())
const choosing = ref(false)
const report = shallowRef<MusicImportResult | null>(null)
const editingTrack = ref<MusicTrackDTO | null>(null)
const metadataError = ref<string | null>(null)
const { capture, copy, action, notice, notify, failure, run, confirm } = useMortisContent(() => {
  list.reset()
  query.value = appliedQuery.value = ''
  report.value = null
  editingTrack.value = null
  metadataError.value = null
  clearSelection()
})
const list = useMortisList<MusicTrackDTO>(
  capture,
  (offset) =>
    window.api.music.listTracks({
      limit: pageSize,
      offset,
      ...(appliedQuery.value ? { query: appliedQuery.value } : {})
    }),
  (track) => track.id,
  (tracks) => music.rememberTracks(tracks)
)
const { rows, nextOffset, loading, error, load } = list
const selectedTracks = computed(() => rows.value.filter((track) => selected.value.has(track.id)))
const allSelected = computed(
  () =>
    rows.value.length > 0 &&
    rows.value.slice(0, selectionLimit).every((track) => selected.value.has(track.id))
)
const loadError = computed(() =>
  error.value ? mortisError(copy.value, error.value.code, copy.value.library.loadError) : ''
)

function clearSelection() {
  selected.value = new Set()
  choosing.value = false
}

function search() {
  if (!capture().isActive() || action.value) return
  appliedQuery.value = query.value.trim()
  clearSelection()
  void load()
}

/**
 * Applies a checkbox toggle without trusting the browser's default.
 *
 * The checked state is refused when the cap is reached, so the visual state and the
 * selection set can never disagree.
 */
function select(trackId: number, event: Event) {
  if (!capture().isActive() || action.value) return
  const checkbox = event.target as HTMLInputElement
  const next = new Set(selected.value)
  if (checkbox.checked) {
    if (!next.has(trackId) && next.size >= selectionLimit) {
      checkbox.checked = false
      notify('info', (text) => text.library.selectionLimit(selectionLimit))
      return
    }
    next.add(trackId)
  } else next.delete(trackId)
  selected.value = next
  if (!next.size) choosing.value = false
}

function selectLoaded(event: Event) {
  if (!capture().isActive() || action.value) return
  if (!(event.target as HTMLInputElement).checked) {
    clearSelection()
    return
  }
  selected.value = new Set(rows.value.slice(0, selectionLimit).map((track) => track.id))
  if (rows.value.length > selectionLimit)
    notify('info', (text) => text.library.selectionLimit(selectionLimit))
}

function importAudio(kind: 'files' | 'folder') {
  void run(
    'import',
    (text) => text.library.importError,
    async (operation) => {
      report.value = null
      const response = await operation.call(() => window.api.music.importTracks({ kind }))
      if (!operation.isActive() || !response) return
      if (!response.success || !response.data) {
        failure(response.code, (text) => text.library.importError)
        return
      }
      if (response.data.cancelled) {
        notify('info', (text) => text.library.cancelled)
        return
      }
      report.value = response.data
      music.rememberTracks([...response.data.imported, ...response.data.duplicates])
      clearSelection()
      await load()
    }
  )
}

function play(tracks: MusicTrackDTO[]) {
  if (!tracks.length) return
  void run(
    'play',
    (text) => text.common.playError,
    async (operation) => {
      const started = await music.playTracks(tracks, tracks[0].id, undefined, operation.isActive)
      if (operation.isActive() && !started) failure(undefined, (text) => text.common.playError)
    }
  )
}

function chooseDestination() {
  if (!selectedTracks.value.length) return
  void run(
    'destination',
    (text) => text.playlists.loadError,
    async () => {
      choosing.value = true
      await music.refreshPlaylists()
    }
  )
}

function addToPlaylist(playlistId: number) {
  const trackIds = selectedTracks.value.map((track) => track.id)
  if (!trackIds.length) return
  void run(
    'add',
    (text) => text.library.addError,
    async (operation) => {
      const response = await operation.call(() =>
        window.api.music.addToPlaylist({ playlistId, trackIds })
      )
      if (!operation.isActive() || !response) return
      if (!response.success) {
        failure(response.code, (text) => text.library.addError)
        return
      }
      choosing.value = false
      notify('success', (text) => text.library.added)
      try {
        await music.refreshPlaylists()
      } catch {
        if (operation.isActive()) notify('warning', (text) => text.common.refreshError)
      }
    }
  )
}

function removeSelected() {
  const trackIds = selectedTracks.value.map((track) => track.id)
  if (!trackIds.length) return
  void run(
    'remove',
    (text) => text.library.removeError,
    async (operation) => {
      const { library } = copy.value
      const approved = await confirm(
        library.removeConfirm(trackIds.length),
        library.removeTitle,
        library.removeSelected
      )
      if (!approved || !operation.isActive()) return
      const response = await operation.call(() => window.api.music.removeTracks({ trackIds }))
      if (!operation.isActive() || !response) return
      if (!response.success || !response.data) {
        failure(response.code, (text) => text.library.removeError)
        return
      }
      const { removed, filesRetained } = response.data
      notify(filesRetained ? 'warning' : 'success', (text) =>
        [text.library.removed(removed), filesRetained ? text.library.retained(filesRetained) : '']
          .filter(Boolean)
          .join(' ')
      )
      clearSelection()
      // Removing a saved track invalidates playlists and the live playback queue, not just this page.
      const refresh = await Promise.allSettled([
        load(),
        music.refreshPlaylists(),
        music.refreshPlayback()
      ])
      if (operation.isActive() && refresh.some((result) => result.status === 'rejected')) {
        notify('warning', (text) =>
          [
            text.library.removed(removed),
            filesRetained ? text.library.retained(filesRetained) : '',
            text.common.refreshError
          ]
            .filter(Boolean)
            .join(' ')
        )
      }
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
      rows.value = rows.value.map((track) => (track.id === updated.id ? updated : track))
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
        <p class="eyebrow m-0">{{ copy.library.eyebrow }}</p>
        <h1 class="page-head-title mb-0">{{ copy.library.title }}</h1>
        <p class="page-subtitle mb-0">{{ copy.library.subtitle }}</p>
      </div>
      <div class="flex flex-wrap gap-2">
        <button
          type="button"
          data-testid="mortis-import-files"
          class="btn-primary !min-h-10 !w-auto"
          :disabled="Boolean(action)"
          @click="importAudio('files')"
        >
          <span class="i-ep-upload" aria-hidden="true" />{{ copy.library.importFiles }}
        </button>
        <button
          type="button"
          data-testid="mortis-import-folder"
          class="btn-secondary !min-h-10 !w-auto"
          :disabled="Boolean(action)"
          @click="importAudio('folder')"
        >
          <span class="i-ep-folder-opened" aria-hidden="true" />{{ copy.library.importFolder }}
        </button>
      </div>
    </header>

    <form
      class="app-surface flex flex-wrap items-end gap-3 rounded-2xl p-4"
      data-testid="mortis-library-search"
      @submit.prevent="search"
    >
      <label class="flex min-w-50 flex-1 flex-col gap-1.5 text-xs font-semibold text-ink">
        {{ copy.library.searchLabel }}
        <input
          v-model="query"
          type="search"
          maxlength="120"
          data-testid="mortis-library-query"
          :placeholder="copy.library.searchPlaceholder"
          class="min-h-10 rounded-xl border border-solid border-line bg-surface px-3 text-sm text-ink placeholder:text-ink-muted"
        />
      </label>
      <button type="submit" class="btn-secondary !min-h-10 !w-auto" :disabled="Boolean(action)">
        <span class="i-ep-search" aria-hidden="true" />{{ copy.common.search }}
      </button>
    </form>

    <ContentNotice :notice="notice" />
    <div v-if="report" class="app-surface space-y-2 rounded-xl p-4 text-sm text-ink-muted">
      <p class="m-0 font-medium text-ink" role="status">
        {{
          copy.library.importResult(
            report.imported.length,
            report.duplicates.length,
            report.issues.length
          )
        }}
      </p>
      <p v-if="report.truncated" class="m-0">{{ copy.library.importTruncated }}</p>
      <details v-if="report.issues.length">
        <summary class="cursor-pointer">{{ copy.library.importIssues }}</summary>
        <ul class="mb-0 pl-5">
          <li v-for="({ name, code }, index) in report.issues" :key="index" class="break-words">
            {{ name }} — {{ mortisError(copy, code, copy.library.importError) }}
          </li>
        </ul>
      </details>
    </div>

    <section class="space-y-3" :aria-label="copy.library.title" :aria-busy="loading">
      <div v-if="loadError" class="flex flex-wrap items-center gap-3">
        <ContentNotice :notice="{ kind: 'error', message: loadError }" />
        <button type="button" class="locale-button" @click="load(error?.append ?? false)">
          {{ copy.common.retry }}
        </button>
      </div>
      <div v-else-if="!loading && !rows.length" class="panel-empty !min-h-44 px-5 py-8">
        <span class="panel-empty-icon" aria-hidden="true"><span class="i-ep-files" /></span>
        <p class="panel-empty-title m-0">
          {{ appliedQuery ? copy.library.noMatches : copy.library.empty }}
        </p>
        <p class="panel-empty-hint m-0 mt-1">
          {{ appliedQuery ? copy.library.noMatchesHint : copy.library.emptyHint }}
        </p>
      </div>
      <div v-if="rows.length" class="app-surface rounded-2xl">
        <div
          class="flex flex-wrap items-center justify-between gap-3 bg-surface-muted px-3 py-3 rounded-t-2xl sm:px-4"
        >
          <label class="flex items-center gap-2 text-sm text-ink">
            <input
              type="checkbox"
              data-testid="mortis-select-loaded"
              :checked="allSelected"
              :indeterminate="selected.size > 0 && !allSelected"
              :disabled="Boolean(action)"
              class="accent-brand"
              @change="selectLoaded"
            />{{ copy.library.selectLoaded }}
          </label>
          <div class="flex flex-wrap items-center gap-2">
            <span class="px-1 text-xs text-ink-muted" aria-live="polite">{{
              copy.library.selected(selectedTracks.length)
            }}</span>
            <button
              type="button"
              data-testid="mortis-play-selected"
              class="locale-button disabled:opacity-50"
              :disabled="Boolean(action) || !selectedTracks.length"
              @click="play(selectedTracks)"
            >
              {{ copy.library.playSelected }}
            </button>
            <button
              type="button"
              data-testid="mortis-add-selected"
              class="locale-button disabled:opacity-50"
              :disabled="Boolean(action) || !selectedTracks.length"
              @click="chooseDestination"
            >
              {{ copy.common.addToPlaylist }}
            </button>
            <button
              type="button"
              data-testid="mortis-remove-selected"
              class="btn-danger !min-h-9 !w-auto !px-3"
              :disabled="Boolean(action) || !selectedTracks.length"
              @click="removeSelected"
            >
              {{ copy.library.removeSelected }}
            </button>
          </div>
        </div>
        <PlaylistDestination
          v-if="choosing"
          class="m-3"
          :playlists="music.playlists"
          :busy="Boolean(action)"
          @save="addToPlaylist"
          @cancel="choosing = false"
        />
        <ul class="m-0 list-none p-0">
          <li
            v-for="track in rows"
            :key="track.id"
            data-testid="mortis-library-track"
            class="flex flex-wrap items-center gap-3 border-0 border-t border-solid border-line px-3 py-3 sm:px-4"
          >
            <input
              type="checkbox"
              :aria-label="copy.library.selectTrack(track.title)"
              :checked="selected.has(track.id)"
              :disabled="Boolean(action)"
              class="accent-brand"
              @change="select(track.id, $event)"
            />
            <TrackSummary :item="track" class="min-w-40" @open-source="openSource(track)" />
            <div class="flex items-center gap-2">
              <button
                type="button"
                class="locale-button"
                :aria-label="copy.common.trackAction(copy.common.play, track.title)"
                :disabled="Boolean(action)"
                @click="play([track])"
              >
                {{ copy.common.play }}
              </button>
              <button
                v-if="track.source === 'bilibili'"
                type="button"
                class="locale-button"
                :aria-label="copy.common.trackAction(copy.common.openSource, track.title)"
                :disabled="Boolean(action)"
                @click="openSource(track)"
              >
                {{ copy.common.openSource }}
              </button>
              <button
                type="button"
                data-testid="mortis-track-edit"
                class="locale-button"
                :aria-label="copy.common.trackAction(copy.common.metadataEdit, track.title)"
                :disabled="Boolean(action)"
                @click="editMetadata(track)"
              >
                {{ copy.common.metadataOpen }}
              </button>
            </div>
          </li>
        </ul>
      </div>
      <p v-if="loading || action === 'import'" class="m-0 text-sm text-ink-muted" role="status">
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
