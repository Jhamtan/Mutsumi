# Music backend (phase 1)

The authenticated renderer uses `window.api.music`. IPC methods return the standard
`IpcResponse<T>` envelope. Use the stable `code` on errors; do not display raw
backend messages as localized UI copy. The shared contract is in
[src/common/music.ts](../src/common/music.ts).

## Storage and data

- The running environment's `userData/music` contains `tracks/` and `cache/`.
  Development already overrides Electron's `userData` with `mutsumi-dev`; it
  uses the repository's development SQLite database, not the installed database.
  A chosen parent gets a `mutsumi-music-dev` (development) or `mutsumi-music`
  (packaged) child. Ownership markers bind the managed folder to the profile and
  location. These directories are owned by the application; do not use them as
  arbitrary import folders or rename their files externally.
- Subscribe to `onStorageProgress`, call `chooseStorage()`, then pass exactly that
  selected path to `migrateStorage({ parent, mode })`. Use `parent: null` to move
  or copy back to the default. `copy` keeps the originals. `move` verifies the
  destination before SQLite switches all paths and attempts source cleanup after
  commit. Check `phase`, `root`, and `issues` even in a successful IPC envelope.
  A failed or interrupted migration preserves the originals or verified copies;
  retrying can reuse identical files. A `done` result with cleanup issues means
  the library uses the new location and some old copies may remain.
- A missing or disconnected root is reported as unavailable, not silently replaced.
  Reconnect the disk at the same path before migrating. A missing file in the
  library must be restored (or re-imported) before the storage can migrate.
- A file/folder is chosen in a native dialog. A scan walks directories without
  following links. Up to 200 tracks are processed per import; the result reports
  duplicates, unreadable subfolders, per-file issues and whether the scan was
  truncated. The original files are not modified. Supported formats include MP3,
  AAC/M4A, FLAC, PCM WAV, Ogg Vorbis/Opus and audio-only WebM; missing tags
  are allowed. Local embedded artwork is not extracted.
- Tracks, playlists, current queue, and history are scoped to the logged-in user.
  Use `kind: 'favorites'` to localize the built-in playlist label. Playlist reorder
  must submit every existing track ID in the desired order. A playback queue is
  a snapshot of its source playlist, not a reference to its live ordering.

## Playback integration

Use one `HTMLAudioElement`; no renderer filesystem access is required.

1. Subscribe to `onPlaybackChanged` and call `getPlayback()` to load the persisted
   state. Restart restores the last queue/position, but does not autoplay. Set
   `audio.src` only when the opaque URL changes, and apply saved position once
   metadata is ready. If `mediaError` is set, show the localized unavailable state.
2. Use `controlPlayback` to select a track/playlist, play, pause, seek, step,
   replace the queue, or change volume or mode. Apply the returned `isPlaying`,
   `positionSeconds` and `volume`. Playback and decoding are performed by the
   media element, including any media-policy enforcement by Chromium.
3. Acknowledge actual playback with `started` and report `ended`, both with the
   current `revision`. Acknowledgments never count multiple times within a play.
   Report `progress` sparingly (for example every 5 seconds and before a pause)
   with the revision captured for that play. Pause and resume advance the revision
   even when the media URL stays the same. Do not repeatedly seek in response to
   progress notifications; late events must not affect the resumed or next track.
4. On logout/session revocation, stop playback and clear the media element. The
   backend refuses new requests on revoked URLs. On expiration, request a fresh
   snapshot rather than saving the transient URL. Playback URLs are not generic
   file URLs and support byte ranges for seeking.

## Public Bilibili audio

- `resolveBilibili` supports BV IDs, video URLs, short links and public lists.
  Video part entries carry a confirmed CID and page. Search/list results may only
  identify a BV. For a multipart video, resolve its parts and pass the selected
  `page` to `previewBilibili`; omitting it returns `BILIBILI_PART_REQUIRED`.
  A bare collection ID may also need `ownerId`, depending on the list endpoint;
  an applicable space link supplies that context. Favorites use the numeric media ID.
- `searchBilibili` applies inclusive seconds filters to the selected upstream
  results page. `hasMore` describes upstream pagination, so an empty page after
  filtering can still have a next page.
- `previewBilibili` downloads only an independent DASH AAC audio representation.
  The cache is bounded and a preview expires after 30 minutes or earlier if
  evicted by a newer preview in the same window. Play the preview
  URL directly without changing the persisted queue. Call `confirmBilibili` with
  its preview ID and a playlist ID to store the audio and link the track to the
  playlist in one database transaction. A changed cache file is rejected with
  `MUSIC_FILE_INVALID`; request a fresh preview. The same BV and CID share one
  library record per user, even if the uploader reorders the parts. Confirming
  a fresh preview updates the canonical part URL used by `openBilibiliSource`.
- Only publicly accessible media is supported. Login-only, protected or
  unavailable streams return explicit errors. There is no full-video fallback,
  and the backend does not share login cookies.
- Search, video and collection results carry `rawTitle`, `originalTitle`,
  `translatedTitle` and `artist`. The shared pure parser in
  `src/common/music-normalize.ts` strips upload noise tags, extracts quoted and
  parenthesized translated names plus CV or separator-based artists, and fills a
  missing title side with the other side. `metadataSource` is `auto` when a
  pattern matched, `fallback` when only the raw title or uploader is known, and
  `manual` after a user correction. Stored rows keep `rawTitle` and `sourceUrl`
  for display and the original Bilibili page link.
- `updateMetadata` saves manual `originalTitle`, `translatedTitle` and `artist`
  for a library track and marks the row `manual`. Confirm calls may include the
  same metadata override when saving a preview. Later automatic normalization
  keeps `manual` titles and artist while refreshing objective fields such as the
  canonical part URL and raw title, so user corrections are never silently
  overwritten. Databases created before these columns existed gain them through
  the additive migration in `src/main/database/music-metadata-migration.ts`.

## Online lyrics

- Lyrics are cached in the `music_lyrics` table, one row per user and track. The
  new table is created by the existing `sequelize.sync()` on startup; no lyric
  files are written into the managed music root, so storage migration and
  cleanup stay untouched. Removing a track deletes its cached lyric row in the
  same transaction.
- A row stores `source` (`lrclib`, `netease`, `qqmusic` or `manual`),
  `providerTrackId`, `lrcText`, optional `translatedLrcText`, `status`
  (`matched`, `instrumental`, `not_found` or `error`), `errorCode`, `matchedAt`,
  `retryAfter` and timestamps. Manual saves and manual instrumental marks use
  `source: 'manual'`.
- `getLyrics({ trackId })` is a pure SQLite cache read and never uses the
  network. `requestLyrics({ trackId })` returns the cached row immediately plus
  `searching: true` when the main process scheduled a background lookup, then
  pushes the updated row through `onLyricsChanged`. Audio playback and the
  request IPC are not blocked by the lookup. Only the requesting window receives
  the event, and only while its captured session is active.
- Automatic lookups try `lrclib`, then `netease`, then `qqmusic` only when the
  previous provider had no result or failed. Search terms prefer the normalized
  `originalTitle` + `artist`, then `translatedTitle`, then `rawTitle`. LRCLIB
  `instrumental` results stop the chain and are cached as `instrumental`.
  Explicit searches (`searchLyrics`) always go to the network, can force one
  provider and can override the title and artist; failed explicit searches keep
  existing usable lyrics and report `preserved: true`.
- Cached `matched`, `instrumental` and `manual` rows never trigger automatic
  lookups. `not_found` rows retry after a 30-minute cooldown and `error` rows
  after a 2-minute cooldown; playback during the cooldown only reads the cache.
  Automatic lookups never overwrite a `manual` row or a row changed while the
  lookup was in flight. An explicit user save or search is the only path that
  replaces a manual row.
- Use `markLyricsInstrumental({ trackId })` to show "instrumental, no lyrics",
  and `saveLyrics({ trackId, lrcText, translatedLrcText? })` for pasted or
  imported LRC text. Both write a manual row. IPC errors use `LYRIC_*` codes
  (for example `LYRIC_TIMEOUT`, `LYRIC_RATE_LIMITED`, `LYRIC_PARSE_FAILED`,
  `LYRIC_UNAVAILABLE`); providers never forward upstream response text to the
  renderer.

## Mortis workspace

Open **Switch to Mortis** on Home or switch workspaces in Settings. The bottom
player stays visible across workspaces while a queue exists. A Bilibili preview
uses the same player but leaves the saved queue and history unchanged. Under
Mortis Settings, select a folder and choose Move or Copy before starting a
migration. Removing a library track never changes its original import file.
Track rows, search results and the player show the normalized title first, with
the preserved raw title as a hoverable and truncated reference that opens the
Bilibili source; the player, library, playlist, history and discovery views
offer a metadata editor with the raw title and an accuracy hint.

After building, `npm exec electron -- tests/mortis-window.smoke.cjs` exercises
workspace routing, sidebar collapse, and the scrollable library at 900×670 and
1920×1080, plus opening the lyrics drawer and checking synchronized line
highlighting. Set `MORTIS_SMOKE_OUTPUT` to an empty directory to capture discovery
and both library viewports. The fixture supplies synthetic track and lyric data
without making network requests.

## Verification

Create the ignored `outputs/security-test-tmp` directory as release CI does, then
run `npm test` for deterministic tests with temporary SQLite databases and
mocked upstream HTTP responses. After `npm run build`, run
`npm exec electron -- tests/music-playback.smoke.cjs` on a desktop session (with
`ELECTRON_RUN_AS_NODE` unset) to exercise the bundled preload, audio element and
seek behavior in Electron.

### Online lyrics manual verification

1. Import a saved track, open Mortis and play it. Confirm audio starts before the
   lyrics drawer shows any result; the panel reads the SQLite cache first and the
   main process fetches online lyrics in the background.
2. Open the lyrics button in the player bar. Confirm a matched track shows its
   source badge, highlights the current line while playing, and seeks when a
   line is clicked. Play a track with a translation and confirm both lines show.
3. With the network blocked, confirm a new track shows the loading state and
   then either the cached failure or a timeout message; audio keeps playing.
   Restore the network, use "Find different lyrics" with a forced source, and
   confirm a successful result replaces the cached row.
4. Mark a track as instrumental and restart the app; confirm the panel still
   shows "Instrumental track, no lyrics." and no provider request is made while
   it remains cached.
5. Paste or import an `.lrc` file, save, and confirm playback follows the new
   timeline. Trigger a background lookup for the same track and confirm the
   manual row is kept. Switch to another source explicitly and confirm the user
   action may replace it, or reports that the old lyrics were preserved when the
   lookup fails.
6. Remove a track from the library and confirm no lyric row remains for it in
   SQLite (`SELECT COUNT(*) FROM music_lyrics WHERE track_id = ?`). Confirm no
   lyric file was written under the managed music root.
7. Check logs for `[Lyrics]` failures: they should contain only provider, track
   id and stable `LYRIC_*` or `MUSIC_*` codes, never lyric text or raw upstream
   responses.
