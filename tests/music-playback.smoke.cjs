/* eslint-disable @typescript-eslint/no-require-imports */
// Run with Electron after building: npm exec electron -- tests/music-playback.smoke.cjs
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { pathToFileURL } = require('node:url')
const { app, BrowserWindow, ipcMain, protocol } = require('electron')
const ts = require('typescript')

require.extensions['.ts'] = (module, filename) => {
  const result = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS }
  })
  module._compile(result.outputText, filename)
}
const { MusicMedia, MUSIC_MEDIA_SCHEME } = require('../src/main/music/media.ts')
const {
  captureSession,
  revokeAllSessions,
  setSession,
  trustIpcSender
} = require('../src/main/ipc/security.ts')
delete require.extensions['.ts']
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'mutsumi-electron-audio-smoke-'))
const profile = path.join(scratch, 'profile')
fs.mkdirSync(profile)
app.setPath('userData', profile)
app.setPath('sessionData', profile)
protocol.registerSchemesAsPrivileged([
  { scheme: MUSIC_MEDIA_SCHEME, privileges: { standard: true, secure: true, stream: true } }
])
const deadline = setTimeout(() => {
  console.error('Electron audio smoke timed out.')
  app.exit(1)
}, 20_000)

app
  .whenReady()
  .then(async () => {
    // A small fixture fits entirely in Chromium's first buffer, so seeking it never tests Range.
    const seconds = 3_600
    const seekSeconds = seconds - 15
    const payload = seconds * 8_000
    const wav = Buffer.alloc(44)
    wav.write('RIFF', 0)
    wav.writeUInt32LE(36 + payload, 4)
    wav.write('WAVEfmt ', 8)
    wav.writeUInt32LE(16, 16)
    wav.writeUInt16LE(1, 20)
    wav.writeUInt16LE(1, 22)
    wav.writeUInt32LE(8_000, 24)
    wav.writeUInt32LE(8_000, 28)
    wav.writeUInt16LE(1, 32)
    wav.writeUInt16LE(8, 34)
    wav.write('data', 36)
    wav.writeUInt32LE(payload, 40)
    const filePath = path.join(scratch, 'fixture.wav')
    const html = path.join(scratch, 'fixture.html')
    fs.writeFileSync(filePath, wav, { flag: 'wx' })
    fs.truncateSync(filePath, wav.length + payload)
    fs.writeFileSync(
      html,
      '<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src \'self\'; media-src mutsumi-audio:"><title>Audio smoke</title>',
      { flag: 'wx' }
    )
    const media = new MusicMedia()
    const mimeType = 'audio/wav'
    const requests = []
    protocol.handle(MUSIC_MEDIA_SCHEME, async (request) => {
      const response = await media.serve(request)
      requests.push({ range: request.headers.get('range'), status: response.status })
      return response
    })
    let lease
    ipcMain.handle('music:playback:get', (event) => {
      // Stand in for a successful login, but keep the real document/session guard for later reads.
      setSession(event, 1)
      const { assertActive } = captureSession(event)
      lease = media.issue(mimeType, assertActive, async () => ({ filePath, mimeType }))
      return { success: true, data: { media: lease } }
    })
    const window = new BrowserWindow({
      show: false,
      webPreferences: {
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        preload: path.join(__dirname, '../out/preload/index.js')
      }
    })
    trustIpcSender(window.webContents, pathToFileURL(html).href)
    await window.loadFile(html)
    const result = await window.webContents.executeJavaScript(
      `(async () => {
    const { data } = await window.api.music.getPlayback();
    const audio = document.createElement('audio');
    audio.muted = true;
    const next = event => new Promise((resolve, reject) => {
      audio.addEventListener(event, resolve, { once: true });
      audio.addEventListener('error', () => reject(new Error(audio.error?.message || 'Media error')), { once: true });
    });
    document.body.append(audio);
    const ready = next('loadedmetadata');
    audio.src = data.media.url;
    await ready;
    await audio.play();
    const unbuffered = !audio.buffered.length || audio.buffered.end(audio.buffered.length - 1) < ${seekSeconds};
    const seeked = next('seeked');
    audio.currentTime = ${seekSeconds};
    await seeked;
    const result = { duration: audio.duration, position: audio.currentTime, playing: !audio.paused, unbuffered };
    audio.pause();
    return result;
  })()`,
      true
    )
    assert.equal(result.duration, seconds)
    assert.equal(result.playing, true)
    assert.ok(result.unbuffered, 'The seek target was already buffered')
    assert.ok(Math.abs(result.position - seekSeconds) < 1)
    assert.ok(
      requests.some(({ range, status }) => status === 206 && /^bytes=[1-9]\d*-/.test(range)),
      `Expected a nonzero range request: ${JSON.stringify(requests)}`
    )
    revokeAllSessions()
    const revoked = await media.serve(new Request(lease.url, { method: 'HEAD' }))
    assert.equal(revoked.status, 403)
    console.log(
      `Electron audio smoke passed: duration=${result.duration}s; seek=${result.position}s; requests=${JSON.stringify(requests)}; revoked=${revoked.status}`
    )
    window.destroy()
    fs.rmSync(html)
    fs.rmSync(filePath)
    clearTimeout(deadline)
    app.exit(0)
  })
  .catch((error) => {
    console.error(error)
    clearTimeout(deadline)
    app.exit(1)
  })
