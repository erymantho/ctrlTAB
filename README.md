# ⌨️ ctrlTAB

**Your links. Your rules. Self-hosted.**

A lightweight, self-hosted bookmark and link manager to organize your links into collections and sections. Built for nerds who want full control over their bookmarks without relying on browser extensions or third-party services.

![Version](https://img.shields.io/badge/version-1.1.1-brightgreen)
![Docker](https://img.shields.io/badge/Docker-ready-blue?logo=docker)
![Node.js](https://img.shields.io/badge/Node.js-20-green?logo=node.js)
![SQLite](https://img.shields.io/badge/SQLite-database-003B57?logo=sqlite)
![License](https://img.shields.io/badge/License-MIT-yellow)

---

## Features

- 📁 **Collections** — Group your links by project, client, or topic
- 📑 **Sections** — Organize links within collections under named headings
- 🔗 **Links** — Store URLs with auto-fetched favicons (including local/private network apps)
- 🖼️ **Custom Icons** — Upload your own PNG, SVG, or ICO as a link icon
- 🎨 **Themes** — Light, Dark, OLED, Cyberpunk, and Batman
- 🎨 **Accent Color** — Per-user accent color with preset palette and custom color picker
- 🖼️ **Custom Background** — Upload a personal background image (JPG/PNG/GIF) or set a YouTube video as background, works across all themes
- 🔍 **Search** — Global search across all links and collections; type anywhere to instantly focus the search bar
- ⬜ **Two-column layout** — Optional two-column section layout per user preference
- ↕️ **Drag & Drop** — Reorder links and sections by dragging; reset to A-Z with one click
- 👤 **User Accounts** — Multi-user with admin panel and JWT authentication
- 🐳 **Docker-ready** — Runs as a two-container stack (API + Nginx)
- 🪶 **Lightweight** — SQLite database, no external dependencies
- 🔒 **Self-hosted** — Your data stays on your server
- 📱 **PWA** — Installable as an app, works offline for static assets

---

## Quick Start

### Prerequisites

- Docker & Docker Compose
- Git

### Deploy

**1. Clone the repository**

```bash
git clone https://github.com/erymantho/ctrlTAB.git
cd ctrlTAB
```

**2. Create a `.env` file with an initial admin password**

```bash
umask 077
[ -e .env ] || printf 'ADMIN_USERNAME=admin\nADMIN_INITIAL_PASSWORD=%s\n' "$(openssl rand -base64 18 | tr '+/' '-_')" > .env
grep '^ADMIN_INITIAL_PASSWORD=' .env
```

The last line shows the password. It is only used for the very first sign-in.

You can also skip this step. ctrlTAB then creates the admin with a random one-time password and prints it once in its log: `docker compose logs api | grep ONE-TIME`.

**3. Start the stack**

```bash
docker compose up -d
```

**4. Sign in**

Open `http://localhost:8090` and sign in as `admin` with the initial password. ctrlTAB asks you to choose your own password straight away. After that the initial password does nothing, and you can remove it from `.env`.

There is no JWT secret to set: ctrlTAB generates one at the first start and keeps it in the data volume.

> **Note:** The default port is `8090`. You can change it in `docker-compose.yml` under the `web` service.

### Forgot your password?

```bash
docker compose exec api node cli.js reset-password admin
```

This prints a one-time password and signs that user out on every device. At the next sign-in ctrlTAB asks for a new password. Other commands: `list-users` and `promote <user>` (gives a user admin rights). When the stack is down, use `docker compose run --rm api node cli.js ...`.

### Upgrading

```bash
git pull
docker compose up -d --build
```

`--build` matters: the API and the nginx config are built into the images, so without it only the frontend changes.

Notes for upgrading from 1.1.0 or older:

- The admin password is no longer reset from the environment at every start. `ADMIN_PASSWORD` now only sets the initial password of a new installation.
- An admin account that still uses the password from `ADMIN_PASSWORD` must choose a new password at the next sign-in.
- An admin account that still uses a published default password such as `admin123` gets a new one-time password at the first start, because anyone could otherwise sign in with the old one first. Find it with `docker compose logs api | grep ONE-TIME`, or create a new one with `docker compose exec api node cli.js reset-password admin`.
- A `JWT_SECRET` of 32 characters or more keeps working and is copied into the data volume, so you can remove it afterwards. A public default value (such as `please-change-this-secret`) or a shorter value is ignored and replaced by a generated secret. Everyone then signs in once more.
- Put your settings in `.env` instead of `export`ing them, so a new shell cannot silently drop them.

---

## Configuration

| Variable | Default | Description |
|----------|---------|-------------|
| `ADMIN_USERNAME` | `admin` | Username of the first admin. Only used at the very first start, when there are no users yet |
| `ADMIN_INITIAL_PASSWORD` | random, printed once in the log | Password for the first sign-in. Only used at the very first start; the admin must change it when signing in |
| `ADMIN_PASSWORD` | | Older name for `ADMIN_INITIAL_PASSWORD`, read the same way |
| `JWT_SECRET` | generated and kept in the data volume | Optional. Must be at least 32 characters; public default values are ignored |
| `DB_PATH` | `/app/data/ctrltab.db` | Path to SQLite database file |

`JWT_SECRET` and `ADMIN_INITIAL_PASSWORD` can also be read from a file (Docker secrets) with `JWT_SECRET_FILE` and `ADMIN_INITIAL_PASSWORD_FILE`.

---

## Tech Stack

- **Frontend:** Vanilla HTML, CSS, JavaScript (no frameworks, no build step)
- **Backend:** Node.js, Express, better-sqlite3
- **Database:** SQLite with WAL mode
- **Auth:** JWT tokens, bcrypt password hashing
- **Proxy:** Nginx (Alpine)
- **Containers:** Docker & Docker Compose

---

## Roadmap

- [x] Full CRUD for collections, sections, and links
- [x] Auto-fetched favicons (including local/private network apps)
- [x] Custom icon upload (PNG, SVG, ICO)
- [x] Theme switcher (Light / Dark / Cyberpunk / Batman)
- [x] Per-user accent color with preset palette and custom picker
- [x] PWA with offline support
- [x] User accounts and authentication
- [x] Drag & drop reordering of links and sections
- [x] Drag links across sections and collections
- [x] Custom background image per user (JPG/PNG/GIF)
- [x] YouTube video as background
- [x] Show/hide URL in link cards (user preference)
- [x] Two-column section layout (user preference)
- [x] Global search across all links and collections
- [x] Dutch language support (EN/NL, browser-language detection, user override in Settings)
- [x] Spanish (Latin American) language support (EN/NL/ES)
- [x] JSON export (full backup of your collections, sections and links)
- [x] Import from Linkwarden (JSON export)
- [x] Import ctrlTAB backup (JSON restore)
- [x] Import browser bookmarks (Netscape HTML format — Chrome, Firefox, etc.)
- [x] Copy link URL to clipboard (button on each link card)
- [ ] Descriptions for collections, sections, and links
- [ ] Import from other services (Raindrop, Pocket)
- [ ] Tags and filtering
- [ ] Browser extension for quick saving
- [x] Focus-on-type search (type anywhere to instantly focus the search bar)
- [x] Random initial admin password, forced password change at first sign-in, recovery CLI
- [ ] More keyboard shortcuts

---

## License

MIT — do whatever you want with it.

---

*Built by Michael Smith, with Claude Code*
