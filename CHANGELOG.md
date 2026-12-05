# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [1.0.4] - 2026-12-05

This patch fixes Windows installation and updates in custom folders. When
updating from Windows 1.0.3, open **Settings → About & updates** and choose
**Restart and install**: that version does not install on normal quit.

### Changed

- When the selected folder already contains unrelated files, new Windows
  installations use a `Mutsumi` subfolder and show the final destination before
  installing.
- On Windows, choose **Later** or close the downloaded update prompt to queue
  the update for the next normal quit. The same version won't prompt again, and
  the app won't reopen after installation. All-users updates may still prompt
  for administrator approval.

### Fixed

- Choose a custom local folder outside Program Files for an all-users Windows
  installation. Setup and in-app updates reuse the verified existing folder and
  installation scope without moving or deleting user data.

## [1.0.3] - 2026-12-04

This patch makes app updates easier to follow and fixes Windows in-place upgrades.

### Added

- Show update download progress and let it continue in the background when the
  progress dialog is dismissed.

### Changed

- Leave downloaded updates pending until the user explicitly chooses to install
  them. Dismissing the prompt or quitting normally does not launch setup.
- Offer a manual download rather than downloading an unsigned macOS update that
  cannot be installed in the app.

### Fixed

- Reuse the verified Windows installation folder and install scope for an
  in-app upgrade, without asking the user to select an empty folder.
- Keep the downloaded update available for retry if setup cannot start.

## [1.0.2] - 2026-12-04

This patch protects Windows installations from accidental data loss and fixes
regressions in diary editing, navigation, itineraries and window settings.

### Security

- Require an empty local directory for new Windows installations and reject
  paths that overlap user data. Uninstalling removes only verified, unchanged
  application files and keeps profile data by default.

### Fixed

- Upgrade recognized Windows x64 installations of 1.0.0 and 1.0.1 without
  running their old uninstallers. Setup asks only the instance in the matching
  directory to exit and leaves unrecognized files untouched.
- Restore independent scrolling in the diary editor and preview, so long entries
  no longer push save controls off-screen. Open new workspace pages at the top.
- Keep route connectors attached to their stations when an itinerary diagram
  wraps to one station per row.
- Improve primary-button label contrast in both themes, including on hover.
- Wait for window transitions and confirm the default window geometry before
  reporting or saving a successful reset.
- Build and publish the same tagged revision on every platform, even when a
  branch has the tag's name. Run unit and regression tests before packaging.
- Document how to verify a single downloaded installer without downloading
  artifacts for other platforms.

## [1.0.1] - 2026-12-02

Windows packaging follow-up to the first release: correct icons, a real install
wizard, isolated development state and a smaller, more robust installer.

### Added

- The uninstaller asks whether the local user data in `%APPDATA%\mutsumi`
  (diaries, photos and settings) should be removed as well. The box is cleared by
  default, and a silent uninstall never deletes anything.

### Changed

- The Windows installer is a wizard again (`oneClick: false`): the install
  directory is selectable and an additional-tasks page lets the user skip the
  desktop shortcut, while the finish page keeps the "run the app" checkbox.
- Development runs use their own `mutsumi-dev` userData directory, so window
  geometry, the remembered account and renderer `localStorage`/`sessionStorage`
  from a debugging session no longer leak into a freshly installed build.
- The uninstaller reports what it is doing: the progress page starts with the
  details pane expanded and mirrors every removed file into the status line, and
  its window icon is pinned to the same `build/icon.ico` embedded in
  `Uninstall mutsumi.exe`.
- The Windows installer is smaller — 119 MB instead of 138 MB. Only the `zh-CN`
  and `en-US` Chromium locales are shipped, `compression: maximum` is enabled, and
  source maps, docs, type declarations, test fixtures and install-only tooling are
  excluded from the package.

### Fixed

- Windows builds now embed the application icon everywhere it is read from: the
  installer, the installed `mutsumi.exe`, the uninstaller and every shell
  shortcut. `build/icon.ico` is regenerated from `resources/icon.png` as a real
  multi-resolution ICO (16–256 px) by `npm run icons`, and `electron-builder.yml`
  binds `win.icon` plus the NSIS `installerIcon`, `uninstallerIcon` and
  `installerHeaderIcon` to it.
- Reinstalling over an existing copy no longer closes half-way and then wipes the
  installation. The previous version's uninstaller used to force-kill every
  process whose executable path merely _started with_ the install folder, which
  also matched `mutsumi-<version>-setup.exe` saved next to `mutsumi` — the
  installer killed itself, and the uninstaller then removed the folder. The check
  now matches the `mutsumi.exe` image name exactly, and a failing old uninstaller
  reports it in the details pane and continues instead of aborting.
- The installer no longer claims user data lives in `C:\ProgramData\mutsumi` for a
  per-machine installation: `$APPDATA` follows the shell context, so the path is
  now resolved against the current user before it is shown.

## [1.0.0] - 2026-12-01

First public release. Mutsumi is a local-first desktop journal that keeps diaries,
trip itineraries and a photo wall on your own machine.

### Added

- **Accounts** — local registration and sign-in with bcrypt password hashing. The
  signed-in identity is confirmed by the main process session rather than
  `localStorage`.
- **Secure "remember me"** — optionally remembers the account through the OS
  keychain (`safeStorage`). The stored password is never handed back to the
  renderer, and the feature refuses to fall back to plaintext storage when
  encryption is unavailable.
- **Encrypted notebooks** — every notebook wraps its own random 256-bit data key
  with scrypt and AES-256-GCM under the notebook password. Notebooks can be
  renamed, and deleted after re-entering the password, which also purges that
  notebook's local drafts and draft images.
- **Encrypted diaries** — diary Markdown and images are encrypted with per-entry
  authentication binding (AAD). Decrypted keys live only in main-process memory
  while a notebook is unlocked.
- **Markdown editor** — split edit/preview, source mode, inline image insertion,
  a markdownlint-based formatting action, a built-in syntax reference, and
  DOMPurify-sanitized preview HTML.
- **Local drafts** — the editor restores per-account/per-notebook/per-entry
  drafts, autosaves after typing pauses, keeps the selected time and draft image
  references, and flushes pending edits when leaving or reloading. Discarding a
  draft requires confirmation and never deletes a saved entry.
- **Home space** — a greeting with the current user's name and quick entries to
  trips, the photo wall, notebooks and settings.
- **Itineraries (trips)** — dedicated list, diagram and editing pages. The
  diagram shows start/intermediate/end places, transport arrows, arrival and
  departure clocks and stay durations; clicking it opens dialogs for the name,
  places and travel legs. Abandoned trips can be restored or permanently
  deleted, and the sidebar returns to the last valid trip subpage within a
  sign-in session.
- **Photo wall** — upload photos plus an optional foreground character cutout,
  preview a scrolling wall with paged thumbnails, and export a Wallpaper Engine
  web wallpaper archive with a `Scroll speed` combo property.
- **Diary backup** — export a whole notebook, including saved images, into an
  encrypted and versioned `.zip` archive, and import it as a new unlocked
  notebook without overwriting existing data.
- **Appearance settings** — light, dark and system-following modes, persisted
  locally and applied to both the app shell and Element Plus components.
- **Localization** — full Chinese and English UI with a runtime language switch.
- **System tray and close policy** — choose to hide to the tray or quit, and the
  choice is remembered.
- **Session revocation** — signing out when the OS screen locks or the system
  shuts down on Windows and macOS; Linux also revokes on suspend and shutdown
  through `dbus-monitor` and FreeDesktop/GNOME/Cinnamon/MATE/Xfce lock signals.
- **Auto-update** — update checks against GitHub Releases, an About card with a
  manual check, and an optional check on launch. Windows installs updates in
  place; the unsigned macOS build can only report that a newer version exists.
- **Packaging** — electron-builder targets for Windows (NSIS installer), macOS
  (DMG and ZIP) and Linux (AppImage, snap, deb). Tagged releases are built by
  GitHub Actions for Windows x64, macOS arm64 and Linux x64 (AppImage, deb) and
  published with SHA-256 checksums; the app icon set and the GPL-3.0 license ship
  inside the bundle.

### Changed

- Rebuilt the workspace shell, home page and settings page around solid
  green-blue theme surfaces instead of translucent layers.
- Restyled the notebook list, diary pages and photo wall so every page sits on a
  solid themed surface in both light and dark mode.
- Rebuilt the itinerary diagram with responsive wrapping so long itineraries
  keep every stop readable.
- Compacted the settings page into square cards with a thicker bottom border,
  and moved the photo wall options into a dialog.
- Raised the photo wall portrait limit and made the limit configurable.
- Restored the default window size from saved settings on launch.
- Limited the packaged application contents to build output, resources, license
  and metadata, and disabled implicit publishing from local builds.

### Fixed

- Drafts and draft images left behind by a deleted notebook are now purged.
- Notebook renames are guarded against invalid names, and the password length is
  validated with the password reminder shown in place.
- Session revocation and update-triggered restarts no longer leave a stale
  renderer session behind.
- Development styles are prebundled so lazily loaded routes no longer flash
  unstyled content.
- Windows Vitest launcher paths are normalized, and stale Electron mocks and
  settings API stubs in the test suite were refreshed.

### Security

- All renderer-to-main IPC traffic is schema-validated before it reaches a
  handler.
- Markdown preview is sanitized with DOMPurify before rendering.
- Backup archives are validated against path traversal, zip bombs and unknown
  format versions before import.
- Diary keys are dropped from memory on lock, sign-out and navigation, and the
  renderer flushes pending edits before the session is cleared.

[Unreleased]: https://github.com/Jhamtan/Mutsumi/compare/v1.0.4...HEAD
[1.0.4]: https://github.com/Jhamtan/Mutsumi/compare/v1.0.3...v1.0.4
[1.0.3]: https://github.com/Jhamtan/Mutsumi/compare/v1.0.2...v1.0.3
[1.0.2]: https://github.com/Jhamtan/Mutsumi/compare/v1.0.1...v1.0.2
[1.0.1]: https://github.com/Jhamtan/Mutsumi/compare/v1.0.0...v1.0.1
[1.0.0]: https://github.com/Jhamtan/Mutsumi/releases/tag/v1.0.0
