/**
 * Navigation memory shared by every entry point: the sidebar and the home
 * shortcuts both point at the last visited trips destination (list, detail,
 * editor or abandoned list) instead of always resetting to `/trips`.
 */
export const useNavigationStore = defineStore('navigation', () => {
  const tripsPath = ref('/trips')

  function rememberTripsPath(path: string): void {
    tripsPath.value = path
  }

  function resetTripsPath(): void {
    tripsPath.value = '/trips'
  }

  return { tripsPath, rememberTripsPath, resetTripsPath }
})
