# ctrlTAB — Technical Reference for Claude Code

Self-hosted link manager. Users organize URLs into **Collections → Sections → Links**.

---

## Stack & Structure

```
CtrlTab/
├── api/              Node.js + Express + better-sqlite3 (internal port 3000)
│   ├── server.js     All routes, auth middleware, secret loading, first-start bootstrap
│   ├── db.js         Opens SQLite, creates tables, runs column migrations (shared with cli.js)
│   ├── passwords.js  Password policy, bcrypt cost, one-time password generator (shared with cli.js)
│   ├── cli.js        Recovery CLI: list-users, reset-password, promote
│   └── Dockerfile
├── web/
│   ├── html/         Vanilla JS frontend (no framework, no build step)
│   │   ├── app.js         All frontend logic (~2400 lines)
│   │   ├── i18n.js        Translations (EN/NL/ES) + t() helper
│   │   ├── style.css      Main stylesheet + light/dark theme variables
│   │   ├── index.html     App shell + inline flash-prevention script
│   │   ├── login.html     Login page
│   │   ├── manifest.json  PWA manifest
│   │   ├── service-worker.js
│   │   └── themes/
│   │       ├── cyberpunk/cyberpunk.css
│   │       ├── batman/batman.css
│   │       └── oled/oled.css
│   └── Dockerfile    Nginx Alpine
└── docker-compose.yml
```

**Docker Compose:** two containers — `ctrltab-api` (Node, `init: true`) and `ctrltab-web` (Nginx reverse proxy). Frontend exposed on port 8090. Volume `ctrltab-data` for SQLite, uploads and the generated JWT secret (`jwt-secret`).

---

## Database (SQLite, WAL mode)

File: `/app/data/ctrltab.db`
Uploads dir: `/app/data/uploads/`

```sql
users        (id, username, password_hash, is_admin, preferences JSON, must_change_password, token_version, created_at)
collections  (id, name, icon, sort_order, user_id → users, created_at)
sections     (id, collection_id → collections, name, sort_order, created_at)
links        (id, section_id → sections, title, url, favicon, sort_order, created_at)
```

**`users.preferences`** is a JSON column:
```json
{ "accentColor": "#ff6b00", "backgroundImage": "/api/uploads/uuid.jpg", "backgroundDim": true, "backgroundVideo": "dQw4w9WgXcQ" }
```

Cascading deletes: deleting a collection removes its sections and links.

- `must_change_password` (0/1): the user must choose a new password before any other API call works. Set for the first admin, for users created by an admin, after an admin sets a password, after `cli.js reset-password`, and at boot for admins still on the env password or `admin123`.
- `token_version`: raised on every password change or reset. Tokens carry it as `tv`; a token with an older value gets 401 `token_revoked`.
- Columns are added in `db.js` `migrate()` with `PRAGMA table_info` checks.
- `PRAGMA user_version` 1 = the one-time v1.1.1 upgrade check has run (`secureLegacyAdminPasswords()` in `server.js`: admins on a published default password get a random one-time password; admins on the env password get `must_change_password`). Future schema migrations continue from 1.

---

## API Endpoints (`api/server.js`)

All routes except `/api/auth/login` and `/api/health` require a JWT Bearer token. `authenticateToken` verifies the token (HS256 only), then loads the user from the database on every request: `is_admin` and existence come from the database, not the token.

**Error contract** (the frontend depends on it): every error is `{ error, code }`.
- `401` only for a dead session: `auth_required`, `token_invalid`, `token_expired`, `token_revoked`, `user_not_found`. The frontend signs out only on these.
- `403` for signed in but not allowed: `admin_required`, `password_change_required` (only `/api/auth/verify` and `/api/auth/change-password` are allowed while `must_change_password` is set).
- `400` for bad input (e.g. `current_password_incorrect`, `password_too_short`, `password_too_long`, `password_same_as_username`, `password_too_common`, `password_reused`, `invalid_section_id`, `invalid_input`, `invalid_json`), `404` for missing things (`section_not_found`, `user_not_found`, `not_found`), `409` for `username_taken` / `last_admin`, `500` `internal_error`.
- Async routes are wrapped in `ah()` so a rejected promise reaches the JSON error middleware instead of crashing Node.

### Auth
| Method | Route | Description |
|--------|-------|-------------|
| POST | `/api/auth/login` | Login → `{ token, user }` (`user.must_change_password`) |
| GET | `/api/auth/verify` | Validate token → `{ user }` from the database |
| POST | `/api/auth/change-password` | `{ currentPassword, newPassword }` → `{ success, token, user }`; signs out other devices, clears `must_change_password` |
| GET | `/api/auth/preferences` | Get user preferences |
| PUT | `/api/auth/preferences` | `{ accentColor, backgroundImage, backgroundDim, backgroundVideo }` |

### Admin (requires `is_admin`)
| Method | Route | Description |
|--------|-------|-------------|
| GET | `/api/admin/users` | List all users |
| POST | `/api/admin/users` | Create user |
| PUT | `/api/admin/users/:id` | Update user |
| DELETE | `/api/admin/users/:id` | Delete user |

### Collections
| Method | Route | Description |
|--------|-------|-------------|
| GET | `/api/collections` | All collections for the logged-in user |
| POST | `/api/collections` | Create collection `{ name, icon? }` |
| PUT | `/api/collections/:id` | Update collection |
| DELETE | `/api/collections/:id` | Delete collection |

### Sections
| Method | Route | Description |
|--------|-------|-------------|
| GET | `/api/collections/:collectionId/sections` | Sections in a collection |
| POST | `/api/collections/:collectionId/sections` | Create section `{ name }` |
| PUT | `/api/sections/:id` | Update section |
| DELETE | `/api/sections/:id` | Delete section |
| PUT | `/api/collections/:collectionId/sections/reorder` | `{ order: [id, ...] }` |

### Links
| Method | Route | Description |
|--------|-------|-------------|
| GET | `/api/sections/:sectionId/links` | Links in a section |
| POST | `/api/sections/:sectionId/links` | Create link `{ title, url, favicon? }` |
| PUT | `/api/links/:id` | Update link — also accepts `{ section_id }` to move it |
| DELETE | `/api/links/:id` | Delete link |
| PUT | `/api/sections/:sectionId/links/reorder` | `{ order: [id, ...] }` |

### Other
| Method | Route | Description |
|--------|-------|-------------|
| GET | `/api/dashboard/:collectionId` | All-in-one: collection + sections + links |
| GET | `/api/search?q=...` | Search links by title/URL across all user's collections (min 2 chars, max 200 results) |
| GET | `/api/export` | Export all user's collections/sections/links as JSON backup (internal favicon URLs stripped) |
| POST | `/api/import/ctrltab` | Restore from ctrlTAB JSON backup (`multipart/form-data`, field `file`, max 10 MB) |
| POST | `/api/import/linkwarden` | Import Linkwarden JSON export (`multipart/form-data`, field `file`, max 10 MB) |
| POST | `/api/import/bookmarks` | Import Netscape HTML bookmarks (`multipart/form-data`, field `file`, max 10 MB) |
| POST | `/api/upload/icon` | Custom link icon (PNG/SVG/ICO, max 2 MB) |
| POST | `/api/upload/background` | Background image (JPG/PNG/GIF, max 5 MB) |
| GET | `/api/uploads/:filename` | Serve uploaded files |
| GET | `/api/health` | Health check |

---

## Frontend (`web/html/app.js`)

### Global state variables
```js
let currentCollectionId = null;    // active collection
let currentView = 'dashboard';     // 'dashboard' | 'settings' | 'search'
let _accentColor = null;           // user accent color
let _backgroundImage = null;       // user background URL
let _backgroundVideo = null;       // YouTube video ID for background
let _backgroundDim = true;         // dim overlay toggle
let _showLinkUrls = false;         // show URL under link title
let _twoColLayout = false;         // two-column section layout
let _searchQuery = '';             // current search query
let _searchDebounceTimer = null;   // debounce timer for search input
let _lang = 'en';                  // active language (set by i18n.js detectLang())

// Drag & Drop state
let _dragLinkId, _dragLinkCard, _dragSrcSectionId;
let _dragCardHeight, _placeholder;
let _dragSection, _dragCtrl;
let _colHoverTimer, _colHoverCtrl;
```

### Key functions
| Function | Description |
|----------|-------------|
| `loadDashboard(collectionId)` | Fetches dashboard from API, renders sections + links |
| `renderLinks(links, grid)` | Renders link cards with favicon fallback chain |
| `initDragAndDrop()` | Re-registers all DnD event listeners (AbortController pattern) |
| `showSettings()` | Renders settings view in the main content area |
| `applyTheme(theme)` | Sets `data-theme` attribute on `<html>` |
| `setTheme(theme)` | Saves to localStorage + triggers boot animations |
| `applyAccentColor(color)` | Sets `--color-accent` CSS variable on `:root` |
| `applyBackgroundImage(url)` | Sets `--user-bg` + class `has-user-bg` on `<html>` |
| `applyBackgroundVideo(videoId)` | Sets YouTube iframe `src`, toggles class `has-yt-bg` on `<html>` |
| `parseYouTubeId(input)` | Extracts 11-char video ID from URL or plain ID |
| `handleYouTubeUrlSet()` | Parses input, clears image bg (mutual exclusion), saves to prefs |
| `removeYouTubeBg()` | Clears video background and saves to prefs |
| `applyShowLinkUrls(show)` | Toggles class `show-link-urls` on `<html>` |
| `toggleShowLinkUrls(checked)` | Saves preference to localStorage + calls `applyShowLinkUrls` |
| `applyTwoColLayout(enabled)` | Toggles class `two-col-layout` on `<html>` |
| `toggleTwoColLayout(checked)` | Saves preference to localStorage + calls `applyTwoColLayout` |
| `loadUserPreferences()` | Fetches prefs from API, caches in localStorage |
| `apiFetch(path, options)` | Fetch wrapper: Authorization header, JSON Content-Type for string bodies (not FormData), timeout (`options.timeout`, default 15 s). Signs out only on a dead-session 401; shows the forced password modal on 403 `password_change_required` (both return a never-settling promise); throws `ApiError {status, code}` otherwise |
| `apiRequest(path, options)` | `apiFetch` + JSON parsing; throws if a 200 is not JSON |
| `apiErrorMessage(err, fallbackKey)` | Translated `error.<code>` text if it exists, else the server message |
| `checkAuth()` | Verifies the session at page load; on network errors/5xx keeps the token, shows `#connectionBanner` and retries (1/2/5/15/30 s, `online`, `visibilitychange`) |
| `showForcedPasswordChange()` | Locked modal (`_modalLocked`) that only a password change or Logout can leave |
| `handleSearchInput(value)` | Debounced input handler — shows/hides clear button, calls `performSearch` |
| `performSearch(q)` | Calls `GET /api/search?q=...` with stale-request guard |
| `renderSearchResults(q, results)` | Sets `currentView='search'`, renders link cards with breadcrumbs |
| `clearSearch()` | Resets search state, navigates back to last collection |
| `openFirstSearchResult()` | Clicks the first `.search-result-card` in the results |
| `applyTranslations()` | Walks DOM applying `data-i18n` / `data-i18n-placeholder` / `data-i18n-title` attributes |
| `setLanguage(lang)` | Saves lang to localStorage, updates `_lang`, calls `applyTranslations()`, re-renders settings |
| `handleExport(btn)` | Fetches `GET /api/export`, triggers JSON file download |
| `showImportModal()` | Opens modal with 3 radio options (ctrlTAB / Linkwarden / Bookmarks), file chooser, status |
| `updateImportModalType()` | Switches `accept` attribute on file input when radio changes |
| `handleImportSubmit()` | Reads selected radio, POSTs file to correct endpoint, shows status, auto-closes on success |

### Favicon fallback chain
When loading a link favicon, multiple sources are tried in order:
1. Stored favicon URL (may be `/api/uploads/` for custom icons)
2. Google Favicon API
3. DuckDuckGo Favicon API
4. Initial-letter fallback (rendered as text)

Custom icons from `/api/uploads/` are not cached as aggressively as external CDN favicons. This is why drag & drop uses a **placeholder approach** (see below).

---

## Drag & Drop

**Approach: placeholder** — the card never moves during drag; only a lightweight placeholder div does.

**Why:** when a custom icon `<img>` is moved in the DOM via `insertBefore` (called dozens of times/sec on `dragover`), the browser re-requests the `/api/uploads/` URL → `onerror` fires → fallback chain runs → icon replaced with initial letter.

**How it works:**
- `dragstart`: create `<div class="drag-placeholder">` at card height, card stays in place with `.dragging` class (35% opacity)
- `dragover`: move only the placeholder (card never moves)
- `dragend`: insert card at placeholder position, remove placeholder, save order via API

**Cross-collection drag:** hover a sidebar collection button for 800ms → card is parked on `document.body` (`display:none`), placeholder discarded, `selectCollection()` called → new collection renders → `initDragAndDrop()` re-attaches listeners with `_dragLinkId` still set → user drags over new grid → placeholder recreated on first `dragover` → `dragend` inserts card.

**AbortController pattern:** `_dragCtrl` is an AbortController. `initDragAndDrop()` always starts with `_dragCtrl.abort()` to remove old listeners, then creates a fresh `_dragCtrl = new AbortController()`.

---

## Theme System

Themes are applied via the `data-theme` attribute on `<html>`. Light theme = no attribute.

| Theme | File | Accent locked? | Boot animation |
|-------|------|---------------|----------------|
| light | `style.css` `:root` | No | None |
| dark | `style.css` `[data-theme="dark"]` | No | None |
| oled | `themes/oled/oled.css` | No | None |
| cyberpunk | `themes/cyberpunk/cyberpunk.css` | **Yes** | Glitch overlay (1.5s) |
| batman | `themes/batman/batman.css` | **Yes** | Cinematic intro (9.3s) |

**Flash prevention:** inline `<script>` in `index.html` reads `localStorage` before first render and immediately sets `data-theme`, `--user-bg`, and `has-user-bg` on `<html>`.

**CSS variables (light theme defaults):**
```css
--color-accent:         #e2003d
--color-bg-primary:     #ffffff
--color-bg-secondary:   #f8f9fa
--color-bg-tertiary:    #e9ecef
--color-text-primary:   #212529
--color-text-secondary: #495057
--color-text-muted:     #868e96
```

---

## Auth Flow

1. Login via `POST /api/auth/login` → JWT token (valid 7 days, payload `{ id, username, is_admin, tv }`)
2. Token stored in `localStorage` as `ctrltab-token`
3. All API calls go through `apiFetch` and send `Authorization: Bearer <token>`
4. Only a 401 with a dead-session code (see the error contract) → clear token, redirect to `/login.html`. Network errors, 5xx and the service worker's offline answer never sign out.
5. If `user.must_change_password` (from verify) or a 403 `password_change_required` → locked "Choose a new password" modal; after the change the new token from the response replaces the old one and the page reloads.

**First start:** `bootstrap()` in `server.js` runs synchronously before `listen`. Only when the users table is empty does it create the admin (`ADMIN_USERNAME`, password from `ADMIN_INITIAL_PASSWORD` / `ADMIN_PASSWORD`, or a random one-time password printed once to the log), always with `must_change_password = 1`. It never changes an existing account.

**JWT secret:** `loadJwtSecret()` uses `JWT_SECRET_FILE`/`JWT_SECRET` if it is not a public default and at least 32 characters (and copies it to `/app/data/jwt-secret`), else that file, else generates one. Logs `[auth] JWT secret source=env|file|generated fingerprint=<8 hex>`. There is no hard-coded fallback.

**Recovery CLI:** `docker compose exec api node cli.js list-users | reset-password <user> | promote <user>`. `reset-password` prints a one-time password to stdout only, sets `must_change_password` and raises `token_version`.

---

## Environment Variables

| Variable | Default | Description |
|----------|---------|-------------|
| `JWT_SECRET` (`_FILE`) | generated, kept in `/app/data/jwt-secret` | Optional; ignored if a public default or < 32 chars |
| `ADMIN_USERNAME` | `admin` | First admin's username, used only on an empty database |
| `ADMIN_INITIAL_PASSWORD` (`_FILE`) | random, printed once to the log | First admin's password, used only on an empty database; must be changed at first sign-in |
| `ADMIN_PASSWORD` | | Older name for `ADMIN_INITIAL_PASSWORD` |
| `DB_PATH` | `/app/data/ctrltab.db` | SQLite database path |

The env never changes an existing account. At later starts a set initial password is logged as ignored.

---

## Development Notes

- **No build step** — changes to `/web/html/` are immediately visible via the `volumes` mount in docker-compose
- **API changes** require a container restart (`docker compose restart api`)
- **Service worker** (`ctrltab-v6`) handles same-origin requests only: network-first for static assets (caches only `ok` + `basic` responses), network-only for `/api/` with a 503 `X-Ctrltab-Offline: 1` answer when offline. Bump `CACHE_VERSION` when the precache list changes.
- **nginx** config (`web/nginx.conf`) is copied as a template to `/etc/nginx/templates/`; with `NGINX_ENTRYPOINT_LOCAL_RESOLVERS=1` the entrypoint fills in `${NGINX_LOCAL_RESOLVERS}`. It re-resolves the `api` container every 10 s (variable `proxy_pass`). `client_max_body_size 11m`; the API enforces per-route limits. nginx config changes need `docker compose up -d --build`.
- **Ownership checks** in the API: every route verifies the logged-in user owns the collection/section/link via helper functions `ownsCollection`, `ownsSection`, `ownsLink`
- **`sort_order`** is used for ordering; reorder endpoints save the new order as integer indices
- **Keyboard shortcuts:** `/` focuses the search input (when no input/modal is active), `Escape` clears search when `currentView === 'search'`
- **Focus-on-type:** any printable character typed outside an input/modal automatically focuses the search bar and passes the keystroke through; modifier combos (`Ctrl`, `Cmd`, `Alt`) are ignored
- **Search:** sidebar search bar above the collections header; `Enter` in the search input opens the first result; clicking a collection always clears the search state; search results are always rendered in a single column regardless of the two-column layout setting
- **Empty state flash fix:** `index.html` starts with an empty `sectionsContainer`; the "Create your first collection" empty state is only injected by JS after `loadCollections()` returns with 0 results — preventing the false flash on every page load
- **YouTube video background:** stored as `backgroundVideo` (11-char video ID) in `users.preferences`. The `#yt-bg-container` div (fixed, `z-index:0`) holds an iframe sized via `max(100vw, 177.78vh)` to cover the viewport. Class `has-yt-bg` on `<html>` shows the container and sets `body { background-color: #000 }`. Dim overlay uses `.yt-bg-dim` inside the container (opacity controlled by `has-user-bg-dim`). Image background and YouTube video are mutually exclusive — setting one clears the other. Flash prevention: inline script in `index.html` restores `has-yt-bg` from `ctrltab-yt-bg` localStorage key before first render.
- **i18n:** `i18n.js` defines `TRANSLATIONS` (EN/NL/ES), `t(key, vars)` with `{var}` interpolation, `detectLang()` (localStorage → `navigator.language` → fallback `en`). `applyTranslations()` walks `data-i18n*` attributes. Language persisted as `ctrltab-lang` in localStorage.
- **Flash prevention conflict:** inline `<script>` in `index.html`/`login.html` uses `var th` (not `var t`) to avoid shadowing the global `t()` translation function.
- **Linkwarden import:** mapping is Linkwarden collection → ctrlTAB collection + one section named "Links"; sub-collections (parentID != null) are treated as top-level collections; tags are ignored; entire import runs in a single SQLite transaction
- **ctrlTAB backup import:** validates `{ version: '1.0', collections: [...] }` structure; runs in a single SQLite transaction; internal `/api/uploads/` favicon URLs are stripped on both export and import
- **Browser bookmarks import:** `parseNetscapeBookmarks()` is a line-by-line regex parser with `<DL>` depth counter; depth-1 H3 → collection, depth-2 H3 → section, `<A>` → link; non-http(s) URLs skipped; runs in a single SQLite transaction
- **Import modal:** single "Import data…" button opens a modal with radio cards (ctrlTAB / Linkwarden / Bookmarks); `accept` attribute on the file input switches per radio selection; submit disabled until file selected; auto-closes 2s after success
