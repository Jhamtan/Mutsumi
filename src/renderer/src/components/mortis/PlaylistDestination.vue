<script setup lang="ts">
/**
 * Playlist picker used when adding library tracks or saving a Bilibili preview.
 *
 * The host owns the busy state and the actual request; this component only reports the
 * chosen playlist, so an expired preview is rejected by the caller and not here.
 */
import { computed, ref } from 'vue'
import type { MusicPlaylistDTO } from '@common/music'
import { useI18nStore } from '@renderer/i18n'
import { mortisPages } from '@renderer/i18n/mortis-pages'
import { playlistLabel } from './page-state'

const props = defineProps<{ playlists: MusicPlaylistDTO[]; busy: boolean }>()
const emit = defineEmits<{ save: [playlistId: number]; cancel: [] }>()
const i18n = useI18nStore()
const copy = computed(() => mortisPages[i18n.locale].common)
const selection = ref<number | ''>('')
const valid = computed(() => props.playlists.some((item) => item.id === selection.value))
</script>

<template>
  <form
    class="flex flex-wrap items-end gap-3 rounded-xl border border-solid border-line bg-surface-muted p-3"
    @submit.prevent="valid && selection !== '' && emit('save', selection)"
  >
    <label
      v-if="playlists.length"
      class="flex min-w-36 flex-1 flex-col gap-1.5 text-xs font-medium text-ink"
    >
      {{ copy.choosePlaylist }}
      <select
        v-model="selection"
        data-testid="mortis-playlist-destination"
        class="min-h-9 rounded-lg border border-solid border-line bg-surface px-2 text-sm text-ink"
        :disabled="busy"
      >
        <option value="" disabled>{{ copy.playlistPlaceholder }}</option>
        <option v-for="playlist in playlists" :key="playlist.id" :value="playlist.id">
          {{ playlistLabel(playlist, mortisPages[i18n.locale]) }}
        </option>
      </select>
    </label>
    <p v-else class="m-0 flex-1 text-sm text-ink-muted" role="status">
      {{ busy ? copy.loading : copy.noDestination }}
    </p>
    <button
      type="submit"
      data-testid="mortis-confirm-destination"
      class="btn-primary !min-h-9 !w-auto !px-3"
      :disabled="busy || !valid"
    >
      {{ copy.confirm }}
    </button>
    <button
      type="button"
      class="btn-secondary !min-h-9 !w-auto !px-3"
      :disabled="busy"
      @click="emit('cancel')"
    >
      {{ copy.cancel }}
    </button>
  </form>
</template>
