/**
 * Preload bridge: publishes the typed `window.api` surface into the sandboxed renderer.
 *
 * Every entry is a fixed channel; no generic invoke/send is exposed, so the renderer can
 * only call channels that exist here. Music requests reuse the `IpcResponse` envelope, and
 * music subscriptions return an unsubscribe function so a page can stop listening without
 * touching `ipcRenderer` itself.
 */
import { contextBridge, ipcRenderer } from 'electron'

// A type query shares the contract without adding a runtime dependency to the sandbox.
type MusicApi = import('../common/music').MusicApi

function subscribeMusic<T>(channel: string, callback: (data: T) => void): () => void {
  // Forward only the DTO; the Electron event would expose its sender and IPC internals.
  const listener = (_event: Electron.IpcRendererEvent, data: T): void => callback(data)
  ipcRenderer.on(channel, listener)
  return () => {
    ipcRenderer.removeListener(channel, listener)
  }
}

const musicApi: MusicApi = {
  getStorage: () => ipcRenderer.invoke('music:storage:get'),
  chooseStorage: () => ipcRenderer.invoke('music:storage:choose'),
  migrateStorage: (input) => ipcRenderer.invoke('music:storage:migrate', input),
  onStorageProgress: (callback) => subscribeMusic('music:storage:progress', callback),
  listTracks: (input) => ipcRenderer.invoke('music:tracks:list', input),
  getTracks: (input) => ipcRenderer.invoke('music:tracks:get', input),
  updateMetadata: (input) => ipcRenderer.invoke('music:update-metadata', input),
  removeTracks: (input) => ipcRenderer.invoke('music:tracks:remove', input),
  importTracks: (input) => ipcRenderer.invoke('music:tracks:import', input),
  listPlaylists: () => ipcRenderer.invoke('music:playlist:list'),
  createPlaylist: (input) => ipcRenderer.invoke('music:playlist:create', input),
  renamePlaylist: (input) => ipcRenderer.invoke('music:playlist:rename', input),
  deletePlaylist: (input) => ipcRenderer.invoke('music:playlist:delete', input),
  addToPlaylist: (input) => ipcRenderer.invoke('music:playlist:add', input),
  removeFromPlaylist: (input) => ipcRenderer.invoke('music:playlist:remove', input),
  reorderPlaylist: (input) => ipcRenderer.invoke('music:playlist:reorder', input),
  getPlayback: () => ipcRenderer.invoke('music:playback:get'),
  controlPlayback: (input) => ipcRenderer.invoke('music:playback:control', input),
  onPlaybackChanged: (callback) => subscribeMusic('music:playback:changed', callback),
  listHistory: (input) => ipcRenderer.invoke('music:history:list', input),
  clearHistory: () => ipcRenderer.invoke('music:history:clear'),
  getLyrics: (input) => ipcRenderer.invoke('music:lyrics:get', input),
  requestLyrics: (input) => ipcRenderer.invoke('music:lyrics:request', input),
  searchLyrics: (input) => ipcRenderer.invoke('music:lyrics:search', input),
  markLyricsInstrumental: (input) => ipcRenderer.invoke('music:lyrics:instrumental', input),
  saveLyrics: (input) => ipcRenderer.invoke('music:lyrics:save', input),
  onLyricsChanged: (callback) => subscribeMusic('music:lyrics:changed', callback),
  resolveBilibili: (input) => ipcRenderer.invoke('music:bilibili:resolve', input),
  searchBilibili: (input) => ipcRenderer.invoke('music:bilibili:search', input),
  previewBilibili: (input) => ipcRenderer.invoke('music:bilibili:preview', input),
  confirmBilibili: (input) => ipcRenderer.invoke('music:bilibili:confirm', input),
  openBilibiliSource: (input) => ipcRenderer.invoke('music:bilibili:open-source', input)
}

/** Expose only fixed business channels; Electron is the sole runtime dependency of the sandboxed preload. */
// Only these fixed channels are reachable from the renderer; never expose a generic invoke/send.
const api = {
  music: musicApi,
  createUser: (data) => ipcRenderer.invoke('user:create', data),
  // Forward only options the caller actually set, keeping the IPC payload minimal and schema-safe.
  login: (email, password, options?) =>
    ipcRenderer.invoke('user:login', {
      email,
      password,
      ...(options?.rememberAccount !== undefined
        ? { rememberAccount: options.rememberAccount }
        : {})
    }),
  logout: () => ipcRenderer.invoke('user:logout'),
  getCurrentUser: () => ipcRenderer.invoke('user:session'),
  getRememberedAccount: () => ipcRenderer.invoke('user:remembered-account'),
  loginRemembered: (email, options?) =>
    ipcRenderer.invoke('user:login-remembered', {
      email,
      ...(options?.rememberAccount !== undefined
        ? { rememberAccount: options.rememberAccount }
        : {})
    }),
  forgetRememberedAccount: () => ipcRenderer.invoke('user:forget-remembered-account'),
  createNotebook: (data) => ipcRenderer.invoke('notebook:create', data),
  listNotebooks: () => ipcRenderer.invoke('notebook:list'),
  unlockNotebook: (data) => ipcRenderer.invoke('notebook:unlock', data),
  renameNotebook: (data) => ipcRenderer.invoke('notebook:rename', data),
  lockNotebook: (notebookId) => ipcRenderer.invoke('notebook:lock', { notebookId }),
  deleteNotebook: (notebookId, password) =>
    ipcRenderer.invoke('notebook:delete', { notebookId, password }),
  listDiaries: (notebookId) => ipcRenderer.invoke('diary:list', { notebookId }),
  listDiaryPage: (notebookId, options?) =>
    ipcRenderer.invoke('diary:list-page', {
      notebookId,
      ...(options?.page !== undefined ? { page: options.page } : {}),
      ...(options?.pageSize !== undefined ? { pageSize: options.pageSize } : {})
    }),
  getDiary: (notebookId, diaryId) => ipcRenderer.invoke('diary:get', { notebookId, diaryId }),
  createDiary: (data) => ipcRenderer.invoke('diary:create', data),
  updateDiary: (data) => ipcRenderer.invoke('diary:update', data),
  deleteDiary: (notebookId, diaryId) => ipcRenderer.invoke('diary:delete', { notebookId, diaryId }),
  listItineraries: () => ipcRenderer.invoke('itinerary:list'),
  listAbandonedItineraries: () => ipcRenderer.invoke('itinerary:abandoned'),
  getItinerary: (itineraryId) => ipcRenderer.invoke('itinerary:get', { itineraryId }),
  createItinerary: (data) => ipcRenderer.invoke('itinerary:create', data),
  updateItinerary: (data) => ipcRenderer.invoke('itinerary:update', data),
  deleteItinerary: (itineraryId) => ipcRenderer.invoke('itinerary:delete', { itineraryId }),
  restoreItinerary: (itineraryId) => ipcRenderer.invoke('itinerary:restore', { itineraryId }),
  purgeItinerary: (itineraryId) => ipcRenderer.invoke('itinerary:purge', { itineraryId }),
  getPhotoWall: () => ipcRenderer.invoke('photowall:get'),
  listPhotoWallPhotos: () => ipcRenderer.invoke('photowall:photos'),
  listPhotoWallPhotoPage: (options?) =>
    ipcRenderer.invoke('photowall:photo-page', {
      ...(options?.afterId !== undefined ? { afterId: options.afterId } : {}),
      ...(options?.pageSize !== undefined ? { pageSize: options.pageSize } : {})
    }),
  getPhotoWallLimits: () => ipcRenderer.invoke('photowall:get-limits'),
  setPhotoWallLimits: (limits) => ipcRenderer.invoke('photowall:set-limits', limits),
  setPhotoWallMinImages: (minImages) =>
    ipcRenderer.invoke('photowall:set-min-images', { minImages }),
  addPhotoWallPhotos: (dataUrls) => ipcRenderer.invoke('photowall:add-photos', { dataUrls }),
  setPhotoWallPortrait: (dataUrl) => ipcRenderer.invoke('photowall:set-portrait', { dataUrl }),
  setPhotoWallRounded: (rounded) => ipcRenderer.invoke('photowall:set-rounded', { rounded }),
  deletePhotoWallPhoto: (imageId) => ipcRenderer.invoke('photowall:delete-photo', { imageId }),
  clearPhotoWall: () => ipcRenderer.invoke('photowall:clear'),
  exportPhotoWall: () => ipcRenderer.invoke('photowall:export'),
  exportDiaryBackup: (data) => ipcRenderer.invoke('diary:backup-export', data),
  importDiaryBackup: (data) => ipcRenderer.invoke('diary:backup-import', data),
  getCloseBehavior: () => ipcRenderer.invoke('window:get-close-behavior'),
  setCloseBehavior: (data) => ipcRenderer.invoke('window:set-close-behavior', data),
  resolveClose: (data) => ipcRenderer.invoke('window:resolve-close', data),
  resetWindowSize: () => ipcRenderer.invoke('window:reset-size'),
  // Subscribe to the main-process "window about to close" query and return an unsubscribe function.
  // Subscriptions return an unsubscribe function so components can clean up on unmount.
  onCloseQuery: (callback) => {
    const listener = (_event, action): void => callback(action)
    ipcRenderer.on('app:close-query', listener)
    return () => ipcRenderer.removeListener('app:close-query', listener)
  },
  getAppInfo: () => ipcRenderer.invoke('update:get-info'),
  getUpdateStatus: () => ipcRenderer.invoke('update:get-status'),
  getUpdateSettings: () => ipcRenderer.invoke('update:get-settings'),
  setAutoCheck: (autoCheck) => ipcRenderer.invoke('update:set-auto-check', { autoCheck }),
  checkForUpdates: () => ipcRenderer.invoke('update:check'),
  installUpdate: () => ipcRenderer.invoke('update:install'),
  // Subscribe to main-process update status broadcasts.
  onUpdateStatus: (callback) => {
    const listener = (_event, status): void => callback(status)
    ipcRenderer.on('update:status', listener)
    return () => ipcRenderer.removeListener('update:status', listener)
  },
  // Subscribe to main-process session revocation (system lock / shutdown).
  onSessionRevoked: (callback) => {
    const listener = (): void => callback()
    ipcRenderer.on('session:revoked', listener)
    return () => ipcRenderer.removeListener('session:revoked', listener)
  }
}

// Keep the existing startup call working without exposing arbitrary send/invoke channels.
contextBridge.exposeInMainWorld('electron', {
  ipcRenderer: {
    send: (channel: 'vue-app-ready'): void => {
      if (channel === 'vue-app-ready') ipcRenderer.send('vue-app-ready')
    }
  }
})
contextBridge.exposeInMainWorld('api', api)
