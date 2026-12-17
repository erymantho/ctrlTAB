# Changelog

All notable changes to ctrlTAB are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [1.1.1] - 2026-12-17

Upgrade with `git pull && docker compose up -d --build`. Without `--build` only the
frontend changes and the API keeps the old behaviour.

### Security
- **No more public fallback secret.** When `JWT_SECRET` was unset, the API signed
  tokens with a value that is in the public source code, and `docker-compose.yml`
  passed another public default. Anyone could forge an admin token for such an
  instance. The API now ignores public default values and secrets shorter than 32
  characters, and uses a secret it generates once and keeps in the data volume
  (`/app/data/jwt-secret`, mode 600). A strong `JWT_SECRET` from the environment
  is still used and copied into the volume. Each start logs the secret's source
  and a short fingerprint. Reported by Nuryudi BREAKDOWN (bakayaroww), thank you.
- **No more public default admin password.** `admin123` is gone. The environment
  only sets the *initial* admin password (`ADMIN_INITIAL_PASSWORD`, or the older
  `ADMIN_PASSWORD`), used once on an empty database. Without one, a random one-time
  password is printed to the log. The admin must choose a new password at the first
  sign-in, and so must users whose password was set by an admin.
- At the first start after upgrading, an admin that still uses a published default
  password such as `admin123` gets a new one-time password, printed to the log, and
  every session opened with the old password ends. An admin that still uses the
  environment password is asked for a new password at the next sign-in.
- The API now checks every request against the database: a deleted user is signed
  out immediately, and a demoted admin loses admin access immediately.
- Changing or resetting a password signs that user out on all other devices.
- Tokens must be HS256; unknown usernames take as long to reject as wrong passwords.

### Fixed
- **The admin password no longer resets at every restart.** The old startup code
  wrote the environment password over the admin account each time the API started,
  undoing a password changed in Settings.
- **Fewer surprise logouts.** The app now signs you out only when the server says
  the session is over. A network error, a restart or deploy of the API, or opening
  the app offline shows a "Can't reach ctrlTAB" banner and retries instead.
- A wrong current password in Change Password showed "Password changed
  successfully" and then signed you out, without changing anything. It now shows
  an inline error.
- Dropping a link into a section that was deleted in another tab signed you out;
  it now reloads the dashboard.
- Moving a link to another section no longer replaces its custom icon.
- Malformed requests (for example a number as username, or `section_id: 0`) could
  crash the API. They now get a 400 answer, and any unexpected error becomes a JSON
  500 instead of a crash.
- nginx now looks the API container up again every 10 seconds, so a recreated API
  container no longer causes lasting 502 errors. The nginx config is now a template
  that picks up the container's own DNS server, so this also works on Podman.
- Imports larger than 3 MB were rejected by nginx before reaching the API.

### Added
- First-start flow: random one-time admin password, forced password change.
- Recovery CLI: `docker compose exec api node cli.js reset-password|promote|list-users`.
- Translated error messages for password rules (EN/NL/ES).

### Changed
- New passwords need at least 12 characters (and at most 72 bytes). Existing
  passwords keep working.
- `docker-compose.yml` no longer contains default secrets or passwords, and runs the
  API with `init: true` so `docker stop` is immediate.
- The API answers 401 only for a dead session and uses 400/403/404 with an error
  `code` for everything else.
- Removed the `cors` middleware; the frontend and API share one origin through nginx.
  A client on another origin that called the API directly now needs a proxy.
- The service worker caches only successful same-origin responses (cache `ctrltab-v6`),
  and tags its offline answer for API calls.

## [1.1.0] - 2026-06-29

### Added
- **Export** — download all collections, sections, and links as a JSON backup
  (internal favicon URLs stripped).
- **Import** — a single import modal supporting ctrlTAB backups, Linkwarden
  exports, and Netscape HTML browser bookmarks.
- **Search as you type** — live search in the sidebar with `/` to focus the
  search bar, type-to-search from anywhere, and `Enter` to open the first result.
- **YouTube video backgrounds** — set a video as the page background
  (mutually exclusive with an image background).
- `.gitignore` covering macOS, editor, and Node artifacts.

### Changed
- Redesigned the import flow into one modal with ctrlTAB / Linkwarden / bookmarks
  options and a per-type file picker.
- Redrew the favicon as a self-contained vector mark (no web-font dependency),
  with light/dark variants via `prefers-color-scheme`.
- Denser link grid (smaller card min-width); the two-column section layout no
  longer applies to empty states.
- Bumped the service worker cache (`ctrltab-v4` → `ctrltab-v5`) so clients pick
  up the refreshed assets.

### Fixed
- Export failure on certain datasets.
- Assorted small search and UI bugfixes.

### Internal
- Stopped tracking committed macOS `.DS_Store` files.

## [1.0.0] - 2026-03-10

### Added
- Initial release: self-hosted link manager organizing URLs into
  Collections → Sections → Links.
- JWT authentication with an admin-managed multi-user setup.
- Drag-and-drop ordering of links and sections, including cross-collection moves.
- Per-user preferences: accent color, background image, and dim overlay.
- Themes: light, dark, OLED, cyberpunk, and batman.
- Internationalization (English, Dutch, Spanish).
- Progressive Web App support (installable, offline-capable service worker).

[1.1.0]: https://github.com/erymantho/CtrlTab/releases/tag/v1.1.0
[1.0.0]: https://github.com/erymantho/CtrlTab/releases/tag/v1.0.0
