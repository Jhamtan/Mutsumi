# Mutsumi

**English** | [简体中文](./README_zh.md)

[![GitHub release](https://img.shields.io/github/v/release/Jhamtan/Mutsumi?include_prereleases)](https://github.com/Jhamtan/Mutsumi/releases)
[![License: GPL-3.0](https://img.shields.io/badge/license-GPL--3.0-blue)](./LICENSE)
![Platforms](https://img.shields.io/badge/platform-Windows%20%7C%20macOS%20%7C%20Linux-lightgrey)

A local-first desktop journal for Windows, macOS and Linux. Saved diary entries
and their images are encrypted with AES-256-GCM in password-protected notebooks.
Mutsumi also includes trip planning, a photo wall with Wallpaper Engine export,
and the Mortis music workspace.

Journaling, local music imports and playback work offline. There is no account
server, sync or telemetry. Optional GitHub updates, requests for public
Bilibili audio and online lyric lookups through LRCLIB, NetEase Cloud Music
and QQ Music use the network.

## Features

### Home space

A greeting for the signed-in user plus quick entries to trips, the photo wall,
notebooks and settings, laid out on the same themed surface as the rest of the
workspace.

### Accounts and sessions

- Local registration and sign-in; passwords are hashed with bcrypt and the
  signed-in identity is confirmed by the main process session, never by
  `localStorage`.
- Optional "remember me" through the OS keychain (`safeStorage`). The stored
  password is never returned to the renderer, and the feature refuses to fall
  back to plaintext when OS encryption is unavailable.
- Sessions are revoked when the OS screen locks or the machine shuts down
  (Windows, macOS). Linux also revokes on suspend and shutdown using
  `dbus-monitor` and FreeDesktop / GNOME / Cinnamon / MATE / Xfce lock signals.

### Encrypted notebooks and diaries

- Each notebook wraps its own random 256-bit data key under the notebook
  password with scrypt + AES-256-GCM.
- Diary Markdown and images are encrypted with per-entry authentication binding
  (AAD). Keys exist only in main-process memory while a notebook is unlocked and
  are dropped on lock, sign-out and navigation.
- Notebooks can be renamed, and deleted after re-entering the password — which
  also purges that notebook's local drafts and draft images.

### Markdown editor

Split edit/preview, source mode, inline image insertion, a markdownlint-based
formatting action and a built-in syntax reference. Preview HTML is sanitized
with DOMPurify before rendering.

### Local drafts

The editor restores per-account / per-notebook / per-entry drafts, autosaves
after typing pauses, keeps the selected time and draft image references, and
flushes pending edits when you leave or reload. Discarding a draft asks for
confirmation and never deletes a saved entry.

> Drafts are stored in **unencrypted `localStorage`**, separately from the
> encrypted diary database and backups. Use Mutsumi on a trusted device.

### Trip itineraries

- Dedicated list, diagram and editing pages.
- The diagram shows start / intermediate / end places, transport arrows, arrival
  and departure clocks and stay durations; the title is the itinerary name and
  the subtitle is the departure's local calendar date.
- Click the diagram to edit the name, places and travel legs in dialogs; add
  intermediate stops from the top-right control.
- Abandoned trips can be restored or permanently deleted, and the sidebar
  returns to the last valid trip subpage within a sign-in session.

### Photo wall

Upload photos plus an optional foreground character cutout, preview a scrolling
wall with paged thumbnails, and export a Wallpaper Engine web wallpaper archive.

### Mortis music player

Choose **Switch to Mortis** on Home, or switch between Mortis and Mutsumi in
**Settings**. The player stays available in either workspace while a queue
exists. Restarting restores the saved queue and position without autoplay.

- Import audio files or scan a folder without changing the originals. Search
  your library, play or remove selected tracks, manage playlists and favorites,
  and replay or clear recent plays.
- Find public Bilibili audio by keyword, BV ID or video link, collection, or
  favorites folder. Filter by duration, preview a selected part before saving
  it to a playlist, and open the source video from the app.
- Bilibili results and saved tracks show a normalized original title,
  translated title and artist. The raw upload title is kept as a truncated
  reference with a tooltip that opens the source video. Edit the original
  title, translated title or artist from discovery results, the library,
  playlists, history or the player bar; manual corrections are marked and are
  not overwritten by later automatic imports.
- Look up synchronized lyrics while a track plays. Lyrics are cached per track
  in SQLite; cached matches, instrumental tracks and manual entries skip
  automatic network requests. The app reads the cache first and searches in the
  background with LRCLIB, falling back to NetEase Cloud Music and QQ Music only
  when needed. The lyric panel follows playback, seeks to a clicked line, shows
  translations, switches sources or keywords, imports or pastes LRC text, and
  marks a track as instrumental; manually saved lyrics are never overwritten by
  automatic lookups. Editing a track's title, translated title or artist retries
  a failed lookup, manual lyric changes appear in other windows signed in to the
  same account, switching tracks cancels stale lookups, and a multi-source
  search stops after 20 seconds.
- In **Mortis → Settings → Music file storage**, view the current directory or
  move or copy the managed music and preview cache to another local drive.

Mortis is [unreleased](./CHANGELOG.md#unreleased). Build this branch to try it;
see the [music guide](./docs/music-backend.md) for storage details and playback tests.

### Diary backup

Export a whole notebook, including its saved images, into an encrypted and
versioned `.zip` archive. Importing creates a new, unlocked notebook in the
current account and never overwrites existing notebooks.

### Appearance and language

Light, dark and system-following appearance modes, persisted locally and applied
to both the app shell and Element Plus components. The whole UI is available in
Chinese and English and can be switched at runtime.

### Tray, window and updates

- Tray icon with a remembered close policy: hide to tray or quit.
- The window restores its last size on launch.
- Update checks against GitHub Releases, an About card with a manual check, and
  an optional check on launch (enabled by default). Supported builds show download
  progress and let the download continue in the background. On Windows, choosing
  **Later** or closing the ready prompt dismisses it for that version.
  Mutsumi tries to install it the next time you quit normally, without reopening
  the app. If closing the window hides it to the tray, choose **Quit** from the
  tray menu instead. You can also install from **Settings → About & updates**.
  Other supported builds require you to start installation explicitly; the
  unsigned macOS build links to the release for a manual download.

## Tech stack

| Area            | Choice                                                                        |
| --------------- | ----------------------------------------------------------------------------- |
| Shell           | Electron + [electron-vite](https://electron-vite.org/)                        |
| UI              | Vue 3 (Composition API) + TypeScript, Element Plus, UnoCSS                    |
| State / routing | Pinia, Vue Router (hash history)                                              |
| Persistence     | Sequelize + sequelize-typescript on SQLite (`sqlite3`)                        |
| Crypto          | `bcryptjs`, Node `crypto` scrypt + AES-256-GCM                                |
| Content         | `marked` + `DOMPurify`, `markdownlint`, `zod`                                 |
| Desktop         | `electron-store`, `electron-log`, `electron-updater`, `yazl`/`yauzl`, `sharp` |
| Tests           | Vitest + `@vue/test-utils` + jsdom, plus `node --test` regression suites      |
| Packaging       | electron-builder (NSIS, DMG/ZIP, AppImage/snap/deb)                           |

## Requirements

- Node.js 22+ and npm 10+ (the project is verified with Node 22 and npm 10).
- `npm install` runs `electron-builder install-app-deps`, which rebuilds the
  native modules (`sqlite3`, `sharp`) against the Electron runtime. A C++ build
  toolchain may be required on platforms without prebuilt binaries.

## Development

```bash
# install dependencies (also rebuilds native modules for Electron)
npm install

# start the app with hot reload
npm run dev

# production build: bundle main/preload/renderer, then type-check
npm run build

# preview a production build
npm start
```

| Script                    | Description                                                      |
| ------------------------- | ---------------------------------------------------------------- |
| `npm run dev`             | Development app with HMR                                         |
| `npm start`               | Preview the built app                                            |
| `npm run build`           | `electron-vite build` followed by a full type-check              |
| `npm run icons`           | Regenerate `build/icon.{ico,icns,png}` from `resources/icon.png` |
| `npm run typecheck`       | Type-check main, renderer and test projects                      |
| `npm run lint`            | ESLint                                                           |
| `npm run format`          | Prettier                                                         |
| `npm run test:unit`       | Vitest unit suite                                                |
| `npm run test:security`   | Isolated security suite (single worker)                          |
| `npm run test:regression` | CommonJS regression tests                                        |
| `npm test`                | Unit + regression                                                |
| `npm run test:coverage`   | Coverage run (90% thresholds on covered modules)                 |

An unpackaged run keeps its own state: the main process renames itself to
`mutsumi-dev` and points `userData` at a separate directory (`%APPDATA%\mutsumi-dev`
on Windows), so window geometry, shortcuts and a remembered account from a
debugging session never leak into a freshly installed build.

## Packaging

```bash
# unpacked build for quick verification (no installer)
npm run build:unpack

# per-platform installers
npm run build:win     # NSIS installer, x64
npm run build:mac     # DMG + ZIP
npm run build:linux   # AppImage, snap, deb
```

Packaging is configured in `electron-builder.yml` (`productName: mutsumi`,
`appId: com.mutsumi.app`). These scripts build locally with `--publish never`.
The packaged app contains build output, resources, license and production
dependencies only — not the development SQLite database or workspace files.

`.github/workflows/release.yml` builds the same artifacts on
`windows-latest` (`--win --x64`), `macos-latest` (`--mac --arm64`) and
`ubuntu-latest` (`--linux AppImage deb --x64`) for a `v*` tag, then attaches them
to the GitHub Release together with `SHA256SUMS.txt`. snap is skipped on CI
because it needs snapcraft on the build host.

## Download and install

Grab the installer for your platform from the
[**GitHub Releases**](https://github.com/Jhamtan/Mutsumi/releases) page:

| Platform              | File                                                        | Notes                                                                |
| --------------------- | ----------------------------------------------------------- | -------------------------------------------------------------------- |
| Windows (x64)         | `mutsumi-<version>-setup.exe`                               | NSIS wizard: choose the install directory, desktop shortcut optional |
| macOS (Apple Silicon) | `mutsumi-<version>.dmg`                                     | plus the `arm64-mac.zip` used by the updater                         |
| Linux (x64)           | `mutsumi-<version>.AppImage`, `mutsumi_<version>_amd64.deb` | snap is not built by CI, use `npm run build:linux`                   |

Intel Macs are not covered by the published builds; run `npm run build:mac` on
an Intel machine if you need an x64 bundle.

Each release also ships `SHA256SUMS.txt`. Replace `downloaded-installer` below
with the actual filename and compare the printed SHA-256 hash to the entry for
that file in the manifest. You do not need to download installers for other platforms.

```sh
sha256sum "downloaded-installer"      # Linux
shasum -a 256 "downloaded-installer"  # macOS
certutil -hashfile "downloaded-installer" SHA256  # Windows
```

> [!IMPORTANT]
> **The macOS build is unsigned and not notarized.** No Apple Developer ID is
> attached to it, so Gatekeeper will refuse to open it on first launch with a
> message like _"Apple could not verify 'mutsumi' is free of malware"_ (or, on
> older releases, _"mutsumi is damaged"_). This is expected for an unsigned
> build and does not mean the download is broken — but it also means macOS has
> not verified the binary for you.

To open an unsigned build anyway, pick either method:

1. **System Settings** — try to open the app once, then go to
   **System Settings → Privacy & Security**, scroll to the security section and
   click **Open Anyway** for Mutsumi. Confirm with Touch ID / your password and
   open the app again.
2. **Terminal** — clear the quarantine flag, then launch normally:

   ```bash
   xattr -cr /Applications/mutsumi.app
   ```

   Replace the path if you installed the app somewhere else. The same command
   works for a copy run directly from the mounted DMG.

Windows Setup recommends `Program Files\Mutsumi` for an all-users installation,
but you can choose another local folder. For a new installation, selecting a
folder with unrelated files makes Setup use a `Mutsumi` subfolder. If that
subfolder also contains unrelated files, choose a different destination.
In-app updates reuse the verified existing folder and installation scope. To
move an installation, rerun Setup, keep the same scope, and choose a different
folder. Once the new files are installed, Setup removes verified app files
from the previous folder before updating the registration. Modified files,
unrelated files and user data stay in place. Windows may request administrator
approval for an all-users installation or update.

Windows builds are also unsigned, so SmartScreen may show _"Windows protected
your PC"_ on first run. Choose **More info → Run anyway** after checking the
publisher and, if you want, comparing the file hash against `SHA256SUMS.txt`.

> [!NOTE]
> Because the macOS build is unsigned, **in-app updates cannot be installed on
> macOS** — Squirrel.Mac refuses to apply an update to an app without a valid
> signature. Mutsumi can still report that a new version exists; download the
> next DMG from Releases and replace the app manually. Windows builds update in
> place.

Linux builds are AppImage and deb artifacts produced by the same workflow. They
are not signed by a distribution repository, so you may need to mark the
AppImage as executable (`chmod +x mutsumi-<version>.AppImage`) and install the
deb with `sudo apt install ./mutsumi_<version>_amd64.deb`.

## Data, storage and limits

- **Location** — installed builds default to `app.getPath('userData')`
  (`%APPDATA%\mutsumi` on Windows). The profile is per OS user and independent
  of the installation directory.
- **Music files** — imported tracks and temporary previews default to
  `userData/music` and can be moved or copied to another local drive without
  moving the database. They are not encrypted by the notebook password or
  included in diary backups.
- **Database** — a local SQLite file at `userData/mutsumi.db` (the project
  directory during development). The schema is created with `sync()`; Mutsumi
  never runs `alter` or `force` migrations on it. Missing nullable music
  metadata columns are added with additive `ALTER TABLE ... ADD COLUMN`
  statements. Online lyrics are cached in the `music_lyrics` table; no lyric
  files are written into the music directory.
- **Preferences** — `electron-store` JSON files (`window-state.json`,
  `close-behavior.json`, `update-settings.json`).
- **Remembered account** — `userData/remembered-account.v1.json`, encrypted with
  the OS `safeStorage`.
- **Diary limits** — 2 MiB of Markdown, up to 40 images, 10 MiB per image,
  100 MiB total per diary.
- **Backup limits** — up to 2 000 entries, 64 MiB per entry, 1 GiB uncompressed
  total, with a 200x compression-ratio guard and path-traversal checks.
- **Photo wall limits** — 200 photos, 5 MiB per photo (configurable 1–10 MiB),
  20 MiB per character cutout, 25 MiB per upload batch, 64 MiB total capacity
  (configurable 64–512 MiB); previews are paged at 10 per page.

Backups and exports are written where you choose them; nothing is uploaded.
On Windows, run the uninstaller generated by version 1.0.5 or later from the
folder of the copy you want to remove. It removes only verified application
files and shortcuts that point to that copy, without removing another copy's
registration or shortcuts. Your profile stays intact unless you explicitly opt
in to deletion while interactively uninstalling the registered per-user copy.
Silent, all-users and unregistered-copy uninstalls always keep profile data.

## Wallpaper Engine export

In the photo wall choose **Export wallpaper**, extract the archive, then in the
Wallpaper Engine editor click **Create Wallpaper** and drop the extracted
`index.html` into it. A combo property `Scroll speed` (`key: speed`) can be added
in **Change Project settings**.

## Project layout

```
src/
  main/            Electron main process
    ipc/           validated IPC bridge (security, validator, schemas, handlers)
    database/      Sequelize models, repositories, transactions
    services/      diary, notebook, itinerary, photo wall, backup logic
    music/         local library, playback, Bilibili audio, online lyrics and storage migration
    crypto/        notebook AES-256-GCM cryptography
    window/        navigation policy, tray and close behaviour
  preload/         fixed context-bridge API (window.api / window.electron)
  renderer/src/    Vue renderer
    views/         auth, home, notebook, diary, trip, photowall, settings
    components/    shared UI (EmailInput, MarkdownEditor, CloseDialog)
    store/         Pinia stores (user, notebook, theme, navigation)
    i18n/          locale store and Chinese/English messages grouped by feature
    composables/   useEmailSuggest, useSessionOperation
    utils/         markdown, drafts, dates, photo wall helpers
  common/          DTOs, limits and validation constants shared by all processes
tests/
  unit/            Vitest unit and security suites
  *.test.cjs       CommonJS regression tests
.github/workflows/ release pipeline (tag → build → GitHub Release)
```

## Versioning and changelog

Mutsumi follows [Semantic Versioning](https://semver.org/spec/v2.0.0.html) and
keeps a human-readable log in [CHANGELOG.md](./CHANGELOG.md) using the
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) format.

The release workflow resolves the exact tag once and uses that commit for all
builds and for the changelog section copied into the GitHub Release body
(`scripts/extract-changelog.mjs`). Releases without a matching `## [x.y.z]`
section are rejected.

Set `VERSION` to the version being released and move its notes from `Unreleased`
into a dated changelog section. The tag must match `package.json`:

```bash
VERSION=1.2.3  # example
npm version "$VERSION" --no-git-tag-version
git add package.json package-lock.json CHANGELOG.md
git commit -m "chore(release): prepare version $VERSION"
git tag -a "v$VERSION" -m "Mutsumi v$VERSION"
git push origin main && git push origin "refs/tags/v$VERSION"
```

Pushing the version tag triggers the build, tests and GitHub Release.

Commits follow [Conventional Commits 1.0.0](https://www.conventionalcommits.org/en/v1.0.0/)
in English: `feat`, `fix`, `chore`, `build`, `docs`, `test`, with `!` or
`BREAKING CHANGE:` reserved for breaking changes.

## License

Mutsumi is released under the [GNU General Public License v3.0](./LICENSE).
