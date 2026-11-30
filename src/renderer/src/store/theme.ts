/**
 * Appearance store: keeps the light / dark / system preference, persists it to
 * localStorage and mirrors the resolved scheme onto the document root so CSS
 * variables and Element Plus both follow it.
 */
export type ThemeMode = 'light' | 'dark' | 'system'

const STORAGE_KEY = 'appearance:theme'
const DARK_QUERY = '(prefers-color-scheme: dark)'

function readStoredMode(): ThemeMode {
  try {
    const stored = localStorage.getItem(STORAGE_KEY)
    if (stored === 'light' || stored === 'dark' || stored === 'system') return stored
  } catch {
    // Storage can be unavailable; fall back to the system preference.
  }
  return 'system'
}

/** Applies the resolved scheme to <html>; exported so boot can call it early. */
export function applyTheme(isDark: boolean): void {
  const root = document.documentElement
  root.classList.toggle('dark', isDark)
  root.dataset.theme = isDark ? 'dark' : 'light'
  root.style.colorScheme = isDark ? 'dark' : 'light'
}

export const useThemeStore = defineStore('theme', () => {
  const mode = ref<ThemeMode>(readStoredMode())
  // jsdom-based tests do not implement matchMedia; fall back to the light scheme.
  const media =
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia(DARK_QUERY)
      : null
  const systemPrefersDark = ref(media?.matches ?? false)

  const isDark = computed(
    () => mode.value === 'dark' || (mode.value === 'system' && systemPrefersDark.value)
  )

  function setMode(next: ThemeMode): void {
    mode.value = next
    try {
      localStorage.setItem(STORAGE_KEY, next)
    } catch {
      // Persisting is best effort; the in-memory choice still applies.
    }
  }

  if (media) {
    media.addEventListener('change', (event) => {
      systemPrefersDark.value = event.matches
    })
  }

  // Runs immediately so the first paint already uses the stored scheme.
  watch(isDark, applyTheme, { immediate: true })

  return { mode, isDark, setMode }
})
