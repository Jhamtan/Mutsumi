/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/explicit-function-return-type -- Standalone Electron smoke fixture. */
// Build first, then run with Electron: npm exec electron -- tests/mortis-window.smoke.cjs
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { setTimeout: delay } = require('node:timers/promises')
const { app, BrowserWindow, ipcMain, nativeTheme } = require('electron')

nativeTheme.themeSource = 'light'

const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'mutsumi-mortis-window-'))
app.setPath('userData', profile)
app.setPath('sessionData', profile)

const track = {
  id: 1,
  title: 'Evening Lines',
  rawTitle: null,
  originalTitle: null,
  translatedTitle: null,
  artist: 'Mortis Sessions',
  metadataSource: null,
  album: 'Quiet Hours',
  durationSeconds: 247,
  source: 'local',
  sourceUrl: null,
  bvid: null,
  cid: null,
  page: null,
  coverUrl: null,
  sizeBytes: 10_000,
  codec: 'PCM',
  bitrate: 128_000,
  sampleRate: 44_100,
  channels: 2,
  createdAt: '2026-12-01T12:00:00Z',
  updatedAt: '2026-12-01T12:00:00Z'
}
const tracks = Array.from({ length: 30 }, (_, index) => ({
  ...track,
  id: index + 1,
  title: index ? `Quiet Hours ${index + 1}` : track.title
}))
const defaultRoot = path.join(profile, 'music')
const replies = {
  'user:session': {
    id: 1,
    name: 'Mortis Demo',
    email: 'mortis@example.test',
    createdAt: track.createdAt,
    updatedAt: track.updatedAt
  },
  'window:get-close-behavior': { action: 'tray', remember: false },
  'update:get-info': {
    name: 'Mutsumi',
    version: '1.0.5',
    repoUrl: 'https://github.com/Jhamtan/Mutsumi',
    isPackaged: false
  },
  'update:get-settings': { autoCheck: false },
  'update:get-status': { state: 'idle' },
  'music:storage:get': { root: defaultRoot, defaultRoot, isDefault: true, available: true },
  'music:playback:get': {
    state: {
      trackId: 1,
      playlistId: 1,
      queueTrackIds: [1, 2, 3],
      positionSeconds: 82,
      volume: 0.7,
      mode: 'repeat-all',
      revision: 2
    },
    isPlaying: false,
    media: null,
    mediaError: null
  },
  'music:playlist:list': [
    { id: 1, kind: 'favorites', name: 'Favorites', trackIds: [1, 2, 3] },
    { id: 2, kind: 'custom', name: 'Quiet Hours', trackIds: [2, 3] }
  ],
  'music:tracks:list': { items: tracks, nextOffset: null },
  'music:lyrics:get': null,
  'music:lyrics:request': {
    lyric: {
      trackId: 1,
      source: 'lrclib',
      providerTrackId: '42',
      lrcText:
        '[00:00.00]First smoke line\n[01:20.00]Second smoke line\n[01:30.00]Third smoke line',
      translatedLrcText: '[01:20.00]Second translated line',
      status: 'matched',
      errorCode: null,
      matchedAt: '2026-12-01T12:00:00Z',
      retryAfter: null,
      updatedAt: '2026-12-01T12:00:00Z'
    },
    searching: false
  },
  'music:bilibili:search': {
    page: 1,
    hasMore: false,
    items: [
      {
        bvid: 'BV1GJ411x7h7',
        cid: null,
        page: null,
        title: 'Paper Skies',
        rawTitle: 'Paper Skies',
        originalTitle: 'Paper Skies',
        translatedTitle: 'Paper Skies',
        artist: 'Mortis Sessions',
        metadataSource: 'fallback',
        album: null,
        coverUrl: null,
        durationSeconds: 215,
        sourceUrl: 'https://www.bilibili.com/video/BV1GJ411x7h7'
      },
      {
        bvid: 'BV1xx411c7mD',
        cid: null,
        page: null,
        title: 'Soft Latitude',
        rawTitle: 'Soft Latitude',
        originalTitle: 'Soft Latitude',
        translatedTitle: 'Soft Latitude',
        artist: 'Evening Radio',
        metadataSource: 'fallback',
        album: null,
        coverUrl: null,
        durationSeconds: 302,
        sourceUrl: 'https://www.bilibili.com/video/BV1xx411c7mD'
      }
    ]
  }
}
for (const [channel, data] of Object.entries(replies))
  ipcMain.handle(channel, () => ({ success: true, data }))
ipcMain.handle('music:tracks:get', (_event, { trackIds }) => ({
  success: true,
  data: tracks.filter(({ id }) => trackIds.includes(id))
}))

async function waitFor(window, script, label) {
  for (let attempt = 0; attempt < 80; attempt++) {
    if (await window.webContents.executeJavaScript(script)) return
    await delay(75)
  }
  throw new Error(`Timed out waiting for ${label}`)
}

async function viewport(window, width, height) {
  // Electron's native size is in DIPs. Override metrics for repeatable CSS viewports on HiDPI displays.
  // Resize the real window too: native capturePage() captures the widget surface,
  // so a metrics-only override would leave the screenshot at the old window size.
  window.setContentSize(width, height)
  await window.webContents.debugger.sendCommand('Emulation.setDeviceMetricsOverride', {
    width,
    height,
    deviceScaleFactor: 1,
    mobile: false
  })
  await waitFor(
    window,
    `innerWidth === ${width} && innerHeight === ${height}`,
    `${width}×${height} viewport`
  )
}

// Hidden windows tick rAF/transitions sparsely, so a fixed sleep can land on the
// route enter transition (page root still at opacity 0). Poll the computed style.
const SETTLED = `(() => {
  const main = document.querySelector('[data-testid="workspace-content"]');
  const page = main && main.firstElementChild;
  if (!page) return false;
  if (/page-(enter|leave)/.test(String(page.className))) return false;
  return getComputedStyle(page).opacity === '1';
})()`

async function capture(window, output, name) {
  if (!output) return
  // CDP Page.captureScreenshot with fromSurface can wait forever on a compositor
  // surface that hidden windows never produce; Electron's native API always works.
  await waitFor(window, SETTLED, 'settled page before capture')
  await delay(240)
  const image = await window.webContents.capturePage()
  fs.writeFileSync(path.join(output, name), image.toPNG(), { flag: 'wx' })
}

async function layout(window, width, height, output) {
  await viewport(window, width, height)
  const result = await window.webContents.executeJavaScript(`(() => {
    const main = document.querySelector('[data-testid="workspace-content"]');
    const footer = document.querySelector('[data-testid="workspace-player"]');
    const app = document.querySelector('#app');
    main.scrollTop = 1000;
    const mainRect = main.getBoundingClientRect();
    const playerRect = footer.getBoundingClientRect();
    const visible = { viewport: [innerWidth, innerHeight], playerBottom: playerRect.bottom,
      playerTop: playerRect.top, mainBottom: mainRect.bottom, pageHeight: app.scrollHeight,
      pageWidth: app.scrollWidth, mainScroll: main.scrollTop, color: getComputedStyle(footer.firstElementChild).backgroundColor };
    main.scrollTop = 0;
    return visible;
  })()`)
  assert.ok(result.mainScroll > 0, 'The long library page needs an independent scroll area')
  assert.ok(
    result.mainBottom <= result.playerTop + 1,
    'The player must not cover scrollable content'
  )
  assert.ok(Math.abs(result.playerBottom - height) < 2, 'The player should remain at the bottom')
  assert.ok(
    result.pageHeight <= height + 1 && result.pageWidth <= width + 1,
    'The shell must not introduce an outer scrollbar'
  )
  await capture(window, output, `mortis-${width}.png`)
  return result
}

async function run() {
  const output = process.env.MORTIS_SMOKE_OUTPUT
  if (output) fs.mkdirSync(output, { recursive: true })
  const window = new BrowserWindow({
    show: false,
    frame: false,
    width: 900,
    height: 670,
    useContentSize: true,
    webPreferences: {
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,
      preload: path.resolve(__dirname, '../out/preload/index.js')
    }
  })
  const errors = []
  window.webContents.on('console-message', (event) => {
    if (event.level === 'error') errors.push(event.message)
  })
  window.webContents.debugger.attach('1.3')
  await window.loadFile(path.resolve(__dirname, '../out/renderer/index.html'), { hash: '/home' })
  await viewport(window, 900, 670)
  await waitFor(
    window,
    '!!document.querySelector(\'main a[href="#/mortis"]\')',
    'Mortis entry on Home'
  )
  await window.webContents.executeJavaScript(
    'document.querySelector(\'main a[href="#/mortis"]\').click()'
  )
  await waitFor(
    window,
    'location.hash === "#/mortis/discover" && !!document.querySelector(\'aside nav a[href="#/mortis/library"]\')',
    'Mortis discovery route'
  )
  await waitFor(
    window,
    '!!document.querySelector(\'[data-testid="mortis-discover-input"]\')',
    'discovery controls'
  )
  await window.webContents.executeJavaScript(`(() => {
    const input = document.querySelector('[data-testid="mortis-discover-input"]');
    input.value = 'ambient';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.form.requestSubmit();
  })()`)
  await waitFor(
    window,
    '!!document.querySelector("main")?.innerText.includes("Paper Skies")',
    'discovery results'
  )
  await capture(window, output, 'mortis-discover.png')
  await window.webContents.executeJavaScript(
    'document.querySelector(\'aside nav a[href="#/mortis/library"]\').click()'
  )
  await waitFor(
    window,
    '!!document.querySelector("main")?.innerText.includes("Quiet Hours 30") && !!document.querySelector(\'[data-testid="workspace-player"]\')?.innerText.includes("Evening Lines")',
    'library and player'
  )
  await window.webContents.executeJavaScript(
    'document.querySelector(\'[data-testid="mortis-player-lyrics"]\').click()'
  )
  await waitFor(
    window,
    '!!document.querySelector(\'[data-testid="mortis-lyrics-panel"]\')',
    'lyrics drawer'
  )
  await waitFor(
    window,
    '!!document.querySelector(\'[data-testid="mortis-lyrics-synced"]\')?.innerText.includes("Second translated line")',
    'synced lyrics with translation'
  )
  await waitFor(
    window,
    '!!document.querySelector(\'[data-testid="mortis-lyrics-synced"] [aria-current="true"]\')?.innerText.includes("Second smoke line")',
    'active lyric line at the saved position'
  )
  await window.webContents.executeJavaScript(
    'document.querySelector(\'[data-testid="mortis-lyrics-close"]\').click()'
  )
  await waitFor(
    window,
    'document.querySelector(\'[data-testid="mortis-player-lyrics"]\')?.getAttribute("aria-expanded") === "false"',
    'lyrics drawer closed'
  )
  const defaultLayout = await layout(window, 900, 670, output)
  await window.webContents.executeJavaScript(
    'document.querySelector("aside .collapse-toggle").click()'
  )
  await waitFor(
    window,
    'document.querySelector("aside").getBoundingClientRect().width < 70',
    'condensed sidebar'
  )
  await window.webContents.executeJavaScript(
    'document.querySelector("aside .collapse-toggle").click()'
  )
  await waitFor(
    window,
    'document.querySelector("aside").getBoundingClientRect().width > 225',
    'full sidebar'
  )
  const wideLayout = await layout(window, 1920, 1080, output)
  assert.deepEqual(
    await window.webContents.executeJavaScript(
      'Array.from(document.querySelectorAll(\'[data-testid="workspace-bottom-nav"] a\')).map(link => link.hash)'
    ),
    ['#/mortis/settings']
  )
  await window.webContents.executeJavaScript(
    'document.querySelector(\'[data-testid="workspace-bottom-nav"] a\').click()'
  )
  await waitFor(
    window,
    'document.querySelector(\'[data-testid="music-storage-root"]\')?.textContent.includes("music")',
    'music directory in Settings'
  )
  await window.webContents.executeJavaScript(
    'document.querySelector(\'[data-testid="switch-workspace"]\').click()'
  )
  await waitFor(
    window,
    'location.hash === "#/settings" && !!document.querySelector(\'[data-testid="workspace-player"]\') && !document.querySelector(\'[data-testid="music-storage-root"]\')',
    'Mutsumi with the preserved queue'
  )
  assert.deepEqual(errors, [])
  console.log(`Mortis Electron window smoke passed: ${JSON.stringify([defaultLayout, wideLayout])}`)
  window.destroy()
}

const timeout = setTimeout(() => app.exit(1), 40_000)
app
  .whenReady()
  .then(run)
  .then(() => {
    clearTimeout(timeout)
    app.exit(0)
  })
  .catch((error) => {
    console.error(error)
    clearTimeout(timeout)
    app.exit(1)
  })
