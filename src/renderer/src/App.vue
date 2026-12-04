<script setup lang="ts">
import { useUpdateStore } from '@renderer/store/update'
import { useUserStore } from '@renderer/store/user'
import CloseDialog from './components/CloseDialog.vue'
import UpdateDialog from './components/UpdateDialog.vue'

const updates = useUpdateStore()
const userStore = useUserStore()
const router = useRouter()
let mounted = false
let unsubscribeUpdates: (() => void) | undefined
let unsubscribeSession: (() => void) | undefined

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
  unsubscribeUpdates = updates.connect()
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
  <UpdateDialog />
</template>
