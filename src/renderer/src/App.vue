<script setup lang="ts">
import { useI18nStore } from '@renderer/store/i18n'
import { useUserStore } from '@renderer/store/user'
import type { UpdateStatusDTO } from '@common/types'
import CloseDialog from './components/CloseDialog.vue'

const i18nStore = useI18nStore()
const userStore = useUserStore()
const router = useRouter()
let lastNotifiedVersion: string | undefined
let mounted = false
let unsubscribeUpdates: (() => void) | undefined
let unsubscribeSession: (() => void) | undefined

// When an update finishes downloading, prompt once (per version) to restart and install,
// regardless of which page the user is on.
function onUpdateStatus(status: UpdateStatusDTO): void {
  if (!mounted || status.state !== 'downloaded') return
  const version = status.version ?? ''
  if (version === lastNotifiedVersion) return
  lastNotifiedVersion = version
  const t = i18nStore.t.settings
  void ElMessageBox.confirm(t.updateDownloaded.replace('{version}', version), t.about, {
    confirmButtonText: t.restartInstall,
    cancelButtonText: t.later,
    type: 'info'
  })
    .then(async () => {
      if (!mounted) return
      userStore.flushPendingDrafts()
      try {
        const response = await window.api.installUpdate()
        if (mounted && !response.success) ElMessage.error(t.installFail)
      } catch {
        if (mounted) ElMessage.error(t.installFail)
      }
    })
    .catch(() => undefined)
}

// Main has already revoked access. Flush only the current local draft before clearing the mirror.
function onSessionRevoked(): void {
  if (!mounted) return
  const returnToLogin = userStore.isLoggedIn || router.currentRoute.value.meta.requiresAuth
  userStore.revokeFromMain()
  if (returnToLogin) void router.replace('/login').catch(() => undefined)
}

onMounted(() => {
  mounted = true
  unsubscribeSession = window.api.onSessionRevoked(onSessionRevoked)
  let receivedUpdateEvent = false
  unsubscribeUpdates = window.api.onUpdateStatus((status) => {
    receivedUpdateEvent = true
    onUpdateStatus(status)
  })
  void window.api
    .getUpdateStatus()
    .then((response) => {
      if (mounted && !receivedUpdateEvent && response.success && response.data) {
        onUpdateStatus(response.data)
      }
    })
    .catch(() => undefined)
})

onBeforeUnmount(() => {
  mounted = false
  unsubscribeUpdates?.()
  unsubscribeSession?.()
})
</script>

<template>
  <router-view />
  <CloseDialog />
</template>
