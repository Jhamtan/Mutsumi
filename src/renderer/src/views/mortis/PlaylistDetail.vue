<script setup lang="ts">
/**
 * Mortis playlist detail: ordered tracks plus rename, reorder, removal and deletion.
 *
 * The playlist is loaded from the interactive list endpoint so membership and names come
 * from one source. Only custom playlists can be edited; reordering always submits the full
 * membership in the new order, which is what the backend validates against.
 */
import { computed, ref, shallowRef, watch } from 'vue'
import { useRouter } from 'vue-router'
import type { MusicMetadataDraft, MusicPlaylistDTO, MusicTrackDTO } from '@common/music'
import { mortisError } from '@renderer/i18n/mortis-pages'
import { useMusicStore } from '@renderer/store/music'
import ContentNotice from '@renderer/components/mortis/ContentNotice.vue'
import TrackSummary from '@renderer/components/mortis/TrackSummary.vue'
import TrackMetadataDialog from '@renderer/components/mortis/TrackMetadataDialog.vue'
import {
  latestMortisRequest,
  orderedPlaylistTracks,
  playlistLabel,
  useMortisContent
} from '@renderer/components/mortis/page-state'
import type { PageMessage } from '@renderer/components/mortis/page-state'

const props = defineProps<{ playlistId: string }>()
const router = useRouter()
const music = useMusicStore()
const playlist = shallowRef<MusicPlaylistDTO | null>(null)
const tracks = shallowRef<MusicTrackDTO[]>([])
const loading = ref(false)
const missing = ref(false)
const loadError = shallowRef<{ code?: string; fallback: PageMessage } | null>(null)
const editingName = ref(false)
const name = ref('')
const editingTrack = ref<MusicTrackDTO | null>(null)
const metadataError = ref<string | null>(null)
const { copy, capture, action, notice, notify, failure, run, confirm, reset } = useMortisContent(
  () => {
    requests.clear()
    playlist.value = null
    tracks.value = []
    loading.value = false
    missing.value = false
    loadError.value = null
    editingName.value = false
    name.value = ''
    editingTrack.value = null
    metadataError.value = null
  }
)
const requests = latestMortisRequest(capture)
const title = computed(() =>
  playlist.value ? playlistLabel(playlist.value, copy.value) : copy.value.playlists.detail
)
const error = computed(() =>
  loadError.value
    ? mortisError(copy.value, loadError.value.code, loadError.value.fallback(copy.value))
    : ''
)
const canEdit = computed(() => playlist.value?.kind === 'custom')

async function load() {
  const operation = requests.start()
  if (!operation.isActive()) return
  missing.value = false
  loadError.value = null
  const id = /^\d+$/.test(props.playlistId) ? Number(props.playlistId) : NaN
  if (!Number.isSafeInteger(id) || id < 1) {
    missing.value = true
    return
  }
  loading.value = true
  let fallback: PageMessage = (text) => text.playlists.loadError
  try {
    const response = await operation.call(() => window.api.music.listPlaylists())
    if (!operation.isActive() || !response) return
    if (!response.success || !response.data) {
      loadError.value = { code: response.code, fallback }
      return
    }
    const found = response.data.find((item) => item.id === id)
    if (!found) {
      playlist.value = null
      tracks.value = []
      missing.value = true
      return
    }
    playlist.value = found
    tracks.value = []
    if (!found.trackIds.length) return
    fallback = (text) => text.playlists.trackError
    const loaded = await operation.call(() =>
      window.api.music.getTracks({ trackIds: found.trackIds })
    )
    if (!operation.isActive() || !loaded) return
    if (!loaded.success || !loaded.data) {
      loadError.value = { code: loaded.code, fallback }
      return
    }
    const ordered = orderedPlaylistTracks(found.trackIds, loaded.data)
    if (!ordered) {
      loadError.value = { fallback: (text) => text.playlists.mismatch }
      return
    }
    tracks.value = ordered
    music.rememberTracks(ordered)
  } catch {
    if (operation.isActive()) loadError.value = { fallback }
  } finally {
    if (operation.isActive()) loading.value = false
  }
}

function play(startTrackId?: number) {
  const current = playlist.value
  const items = tracks.value
  if (!current || !items.length) return
  void run(
    'play',
    (text) => text.common.playError,
    async (operation) => {
      const started = await music.playTracks(
        items,
        startTrackId ?? items[0].id,
        current.id,
        operation.isActive
      )
      if (operation.isActive() && !started) failure(undefined, (text) => text.common.playError)
    }
  )
}

function beginRename() {
  if (!canEdit.value || !capture().isActive()) return
  name.value = playlist.value!.name
  editingName.value = true
}

function renamePlaylist() {
  const current = playlist.value
  const label = name.value.trim()
  if (current?.kind !== 'custom' || !capture().isActive()) return
  if (!label) {
    failure(undefined, (text) => text.playlists.nameRequired)
    return
  }
  if (label === current.name) {
    editingName.value = false
    return
  }
  void run(
    'rename',
    (text) => text.playlists.renameError,
    async (operation) => {
      const response = await operation.call(() =>
        window.api.music.renamePlaylist({ playlistId: current.id, name: label })
      )
      if (!operation.isActive() || !response) return
      if (!response.success || !response.data) {
        failure(response.code, (text) => text.playlists.renameError)
        return
      }
      editingName.value = false
      await acceptChange(response.data, (text) => text.playlists.renamed, operation.isActive)
    }
  )
}

function deletePlaylist() {
  const current = playlist.value
  if (current?.kind !== 'custom') return
  void run(
    'delete',
    (text) => text.playlists.deleteError,
    async (operation) => {
      const { playlists } = copy.value
      const approved = await confirm(
        playlists.deleteConfirm(current.name),
        playlists.deleteTitle,
        playlists.delete
      )
      if (!approved || !operation.isActive()) return
      const response = await operation.call(() =>
        window.api.music.deletePlaylist({ playlistId: current.id })
      )
      if (!operation.isActive() || !response) return
      if (!response.success) {
        failure(response.code, (text) => text.playlists.deleteError)
        return
      }
      // A navigation or account switch during refresh must not redirect the new page.
      await music.refreshPlaylists().catch(() => undefined)
      if (operation.isActive()) await router.replace({ name: 'MortisPlaylists' })
    }
  )
}

async function acceptChange(
  updated: MusicPlaylistDTO,
  message: PageMessage,
  isActive: () => boolean
) {
  const ordered = orderedPlaylistTracks(updated.trackIds, tracks.value)
  playlist.value = updated
  if (ordered) tracks.value = ordered
  else await load()
  if (!isActive()) return
  notify('success', message)
  try {
    await music.refreshPlaylists()
  } catch {
    if (isActive()) notify('warning', (text) => text.common.refreshError)
  }
}

function moveTrack(trackId: number, direction: -1 | 1) {
  const current = playlist.value
  if (!current) return
  // The backend requires the complete ordered membership, not just the item that moved.
  const ids = [...current.trackIds]
  const index = ids.indexOf(trackId)
  const next = index + direction
  if (index < 0 || next < 0 || next >= ids.length) return
  const neighbor = ids[next]
  ids[next] = trackId
  ids[index] = neighbor
  void run(
    'reorder',
    (text) => text.playlists.reorderError,
    async (operation) => {
      const response = await operation.call(() =>
        window.api.music.reorderPlaylist({ playlistId: current.id, trackIds: ids })
      )
      if (!operation.isActive() || !response) return
      if (!response.success || !response.data) {
        failure(response.code, (text) => text.playlists.reorderError)
        return
      }
      await acceptChange(response.data, (text) => text.playlists.reordered, operation.isActive)
    }
  )
}

function removeTrack(trackId: number) {
  const current = playlist.value
  if (!current) return
  void run(
    'remove',
    (text) => text.playlists.removeTrackError,
    async (operation) => {
      const response = await operation.call(() =>
        window.api.music.removeFromPlaylist({ playlistId: current.id, trackIds: [trackId] })
      )
      if (!operation.isActive() || !response) return
      if (!response.success || !response.data) {
        failure(response.code, (text) => text.playlists.removeTrackError)
        return
      }
      await acceptChange(response.data, (text) => text.playlists.removedTrack, operation.isActive)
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
      tracks.value = tracks.value.map((track) => (track.id === updated.id ? updated : track))
      music.rememberTracks([updated])
      editingTrack.value = null
      notify('success', (text) => text.common.metadataSaved)
    }
  )
}

watch(
  () => props.playlistId,
  () => {
    reset()
    void load()
  },
  { immediate: true }
)
</script>

<template>
  <div class="page-container space-y-5">
    <RouterLink :to="{ name: 'MortisPlaylists' }" class="back-link no-underline"
      ><span class="i-ep-arrow-left" aria-hidden="true" />{{ copy.playlists.back }}</RouterLink
    >
    <header class="page-head !mb-0">
      <div class="min-w-0">
        <p class="eyebrow m-0">{{ copy.playlists.detail }}</p>
        <h1 class="page-head-title mb-0 break-words">{{ title }}</h1>
        <p v-if="playlist" class="page-subtitle mb-0">
          {{ copy.common.tracks(playlist.trackIds.length)
          }}<span v-if="playlist.kind === 'favorites'"> · {{ copy.playlists.defaultHint }}</span>
        </p>
      </div>
      <div v-if="playlist" class="flex flex-wrap gap-2">
        <button
          type="button"
          data-testid="mortis-playlist-play-all"
          class="btn-primary !min-h-10 !w-auto"
          :disabled="!tracks.length || loading || Boolean(action)"
          @click="play()"
        >
          <span class="i-ep-video-play" aria-hidden="true" />{{ copy.common.playAll }}
        </button>
        <button
          v-if="canEdit"
          type="button"
          data-testid="mortis-playlist-rename"
          class="btn-secondary !min-h-10 !w-auto"
          :disabled="loading || Boolean(action) || editingName"
          @click="beginRename"
        >
          {{ copy.playlists.rename }}
        </button>
        <button
          v-if="canEdit"
          type="button"
          data-testid="mortis-playlist-delete"
          class="btn-danger !min-h-10 !w-auto"
          :disabled="loading || Boolean(action)"
          @click="deletePlaylist"
        >
          {{ copy.playlists.delete }}
        </button>
      </div>
    </header>

    <form
      v-if="editingName"
      class="app-surface flex flex-wrap items-end gap-3 rounded-2xl p-4"
      data-testid="mortis-rename-playlist-form"
      @submit.prevent="renamePlaylist"
    >
      <label class="flex min-w-48 flex-1 flex-col gap-1.5 text-xs font-semibold text-ink">
        {{ copy.playlists.nameLabel }}
        <input
          v-model="name"
          maxlength="120"
          :disabled="Boolean(action)"
          class="min-h-10 rounded-xl border border-solid border-line bg-surface px-3 text-sm text-ink"
        />
      </label>
      <button type="submit" class="btn-primary !min-h-10 !w-auto" :disabled="Boolean(action)">
        {{ copy.common.confirm }}
      </button>
      <button
        type="button"
        class="btn-secondary !min-h-10 !w-auto"
        :disabled="Boolean(action)"
        @click="editingName = false"
      >
        {{ copy.common.cancel }}
      </button>
    </form>
    <ContentNotice :notice="notice" />

    <section class="space-y-3" :aria-label="title" :aria-busy="loading">
      <div v-if="error" class="flex flex-wrap items-center gap-3">
        <ContentNotice :notice="{ kind: 'error', message: error }" />
        <button type="button" class="locale-button" :disabled="Boolean(action)" @click="load">
          {{ copy.common.retry }}
        </button>
      </div>
      <div
        v-else-if="!loading && (missing || (playlist && !tracks.length))"
        class="panel-empty !min-h-44 px-5 py-8"
      >
        <span class="panel-empty-icon" aria-hidden="true"><span class="i-ep-collection" /></span>
        <p class="panel-empty-title m-0">
          {{ missing ? copy.playlists.missing : copy.playlists.emptyTracks }}
        </p>
        <p class="panel-empty-hint m-0 mt-1">
          {{ missing ? copy.playlists.missingHint : copy.playlists.emptyTracksHint }}
        </p>
        <RouterLink
          v-if="!missing"
          :to="{ name: 'MortisLibrary' }"
          class="text-link mt-3 text-sm"
          >{{ copy.playlists.browseLibrary }}</RouterLink
        >
      </div>
      <ol v-if="tracks.length" class="app-surface m-0 list-none rounded-2xl p-0">
        <li
          v-for="(track, index) in tracks"
          :key="track.id"
          data-testid="mortis-playlist-track"
          class="flex flex-wrap items-center gap-2 border-0 border-b border-solid border-line px-3 py-3 last:border-0 sm:px-4"
        >
          <span class="w-6 text-right text-xs tabular-nums text-ink-muted" aria-hidden="true">{{
            index + 1
          }}</span>
          <TrackSummary :item="track" class="min-w-42" @open-source="openSource(track)" />
          <div class="flex flex-wrap items-center gap-2">
            <button
              type="button"
              class="locale-button"
              :aria-label="copy.common.trackAction(copy.common.play, track.title)"
              :disabled="Boolean(action)"
              @click="play(track.id)"
            >
              {{ copy.common.play }}
            </button>
            <button
              type="button"
              data-testid="mortis-playlist-edit-metadata"
              class="locale-button !px-2"
              :aria-label="copy.common.trackAction(copy.common.metadataEdit, track.title)"
              :title="copy.common.metadataEdit"
              :disabled="Boolean(action)"
              @click="editMetadata(track)"
            >
              <span class="i-ep-edit" aria-hidden="true" />
            </button>
            <button
              type="button"
              data-testid="mortis-track-up"
              class="locale-button !px-2 disabled:opacity-50"
              :aria-label="copy.common.trackAction(copy.playlists.up, track.title)"
              :title="copy.playlists.up"
              :disabled="Boolean(action) || index === 0"
              @click="moveTrack(track.id, -1)"
            >
              <span class="i-ep-arrow-up" aria-hidden="true" />
            </button>
            <button
              type="button"
              data-testid="mortis-track-down"
              class="locale-button !px-2 disabled:opacity-50"
              :aria-label="copy.common.trackAction(copy.playlists.down, track.title)"
              :title="copy.playlists.down"
              :disabled="Boolean(action) || index === tracks.length - 1"
              @click="moveTrack(track.id, 1)"
            >
              <span class="i-ep-arrow-down" aria-hidden="true" />
            </button>
            <button
              type="button"
              data-testid="mortis-playlist-remove-track"
              class="locale-button !px-2"
              :aria-label="copy.common.trackAction(copy.playlists.removeTrack, track.title)"
              :title="copy.playlists.removeTrack"
              :disabled="Boolean(action)"
              @click="removeTrack(track.id)"
            >
              <span class="i-ep-minus" aria-hidden="true" />
            </button>
          </div>
        </li>
      </ol>
      <p v-if="loading" class="m-0 text-sm text-ink-muted" role="status">
        {{ copy.common.loading }}
      </p>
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
