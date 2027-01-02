/**
 * Pinia store for the renderer's auto-update state.
 *
 * Subscribes to main-process update events before reading the startup snapshot, reconciles
 * out-of-order progress and ready events per version, and exposes dialogs and actions while
 * keeping updates independent of the account session and current route.
 */
import type { UpdateInfoDTO, UpdateStatusDTO } from '@common/types'
import { useI18nStore } from '@renderer/i18n'
import { useUserStore } from '@renderer/store/user'

type UpdateMode = NonNullable<UpdateInfoDTO['updateMode']> | 'apply'
type UpdateFailure = 'check' | 'download' | 'install'
type UpdateDialog = 'progress' | 'ready'

const DISMISSED_UPDATE_KEY = 'mutsumi:update-dismissed-version'

interface UpdateOffer {
  version?: string
  progressHidden: boolean
  readyShown: boolean
}

function fallbackMode(): UpdateMode {
  const userAgent = window.navigator.userAgent
  if (userAgent.includes('Windows')) return 'restart'
  if (userAgent.includes('Macintosh')) return 'manual'
  if (userAgent.includes('Linux')) return 'quit'
  return 'apply'
}

/** Keep application updates independent of the account session and current route. */
export const useUpdateStore = defineStore('update', () => {
  const i18n = useI18nStore()
  const user = useUserStore()
  const appInfo = ref<UpdateInfoDTO>({
    name: 'Mutsumi',
    version: '',
    repoUrl: '',
    isPackaged: false
  })
  const status = ref<UpdateStatusDTO>({ state: 'idle' })
  const dialog = ref<UpdateDialog | null>(null)
  const failure = ref<UpdateFailure | null>(null)
  const checkPending = ref(false)
  const installPending = ref(false)
  let connection: symbol | undefined
  let statusRevision = 0
  let installRequest: symbol | undefined
  let dismissedVersion: string | null = null
  try {
    dismissedVersion = localStorage.getItem(DISMISSED_UPDATE_KEY)
  } catch {
    // The offer can still be dismissed for this renderer lifetime.
  }

  // One version can be dismissed while downloading without suppressing its ready notice.
  const offers = new Map<string, UpdateOffer>()
  let activeOffer: UpdateOffer | undefined
  const mode = computed(() => appInfo.value.updateMode ?? fallbackMode())
  const installOnQuit = computed(() => appInfo.value.installOnQuit ?? fallbackMode() === 'restart')
  const releaseUrl = computed(() => {
    try {
      const url = new URL(appInfo.value.repoUrl)
      if (url.protocol !== 'https:' || url.username || url.password) return ''
      url.pathname = `${url.pathname.replace(/\/$/, '')}/releases/latest`
      url.search = ''
      url.hash = ''
      return url.href
    } catch {
      return ''
    }
  })
  const progress = computed(() =>
    Number.isFinite(status.value.percent)
      ? Math.round(Math.min(100, Math.max(0, status.value.percent ?? 0)))
      : 0
  )
  const checking = computed(
    () =>
      checkPending.value ||
      status.value.state === 'checking' ||
      status.value.state === 'downloading' ||
      (status.value.state === 'available' && mode.value !== 'manual')
  )
  const canInstall = computed(() => status.value.state === 'downloaded' && mode.value !== 'manual')
  const needsManualDownload = computed(
    () =>
      mode.value === 'manual' &&
      (status.value.state === 'available' || status.value.state === 'downloaded')
  )
  const installLabel = computed(() => {
    const t = i18n.t.settings
    if (installPending.value) return t.startingInstall
    if (mode.value === 'restart') return t.restartInstall
    if (mode.value === 'quit') return t.quitInstall
    return t.applyUpdate
  })
  const statusText = computed(() => {
    const t = i18n.t.settings
    if (installPending.value) return t.startingInstall
    if (failure.value === 'install') return t.installFail
    if (failure.value === 'check' && appInfo.value.isPackaged) return t.checkFail
    const { state, version } = status.value
    switch (state) {
      case 'checking':
        return t.checking
      case 'available':
        return version ? t.updateAvailable.replace('{version}', version) : t.updateAvailableUnknown
      case 'downloading':
        return t.downloading.replace('{percent}', String(progress.value))
      case 'downloaded':
        return version
          ? t.updateDownloaded.replace('{version}', version)
          : t.updateDownloadedUnknown
      case 'not-available':
        return t.upToDate
      case 'error':
        if (failure.value === 'download') return t.downloadFail
        return appInfo.value.isPackaged ? t.checkFail : t.devModeHint
      default:
        return ''
    }
  })

  function reportFailure(kind: UpdateFailure): void {
    failure.value = kind
    const t = i18n.t.settings
    ElMessage.error(
      kind === 'install' ? t.installFail : kind === 'download' ? t.downloadFail : t.checkFail
    )
  }

  function getOffer(version?: string): UpdateOffer {
    const remembered = version ? offers.get(version) : undefined
    const offer = remembered ??
      (activeOffer && (!version || !activeOffer.version) ? activeOffer : undefined) ?? {
        progressHidden: false,
        readyShown: false
      }
    if (version) {
      offer.version = version
      offers.set(version, offer)
    }
    return offer
  }

  // A dismissed version stays hidden for automatic downloads but is still offered for manual updates.
  function showOffer(offer: UpdateOffer, wasActive: boolean): void {
    // The updater re-emits progress and ready events if the old version runs again.
    if (offer.version && offer.version === dismissedVersion && mode.value !== 'manual') {
      dialog.value = null
      return
    }
    if (status.value.state === 'downloaded' || mode.value === 'manual') {
      if (offer.readyShown) {
        if (!wasActive || dialog.value !== 'ready') dialog.value = null
        return
      }
      offer.readyShown = true
      dialog.value = 'ready'
    } else {
      dialog.value = offer.progressHidden || offer.readyShown ? null : 'progress'
    }
  }

  function clearInstall(): void {
    installRequest = undefined
    installPending.value = false
  }

  // Events can arrive out of order: a downloaded offer must not regress to an earlier progress event.
  function acceptStatus(next: UpdateStatusDTO): void {
    const previous = status.value
    if (next.state === 'available' || next.state === 'downloading' || next.state === 'downloaded') {
      const offer = getOffer(next.version)
      const wasActive = offer === activeOffer
      // A queued progress message for this version cannot replace an already downloaded result.
      if (wasActive && previous.state === 'downloaded' && next.state !== 'downloaded') return
      if (!wasActive && installPending.value) clearInstall()
      activeOffer = offer
      status.value = offer.version ? { ...next, version: offer.version } : next
      if (next.state === 'downloaded' && next.message) {
        if (installPending.value) {
          clearInstall()
          reportFailure('install')
        } else failure.value = 'install'
      } else if (!wasActive || previous.state !== 'downloaded') failure.value = null
      showOffer(offer, wasActive)
      return
    }

    status.value = next
    dialog.value = null
    if (next.state === 'error') {
      if (installPending.value) {
        clearInstall()
        reportFailure('install')
      } else if (
        previous.state === 'downloading' ||
        (previous.state === 'available' && mode.value !== 'manual')
      ) {
        reportFailure('download')
      } else if (previous.state !== 'error') {
        if (checkPending.value) reportFailure('check')
        else failure.value = 'check'
      }
    } else {
      activeOffer = undefined
      failure.value = null
      clearInstall()
    }
  }

  // Subscribe before reading the snapshot so an event arriving during startup wins.
  function connect(): () => void {
    if (connection) return () => undefined
    const owner = Symbol()
    connection = owner
    const revision = statusRevision
    // Subscribe first; an event or an accepted manual result outranks the startup snapshot.
    const unsubscribe = window.api.onUpdateStatus((next) => {
      if (connection !== owner) return
      statusRevision++
      acceptStatus(next)
    })
    void (async () => {
      try {
        const response = await window.api.getUpdateStatus()
        if (
          connection === owner &&
          revision === statusRevision &&
          response.success &&
          response.data
        ) {
          acceptStatus(response.data)
        }
      } catch {
        // The settings page can still initiate a fresh check.
      }
    })()
    void (async () => {
      try {
        const response = await window.api.getAppInfo()
        if (connection !== owner || !response.success || !response.data) return
        const previousMode = mode.value
        appInfo.value = response.data
        if (activeOffer && previousMode !== mode.value && status.value.state === 'available') {
          showOffer(activeOffer, true)
        }
      } catch {
        // Update events can still be rendered with platform-appropriate fallback copy.
      }
    })()
    return () => {
      if (connection !== owner) return
      connection = undefined
      unsubscribe()
      dialog.value = null
      checkPending.value = false
      clearInstall()
    }
  }

  async function checkForUpdates(): Promise<void> {
    const owner = connection
    if (!owner || checking.value || status.value.state === 'downloaded') return
    if (!appInfo.value.isPackaged) {
      ElMessage.info(i18n.t.settings.devModeHint)
      return
    }
    const revision = statusRevision
    checkPending.value = true
    failure.value = null
    try {
      const response = await window.api.checkForUpdates()
      if (connection !== owner || revision !== statusRevision) return
      if (response.success && response.data) {
        statusRevision++
        acceptStatus(response.data)
      } else reportFailure('check')
    } catch {
      if (connection === owner && revision === statusRevision) reportFailure('check')
    } finally {
      if (connection === owner) checkPending.value = false
    }
  }

  function dismissDialog(): void {
    if (installPending.value) return
    if (dialog.value === 'progress' && activeOffer) activeOffer.progressHidden = true
    if (dialog.value === 'ready' && installOnQuit.value && activeOffer?.version) {
      dismissedVersion = activeOffer.version
      try {
        localStorage.setItem(DISMISSED_UPDATE_KEY, dismissedVersion)
      } catch {
        // Keep the dismissal in memory when storage is unavailable.
      }
    }
    dialog.value = null
  }

  async function installUpdate(): Promise<void> {
    if (!connection || !canInstall.value || installPending.value) return
    const request = Symbol()
    installRequest = request
    installPending.value = true
    failure.value = null
    try {
      user.flushPendingDrafts()
      const response = await window.api.installUpdate()
      if (installRequest === request && !response.success) {
        clearInstall()
        reportFailure('install')
      }
    } catch {
      if (installRequest === request) {
        clearInstall()
        reportFailure('install')
      }
    }
  }

  return {
    appInfo,
    status,
    dialog,
    failure,
    mode,
    installOnQuit,
    releaseUrl,
    progress,
    checking,
    installPending,
    canInstall,
    needsManualDownload,
    statusText,
    installLabel,
    connect,
    checkForUpdates,
    dismissDialog,
    installUpdate
  }
})
