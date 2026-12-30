<script setup lang="ts">
/** Home dashboard with the greeting, feature shortcuts and the Mortis workspace switch. */
import { useI18nStore } from '@renderer/i18n'
import { useNavigationStore } from '@renderer/store/navigation'
import { useUserStore } from '@renderer/store/user'
import { mortisWorkspace } from '@renderer/i18n/mortis-workspace'
import avatarUrl from '@renderer/assets/0.jpg'

const i18nStore = useI18nStore()
const navigationStore = useNavigationStore()
const userStore = useUserStore()

const user = computed(() => userStore.currentUser)
const greeting = computed(() => i18nStore.t.home.greeting.replace('{name}', user.value?.name ?? ''))

// Keep the workspace switch in the same shortcut grid as the existing navigation entries.
const shortcuts = computed(() => [
  {
    path: navigationStore.tripsPath,
    icon: 'i-ep-position',
    label: i18nStore.t.nav.trips,
    hint: i18nStore.t.trip.subtitle,
    tone: 'brand'
  },
  {
    path: '/photowall',
    icon: 'i-ep-picture',
    label: i18nStore.t.nav.photowall,
    hint: i18nStore.t.photowall.subtitle,
    tone: 'accent'
  },
  {
    path: '/notebooks',
    icon: 'i-ep-notebook',
    label: i18nStore.t.nav.notebooks,
    hint: i18nStore.t.notebook.subtitle,
    tone: 'brand'
  },
  {
    path: '/settings',
    icon: 'i-ep-setting',
    label: i18nStore.t.nav.settings,
    hint: i18nStore.t.settings.appearance,
    tone: 'accent'
  },
  {
    path: '/mortis',
    icon: 'i-ep-headset',
    label: mortisWorkspace[i18nStore.locale].switchFromHome,
    hint: mortisWorkspace[i18nStore.locale].homeHint,
    tone: 'brand'
  }
])
</script>

<template>
  <div class="page-container flex min-h-full flex-col justify-center gap-7">
    <section class="app-surface rounded-2xl p-6 md:p-8">
      <div class="flex flex-wrap items-start justify-between gap-5">
        <div class="flex min-w-0 items-center gap-4 md:gap-5">
          <img
            :src="avatarUrl"
            class="h-14 w-14 shrink-0 rounded-2xl border border-solid border-line bg-brand-tint object-cover md:h-[68px] md:w-[68px]"
            alt=""
            aria-hidden="true"
          />
          <div class="min-w-0">
            <p class="eyebrow">{{ i18nStore.t.home.eyebrow }}</p>
            <h1
              class="mt-1 text-[26px] font-semibold leading-[1.3] tracking-[-0.03em] break-words md:text-[30px]"
            >
              {{ greeting }}
            </h1>
            <p class="mt-1 text-[13px] text-ink-muted">{{ i18nStore.t.home.subtitle }}</p>
          </div>
        </div>

        <span
          class="inline-flex items-center gap-2 rounded-full border border-solid border-brand-line bg-brand-tint px-3.5 py-1.5 text-xs font-semibold text-brand-ink"
        >
          <span class="h-1.5 w-1.5 rounded-full bg-brand" aria-hidden="true"></span>
          {{ i18nStore.t.home.active }}
        </span>
      </div>

      <dl
        class="mt-7 grid gap-px overflow-hidden rounded-xl border border-solid border-line bg-line sm:grid-cols-2"
      >
        <div class="min-w-0 bg-surface-muted px-4 py-3.5">
          <dt class="text-[11px] font-medium text-ink-soft">{{ i18nStore.t.home.account }}</dt>
          <dd class="mt-1 truncate text-[13px] font-medium text-ink">{{ user?.email }}</dd>
        </div>
        <div class="min-w-0 bg-surface-muted px-4 py-3.5">
          <dt class="text-[11px] font-medium text-ink-soft">{{ i18nStore.t.home.status }}</dt>
          <dd class="mt-1 flex items-center gap-2 text-[13px] font-medium text-brand-ink">
            <span class="h-1.5 w-1.5 rounded-full bg-brand" aria-hidden="true"></span>
            {{ i18nStore.t.home.active }}
          </dd>
        </div>
      </dl>

      <p class="mt-4 text-xs leading-relaxed text-ink-muted">{{ i18nStore.t.home.note }}</p>
    </section>

    <section>
      <h2 class="mb-2.5 px-1.5 text-[12px] font-semibold text-ink-soft">
        {{ i18nStore.t.home.shortcuts }}
      </h2>
      <div class="grid gap-4 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-5">
        <router-link
          v-for="item in shortcuts"
          :key="item.path"
          :to="item.path"
          class="group flex items-start gap-4 rounded-2xl border border-solid border-line bg-surface p-5 no-underline shadow-panel transition-colors hover:border-brand-line hover:bg-surface-muted"
        >
          <span
            class="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-xl text-xl"
            :class="
              item.tone === 'accent'
                ? 'bg-accent-tint text-accent-ink'
                : 'bg-brand-tint text-brand-ink'
            "
            aria-hidden="true"
          >
            <span :class="item.icon"></span>
          </span>
          <span class="min-w-0 flex-1">
            <span class="flex items-center gap-1.5 text-[15px] font-semibold text-ink">
              {{ item.label }}
              <span
                class="i-ep-arrow-right text-xs text-ink-soft transition-transform group-hover:translate-x-0.5"
                aria-hidden="true"
              ></span>
            </span>
            <span class="mt-1 block text-xs leading-relaxed text-ink-muted">{{ item.hint }}</span>
          </span>
        </router-link>
      </div>
    </section>
  </div>
</template>
