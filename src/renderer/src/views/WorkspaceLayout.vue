<script setup lang="ts">
/**
 * Authenticated shell: navigation, workspace switching (diary/photo wall vs. Mortis music)
 * and the persistent player bar.
 *
 * The shell survives route and workspace changes, so the music store is connected here once
 * and disposed with the layout; that keeps the audio engine alive while navigating between
 * pages instead of restarting playback on every mount.
 */
import appIcon from '../../../../resources/icon.png'
import { useI18nStore } from '@renderer/i18n'
import { useNavigationStore } from '@renderer/store/navigation'
import { useUserStore } from '@renderer/store/user'
import { useMusicStore } from '@renderer/store/music'
import { mortisWorkspace } from '@renderer/i18n/mortis-workspace'
import PlayerBar from '@renderer/components/mortis/PlayerBar.vue'

const route = useRoute()
const router = useRouter()
const i18nStore = useI18nStore()
const navigationStore = useNavigationStore()
const userStore = useUserStore()
const music = useMusicStore()
const mortis = computed(() => mortisWorkspace[i18nStore.locale])
const isMortis = computed(() => route.meta.workspace === 'mortis')
const settingsPath = computed(() => (isMortis.value ? '/mortis/settings' : '/settings'))
const playerVisible = computed(
  () => userStore.isLoggedIn && (isMortis.value || music.hasQueue || !!music.preview)
)
const playlistsExpanded = ref(true)
const recoveringSession = ref(false)
const mainContent = ref<HTMLElement | null>(null)

// The shell survives workspace changes, so switching modes does not recreate the audio engine.
music.connect()
onBeforeUnmount(music.disconnect)

function resetMainScroll(): void {
  // The main element outlives a route; reset it after the outgoing page has left.
  if (mainContent.value) mainContent.value.scrollTop = 0
}

/** Recovery entry point when the initial session probe failed; it never grants access itself. */
async function retrySession(): Promise<void> {
  if (recoveringSession.value) return
  recoveringSession.value = true
  try {
    const status = await userStore.synchronizeFromMain()
    if (status === 'unauthenticated') {
      await router.replace({ path: '/login', query: { redirect: route.fullPath } })
    } else if (status === 'unavailable') {
      ElMessage.error(mortis.value.sessionUnavailable)
    }
  } finally {
    recoveringSession.value = false
  }
}

// The collapsed state persists to localStorage so the expand/collapse state is restored after restart.
const COLLAPSED_KEY = 'nav:collapsed'

function loadCollapsed(): boolean {
  try {
    return localStorage.getItem(COLLAPSED_KEY) === '1'
  } catch {
    return false
  }
}

const collapsed = ref(loadCollapsed())

watch(
  [() => userStore.sessionRevision, () => userStore.currentUser?.id],
  () => {
    navigationStore.resetTripsPath()
  },
  { flush: 'sync' }
)

watch(
  () => route.fullPath,
  () => {
    if (!userStore.isLoggedIn || userStore.authenticationPending || userStore.logoutPending) return
    const match = /^\/trips(?:\/(new|abandoned)|\/(\d+)(\/edit)?)?\/?$/.exec(route.path)
    if (!match) return
    if (match[2] && (!Number.isSafeInteger(Number(match[2])) || Number(match[2]) <= 0)) return
    let expectedName = 'Trips'
    if (match[1]) {
      expectedName = match[1] === 'new' ? 'TripNew' : 'TripAbandoned'
    } else if (match[2]) {
      expectedName = match[3] ? 'TripEdit' : 'TripDetail'
    }
    const resolved = router.resolve(route.fullPath)
    if (resolved.matched.length > 0 && resolved.name === expectedName) {
      navigationStore.rememberTripsPath(route.fullPath)
    }
  },
  { immediate: true, flush: 'sync' }
)

const navItems = computed(() =>
  isMortis.value
    ? [
        {
          label: mortis.value.discover,
          path: '/mortis/discover',
          activeRoot: '/mortis/discover',
          icon: 'i-ep-search'
        },
        {
          label: mortis.value.library,
          path: '/mortis/library',
          activeRoot: '/mortis/library',
          icon: 'i-ep-headset'
        },
        {
          label: mortis.value.history,
          path: '/mortis/history',
          activeRoot: '/mortis/history',
          icon: 'i-ep-clock'
        }
      ]
    : [
        { label: i18nStore.t.nav.home, path: '/home', activeRoot: '/home', icon: 'i-ep-house' },
        {
          label: i18nStore.t.nav.trips,
          path: navigationStore.tripsPath,
          activeRoot: '/trips',
          icon: 'i-ep-position'
        },
        {
          label: i18nStore.t.nav.photowall,
          path: '/photowall',
          activeRoot: '/photowall',
          icon: 'i-ep-picture'
        },
        {
          label: i18nStore.t.nav.notebooks,
          path: '/notebooks',
          activeRoot: '/notebooks',
          icon: 'i-ep-notebook'
        }
      ]
)

function isActive(path: string): boolean {
  return route.path === path || (path !== '/home' && route.path.startsWith(`${path}/`))
}

function toggleCollapsed() {
  collapsed.value = !collapsed.value
  localStorage.setItem(COLLAPSED_KEY, collapsed.value ? '1' : '0')
}

// The trips memory lives only while the workspace is mounted; leaving it (login,
// logout or layout swap) starts from the trips list again.
onBeforeUnmount(() => {
  navigationStore.resetTripsPath()
})

const navItemClass =
  'nav-item flex items-center gap-3 rounded-xl px-3 py-2.5 text-sm font-medium no-underline transition-colors'
</script>

<template>
  <div class="flex h-full min-h-0 w-full flex-col overflow-hidden bg-canvas text-ink">
    <div class="flex min-h-0 flex-1">
      <aside
        class="sidebar flex min-h-0 shrink-0 flex-col border-0 border-r border-solid border-line bg-sidebar px-3 pb-4 pt-5"
        :class="{ collapsed }"
      >
        <div class="sidebar-header shrink-0">
          <div class="flex min-w-0 items-center gap-2.5">
            <img
              :src="appIcon"
              class="h-8 w-8 shrink-0 rounded-lg border border-solid border-line object-cover"
              alt=""
              aria-hidden="true"
            />
            <span v-show="!collapsed" class="truncate text-[15px] font-semibold tracking-[-0.02em]">
              {{ isMortis ? 'Mortis' : 'Mutsumi' }}
            </span>
          </div>
          <el-tooltip
            :content="collapsed ? i18nStore.t.nav.expand : i18nStore.t.nav.collapse"
            placement="right"
          >
            <button
              type="button"
              class="collapse-toggle inline-flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-lg border-none bg-transparent text-[16px] text-ink-soft transition-colors hover:bg-surface hover:text-accent-ink"
              :aria-label="collapsed ? i18nStore.t.nav.expand : i18nStore.t.nav.collapse"
              @click="toggleCollapsed"
            >
              <span :class="collapsed ? 'i-ep-expand' : 'i-ep-fold'" aria-hidden="true"></span>
            </button>
          </el-tooltip>
        </div>

        <nav
          class="flex min-h-0 flex-col gap-1 overflow-y-auto"
          :aria-label="isMortis ? mortis.musicNav : mortis.mainNav"
        >
          <router-link
            v-for="item in navItems"
            :key="item.activeRoot"
            :to="item.path"
            :class="[
              navItemClass,
              'shrink-0',
              collapsed ? 'justify-center px-0' : '',
              isActive(item.activeRoot)
                ? 'active bg-nav-active font-semibold text-nav-active-ink'
                : 'text-ink-muted hover:bg-surface hover:text-accent-ink'
            ]"
            :title="collapsed ? item.label : ''"
            :aria-label="collapsed ? item.label : undefined"
          >
            <span :class="`${item.icon} text-lg`" aria-hidden="true"></span>
            <span v-show="!collapsed">{{ item.label }}</span>
          </router-link>

          <div v-if="isMortis" class="shrink-0">
            <div class="flex items-center gap-1">
              <router-link
                to="/mortis/playlists"
                :class="[
                  navItemClass,
                  'min-w-0 flex-1',
                  collapsed ? 'justify-center px-0' : '',
                  route.path === '/mortis/playlists'
                    ? 'active bg-nav-active font-semibold text-nav-active-ink'
                    : 'text-ink-muted hover:bg-surface hover:text-accent-ink'
                ]"
                :title="collapsed ? mortis.playlists : ''"
                :aria-label="collapsed ? mortis.playlists : undefined"
              >
                <span class="i-ep-collection-tag shrink-0 text-lg" aria-hidden="true" />
                <span v-show="!collapsed" class="truncate">{{ mortis.playlists }}</span>
              </router-link>
              <button
                v-if="!collapsed"
                type="button"
                class="inline-flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-lg border-none bg-transparent text-ink-muted hover:bg-surface hover:text-accent-ink"
                :aria-label="playlistsExpanded ? mortis.collapsePlaylists : mortis.expandPlaylists"
                :aria-expanded="playlistsExpanded"
                aria-controls="mortis-playlist-nav"
                @click="playlistsExpanded = !playlistsExpanded"
              >
                <span
                  :class="playlistsExpanded ? 'i-ep-arrow-down' : 'i-ep-arrow-right'"
                  aria-hidden="true"
                />
              </button>
            </div>
            <ul
              v-show="!collapsed && playlistsExpanded"
              id="mortis-playlist-nav"
              class="m-0 ml-3 mt-1 list-none space-y-1 border-0 border-l border-solid border-line py-0 pl-2 pr-0"
            >
              <li v-for="playlist in music.playlists" :key="playlist.id">
                <router-link
                  :to="`/mortis/playlists/${playlist.id}`"
                  :class="[
                    navItemClass,
                    'gap-2 px-2 py-1.5 text-[13px]',
                    route.path === `/mortis/playlists/${playlist.id}`
                      ? 'active bg-nav-active font-semibold text-nav-active-ink'
                      : 'text-ink-muted hover:bg-surface hover:text-accent-ink'
                  ]"
                  :title="playlist.kind === 'favorites' ? mortis.favorites : playlist.name"
                >
                  <span
                    :class="playlist.kind === 'favorites' ? 'i-ep-star' : 'i-ep-tickets'"
                    class="shrink-0"
                    aria-hidden="true"
                  />
                  <span class="truncate">{{
                    playlist.kind === 'favorites' ? mortis.favorites : playlist.name
                  }}</span>
                </router-link>
              </li>
            </ul>
          </div>
        </nav>

        <div class="mt-auto flex shrink-0 flex-col pt-3" data-testid="workspace-bottom-nav">
          <router-link
            :to="settingsPath"
            :class="[
              navItemClass,
              collapsed ? 'justify-center px-0' : '',
              isActive(settingsPath)
                ? 'active bg-nav-active font-semibold text-nav-active-ink'
                : 'text-ink-muted hover:bg-surface hover:text-accent-ink'
            ]"
            :title="collapsed ? i18nStore.t.nav.settings : ''"
            :aria-label="collapsed ? i18nStore.t.nav.settings : undefined"
          >
            <span class="i-ep-setting text-lg" aria-hidden="true"></span>
            <span v-show="!collapsed">{{ i18nStore.t.nav.settings }}</span>
          </router-link>
        </div>
      </aside>

      <main
        ref="mainContent"
        class="flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto bg-canvas"
        data-testid="workspace-content"
      >
        <router-view v-slot="{ Component }">
          <transition name="page" mode="out-in" @before-enter="resetMainScroll">
            <component
              :is="Component"
              v-if="userStore.isLoggedIn"
              :key="`${userStore.sessionRevision}:${route.fullPath}`"
            />
          </transition>
        </router-view>
        <div
          v-if="!userStore.isLoggedIn"
          class="session-recovery mx-auto mt-24 flex max-w-[360px] flex-col items-center gap-4 px-6 text-center"
        >
          <p class="text-sm text-ink-muted">{{ mortis.sessionConfirm }}</p>
          <button
            type="button"
            class="btn-secondary btn-compact"
            :disabled="recoveringSession"
            @click="retrySession"
          >
            {{ mortis.sessionRetry }}
          </button>
        </div>
      </main>
    </div>
    <!-- A separate flex row reserves the player's height without adding a second page scrollbar. -->
    <div v-if="playerVisible" class="min-w-0 shrink-0" data-testid="workspace-player">
      <PlayerBar />
    </div>
  </div>
</template>

<style scoped>
.sidebar {
  width: 232px;
  transition: width 0.2s ease;
}

.sidebar.collapsed {
  width: 64px;
}

.sidebar-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 0 4px 18px;
}

.sidebar.collapsed .sidebar-header {
  flex-direction: column;
  gap: 8px;
  padding: 0 0 14px;
}

.page-enter-active,
.page-leave-active {
  transition:
    opacity 180ms ease,
    transform 180ms ease;
}

.page-enter-from {
  opacity: 0;
  transform: translateY(6px);
}

.page-leave-to {
  opacity: 0;
  transform: translateY(-6px);
}
</style>
