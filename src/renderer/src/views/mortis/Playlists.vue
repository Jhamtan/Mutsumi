<script setup lang="ts">
/**
 * Mortis playlists overview: lists saved playlists, creates new ones and starts playback.
 *
 * "Play all" loads the tracks by the playlist's stored order and passes the playlist ID, so
 * the backend snapshots that order as the queue instead of the caller's array order.
 */
import { computed, onMounted, ref, shallowRef } from 'vue'
import type { MusicPlaylistDTO } from '@common/music'
import { mortisError } from '@renderer/i18n/mortis-pages'
import { useMusicStore } from '@renderer/store/music'
import ContentNotice from '@renderer/components/mortis/ContentNotice.vue'
import {
  latestMortisRequest,
  orderedPlaylistTracks,
  playlistLabel,
  useMortisContent
} from '@renderer/components/mortis/page-state'

const music = useMusicStore()
const playlists = shallowRef<MusicPlaylistDTO[]>([])
const name = ref('')
const loading = ref(false)
const loadError = shallowRef<{ code?: string } | null>(null)
const { copy, capture, action, notice, notify, failure, run } = useMortisContent(() => {
  requests.clear()
  playlists.value = []
  name.value = ''
  loading.value = false
  loadError.value = null
})
const requests = latestMortisRequest(capture)
const error = computed(() =>
  loadError.value
    ? mortisError(copy.value, loadError.value.code, copy.value.playlists.loadError)
    : ''
)

async function load() {
  const operation = requests.start()
  if (!operation.isActive()) return
  loading.value = true
  loadError.value = null
  try {
    const response = await operation.call(() => window.api.music.listPlaylists())
    if (!operation.isActive() || !response) return
    if (response.success && response.data) playlists.value = response.data
    else loadError.value = { code: response.code }
  } catch {
    if (operation.isActive()) loadError.value = {}
  } finally {
    if (operation.isActive()) loading.value = false
  }
}

function createPlaylist() {
  if (loading.value || !capture().isActive()) return
  const label = name.value.trim()
  if (!label) {
    failure(undefined, (text) => text.playlists.nameRequired)
    return
  }
  void run(
    'create',
    (text) => text.playlists.createError,
    async (operation) => {
      const response = await operation.call(() => window.api.music.createPlaylist({ name: label }))
      if (!operation.isActive() || !response) return
      if (!response.success || !response.data) {
        failure(response.code, (text) => text.playlists.createError)
        return
      }
      playlists.value = [...playlists.value, response.data]
      name.value = ''
      notify('success', (text) => text.playlists.created)
      try {
        await music.refreshPlaylists()
      } catch {
        if (operation.isActive()) notify('warning', (text) => text.common.refreshError)
      }
    }
  )
}

function playAll(playlist: MusicPlaylistDTO) {
  if (!playlist.trackIds.length) return
  void run(
    'play',
    (text) => text.common.playError,
    async (operation) => {
      const response = await operation.call(() =>
        window.api.music.getTracks({ trackIds: playlist.trackIds })
      )
      if (!operation.isActive() || !response) return
      if (!response.success || !response.data) {
        failure(response.code, (text) => text.playlists.trackError)
        return
      }
      const tracks = orderedPlaylistTracks(playlist.trackIds, response.data)
      if (!tracks) {
        failure(undefined, (text) => text.playlists.mismatch)
        return
      }
      const started = await music.playTracks(tracks, tracks[0]?.id, playlist.id, operation.isActive)
      if (operation.isActive() && !started) failure(undefined, (text) => text.common.playError)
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
        <p class="eyebrow m-0">{{ copy.playlists.eyebrow }}</p>
        <h1 class="page-head-title mb-0">{{ copy.playlists.title }}</h1>
        <p class="page-subtitle mb-0">{{ copy.playlists.subtitle }}</p>
      </div>
    </header>

    <form
      class="app-surface flex flex-wrap items-end gap-3 rounded-2xl p-4"
      data-testid="mortis-create-playlist"
      @submit.prevent="createPlaylist"
    >
      <label class="flex min-w-48 flex-1 flex-col gap-1.5 text-xs font-semibold text-ink">
        {{ copy.playlists.nameLabel }}
        <input
          v-model="name"
          maxlength="120"
          data-testid="mortis-playlist-name"
          :placeholder="copy.playlists.namePlaceholder"
          :disabled="Boolean(action)"
          class="min-h-10 rounded-xl border border-solid border-line bg-surface px-3 text-sm text-ink placeholder:text-ink-muted"
        />
      </label>
      <button
        type="submit"
        class="btn-primary !min-h-10 !w-auto"
        :disabled="loading || Boolean(action)"
      >
        <span class="i-ep-plus" aria-hidden="true" />{{ copy.playlists.create }}
      </button>
    </form>

    <ContentNotice :notice="notice" />
    <section class="space-y-3" :aria-label="copy.playlists.title" :aria-busy="loading">
      <div v-if="error" class="flex flex-wrap items-center gap-3">
        <ContentNotice :notice="{ kind: 'error', message: error }" />
        <button type="button" class="locale-button" :disabled="Boolean(action)" @click="load">
          {{ copy.common.retry }}
        </button>
      </div>
      <div v-else-if="!loading && !playlists.length" class="panel-empty !min-h-44 px-5 py-8">
        <span class="panel-empty-icon" aria-hidden="true"><span class="i-ep-collection" /></span>
        <p class="panel-empty-title m-0">{{ copy.playlists.empty }}</p>
        <p class="panel-empty-hint m-0 mt-1">{{ copy.playlists.emptyHint }}</p>
      </div>
      <ul
        v-if="playlists.length"
        class="m-0 grid list-none grid-cols-1 gap-4 p-0 sm:grid-cols-2 2xl:grid-cols-3"
      >
        <li
          v-for="playlist in playlists"
          :key="playlist.id"
          class="app-surface flex min-w-0 flex-col gap-3 rounded-2xl p-4"
        >
          <div class="flex items-center gap-3">
            <span
              class="grid h-12 w-12 shrink-0 place-items-center rounded-xl text-xl"
              :class="
                playlist.kind === 'favorites'
                  ? 'bg-brand-tint text-brand-ink'
                  : 'bg-accent-tint text-accent-ink'
              "
              aria-hidden="true"
            >
              <span
                :class="playlist.kind === 'favorites' ? 'i-ep-star-filled' : 'i-ep-collection'"
              />
            </span>
            <div class="min-w-0">
              <h2 class="m-0 break-words text-base font-semibold text-ink">
                {{ playlistLabel(playlist, copy) }}
              </h2>
              <p class="m-0 mt-1 text-xs text-ink-muted">
                {{ copy.common.tracks(playlist.trackIds.length) }}
              </p>
            </div>
          </div>
          <div class="mt-auto flex flex-wrap gap-2">
            <RouterLink
              :to="{ name: 'MortisPlaylist', params: { playlistId: String(playlist.id) } }"
              class="locale-button no-underline"
              :aria-label="
                copy.common.trackAction(copy.playlists.open, playlistLabel(playlist, copy))
              "
              >{{ copy.playlists.open }}</RouterLink
            >
            <button
              type="button"
              class="locale-button disabled:opacity-50"
              :aria-label="
                copy.common.trackAction(copy.common.playAll, playlistLabel(playlist, copy))
              "
              :disabled="Boolean(action) || !playlist.trackIds.length"
              @click="playAll(playlist)"
            >
              <span class="i-ep-video-play" aria-hidden="true" />{{ copy.common.playAll }}
            </button>
          </div>
        </li>
      </ul>
      <p v-if="loading || action === 'play'" class="m-0 text-sm text-ink-muted" role="status">
        {{ copy.common.loading }}
      </p>
    </section>
  </div>
</template>
