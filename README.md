# Lumina

**A streaming garden for film and television.** Lumina is a premium streaming platform with a Japanese temple-garden identity: a black and velvet-red interface, animated cherry-blossom environments, a cinematic opening, and **Velvia Suggestions**, a movie concierge grounded in the catalog.

- **Runs two ways**
  - **With the Lumina server:** full platform — accounts, five profiles per account, reviews, creator uploads, administration, notifications and watch parties.
  - **On static hosting (GitHub Pages), called *Preview mode* in the code:** the front page, browse, search, detail pages and playback, with My List, progress and appearance kept on the device. Account features say they are coming soon.
- **One file for the front page:** titles, posters, rows and video sources live in `data/library.json`. See **`docs/CATALOG.md`** to edit an entry or connect your own video.
- **A full catalog behind it:** with a TMDB credential, Movies, TV Shows and Search page through TMDB's whole catalogue. On GitHub Pages this needs a small free service: **`docs/CATALOG_SERVICE.md`**.
- **Build-free:** vanilla ES modules and CSS custom properties.
- **Zero runtime npm dependencies on the server:** Node's built-in `node:http` and `node:sqlite`. `@anthropic-ai/sdk` is optional and loaded only when Velvia is configured to use Claude.

## Quick start

```bash
# Node 22.13+ (node:sqlite)
npm install                 # dev tools (Playwright for e2e, hls.js for vendoring) + optional Anthropic SDK
npm start                   # http://localhost:8080  (creates var/lumina.db and seeds the catalog)
npm run admin:create -- you@example.com   # prompts for a password; creates an administrator
```

Open http://localhost:8080. The intro plays on the first visit only (Settings → About can replay it); then Lumina asks **“Who’s watching?”**. Use an empty slot to create an identity (or sign in to an existing account). The admin dashboard is at `/admin.html`: sign in as an admin, then confirm your password.

## Accounts and “Who’s watching?”

- Each of the five slots on the opening screen is a **separate account**: its own unique username, password (scrypt-hashed), sessions, watchlist, history, reviews and ratings, language, theme and Velvia preferences. This is different from *profiles*, which still exist **inside** an account (for example a kids profile a parent manages) and share that account’s sign-in.
- A browser lists at most **five identities**. The database enforces it, and so does the API, which returns `409 IDENTITY_LIMIT` for a sixth. Remove one under “Manage identities” (the account and its data are kept) to add another.
- **Switching** (opening screen, the avatar menu → *Switch account*, or *Settings → Account & profiles*) asks for that account’s password, unless “Keep me signed in on this device” was chosen there (30 days, cleared on sign-out). Every switch ends the current session and creates a new one on the server; nothing is just relabelled in the browser.
- Usernames are unique regardless of case (a unique database index). Accounts created before usernames existed get one automatically on first start (e.g. `hana.sato`); it can be changed under Settings → Account & profiles → Edit profile.
- Separate accounts need the Lumina server. On static hosting (e.g. GitHub Pages) this screen is skipped and visitors land on the front page.

## Explore: the live TMDB catalogue

**Explore** (`#/explore`, in the profile menu and the footer when the Lumina server is running) browses [The Movie Database (TMDB)](https://www.themoviedb.org/) live: trending titles, popular and top-rated films and series, every TMDB genre, search across films and series, and title pages with poster, backdrop, overview, release date, certification, TMDB rating, cast, crew and recommendations. Lists load more pages as you scroll (or with **Load more**), up to TMDB's limit of 500 pages per list. Lumina's own search page links to the same words on TMDB.

**Setting the credential.** TMDB gives two credentials at https://www.themoviedb.org/settings/api; set **one** of them in a file named `.env` in the repository root (next to `package.json`). `.env` is gitignored, so it is never committed.

```bash
cp .env.example .env          # first time only
# then edit .env and set ONE of:
TMDB_API_KEY=<your 32-character "API Key">              # v3 key, sent as the api_key parameter
TMDB_API_TOKEN=<your long "API Read Access Token">       # v4 token (starts with eyJ), sent as a Bearer header
```

Restart the server after changing `.env`. Only the server talks to TMDB (`/api/tmdb/*`, see `docs/API.md`); the browser receives titles and public image URLs, never the credential. Responses are cached in memory (lists 10 minutes, details and genres for hours). Without a credential, Explore says it is not set up; if TMDB is down or rate-limits, it says so with **Try again**, and Lumina's own catalogue keeps working. In Preview mode (GitHub Pages) Explore explains that it needs the server.

**Attribution.** Explore pages and Settings → About & Credits (linked from every footer) carry TMDB's required notice (“This product uses the TMDB API but is not endorsed or certified by TMDB”) and a link to TMDB. TMDB's official logo is in `assets/brand/tmdb-logo.svg`. TMDB titles are for discovery: they are never playable unless they are also in Lumina's own catalogue with authorised media.

## Real artwork (TMDB)

- **Lumina Originals** use key art made from their own frames: each backdrop is a frame from the film, and the posters are the films’ own title cards (Garden Hours’ title is set over a frame by `npm run art:key-art`).
- **Other titles** get their real posters, backdrops and episode stills from [The Movie Database (TMDB)](https://www.themoviedb.org/):
  1. Create a free TMDB account and an API key at https://www.themoviedb.org/settings/api.
  2. Put the **API Read Access Token** in `.env` as `TMDB_API_TOKEN=…` (or the v3 key as `TMDB_API_KEY=…`). It is used only by the server and never reaches the browser.
  3. Run `npm run artwork:sync` (or Admin → Content → **Sync artwork**; per title: *Sync artwork from TMDB*). Then `npm run catalog:export` to refresh the Preview snapshot.
- Matching is strict: same title (ignoring accents, punctuation and a leading “The”) and a release year within one. Staff can pin a TMDB id in the title editor. Without a match a title keeps **no** artwork and shows the Lumina fallback — never a guessed or unrelated poster. Lumina key art and staff-chosen images are never overwritten.
- Metadata responses are cached in the database (7 days); images are downloaded once and served from `/media/artwork/tmdb/…` with long-lived caching, in responsive sizes (`srcset`, lazy loading). If TMDB is down, the site keeps working: cached images still load, and anything missing shows the fallback.
- **Attribution and terms:** TMDB requires the notice “This product uses the TMDB API but is not endorsed or certified by TMDB” (shown in Settings → About & Credits, which every page’s footer links to). TMDB images belong to their rights holders; use them under TMDB’s terms of use (non-commercial use is free; commercial use needs a TMDB licence).
- **Artwork is not a streaming licence.** A title is playable only when it has authorised, ready media. Titles added for reference can be marked **Catalog only** in the title editor: they show their metadata and artwork with “Not available to stream on Lumina”, never a Play button.

For **Preview mode**, serve the repository root with any static file server (GitHub Pages does this). The frontend detects that `/api` is missing and switches modes on its own.

## Scripts

| Command | What it does |
|---|---|
| `npm start` / `npm run dev` | Start the server (`dev` restarts on file changes) |
| `npm test` | Unit + server integration tests (node:test) |
| `npm run test:e2e` | Browser tests with Playwright (Chromium) |
| `npm run db:migrate` / `db:seed` | Apply migrations / seed an empty catalog |
| `npm run admin:create -- <email>` | Create or promote an administrator |
| `npm run library:check` | Check `data/library.json` for mistakes |
| `npm run sources:check` | Ask the providers whether the free films and episodes are still there (`docs/FREE_SOURCES.md`) |
| `npm run catalog:sync` | Refresh `data/catalog.json` and the embed list from TMDB (needs `TMDB_API_KEY` in the environment; `docs/EMBED_SOURCES.md`) |
| `npm run video:connect -- <title id> <video source>` | Connect a video to a title (`docs/VIDEO_HOSTING.md`) |
| `npm run secrets:scan [-- --history]` | Look for credentials in the files, or in the whole history |
| `npm run catalog:export` | Write `data/catalog.json` (the Preview-mode snapshot) from the database |
| `npm run artwork:sync [-- --force] [-- <id>…]` | Match titles to TMDB by title and year and store their real artwork (needs `TMDB_API_TOKEN`) |
| `npm run art:key-art` | Render the Garden Hours poster from a frame of the series (Playwright) |
| `npm run media:sample` | Render and encode the Lumina Originals (needs `FFMPEG_PATH`) |
| `npm run media:verify [-- --write]` | Read the stream manifests of seed titles and record their real renditions |
| `npm run art:build` | Regenerate the key-art SVGs |
| `npm run worker` | Run the transcoding worker as a separate process |
| `npm run vendor:sync` | Copy hls.js from node_modules into `js/vendor/` |
| `npm run preload:sync` | Rewrite the `<link rel="modulepreload">` list in `index.html` after changing the shell's or home view's imports |
| `npm run perf:baseline` | Measure LCP, CLS and click latency of the home and title pages (desktop and throttled phone) |

## Configuration
Every setting comes from environment variables or a `.env` file (see **`.env.example`**, which documents each one). Production needs at least:

```
NODE_ENV=production
SESSION_SECRET=<openssl rand -hex 32>
PUBLIC_URL=https://your-domain
```

Optional integrations (each degrades gracefully when absent):

| Variable | Enables |
|---|---|
| `VELVIA_PROVIDER=anthropic` + `VELVIA_API_KEY` | Claude-powered conversation for Velvia. The built-in catalog engine is used otherwise, and as the fallback. |
| `MAIL_TRANSPORT=webhook` + `MAIL_WEBHOOK_URL` | Password-reset and security email. In development, mail goes to the server log. |
| `FFMPEG_PATH`, `FFPROBE_PATH` | Transcoding creator uploads into HLS ladders, and detailed media probing |
| `UPLOAD_SCAN_COMMAND` | Malware scanning of uploads (e.g. ClamAV) |
| `TMDB_API_KEY` (or `TMDB_API_TOKEN`) | Explore (the live TMDB catalogue), real posters, backdrops and episode stills from TMDB (`npm run artwork:sync`), and the admin metadata import |

## Database
SQLite through `node:sqlite`, stored in `var/lumina.db`, with WAL mode and foreign keys on. Migrations are the numbered SQL files in `server/db/migrations/`. They are applied automatically at startup, or with `npm run db:migrate`. To change the schema, add a new file; never edit an applied one. For multiple instances, port the SQL to PostgreSQL (the queries are standard).

## Documentation
- `docs/AUDIT.md`: phase 1 audit of the original site and the decisions it led to
- `docs/CATALOG.md`: the front-page catalog — editing titles and connecting videos
- `docs/CATALOG_SERVICE.md`: the full movie and TV catalog on GitHub Pages
- `docs/FREE_SOURCES.md`: the free films and episodes that play from the Internet Archive and Wikimedia Commons, and how each is checked
- `docs/VIDEO_HOSTING.md`: choosing a video host, costs, and playing protected video
- `docs/CREDENTIAL_ROTATION.md`: the exposed API keys and how to retire them
- `docs/ARCHITECTURE.md`: layout and code conventions
- `docs/DESIGN_SYSTEM.md`: tokens and components
- `docs/API.md`: HTTP API reference
- `docs/STREAMING.md`: media pipeline and **what production 4K requires**
- `docs/SECURITY.md`: security model and production checklist
- `docs/MONETIZATION.md`: how subscriptions or ads would plug in (none are active)

## Status and next steps
*Last updated 2026-10-11.*

**Built and covered by tests**
- Discovery: home rows, personalised Discover, Explore (the live TMDB catalogue with search, trending, popular, genres and infinite scrolling), browse, genres, typo-tolerant search with filters (including country and language by name), My List, history and collections.
- Player: HLS with adaptive quality, subtitles, resume, watch parties, and playback-quality reports.
- Accounts: "Who's watching?" with five identities per account, profiles and parental controls, two-factor sign-in, sessions, appearance and accessibility settings.
- Velvia Suggestions: built-in catalog engine, with an optional Claude provider.
- Community: reviews, creator applications and submissions, resumable uploads and the transcoding pipeline.
- Admin dashboard: notifications (including follows of series, genres and creators), curated genres and editorial collections, artwork sync, and draft legal pages.
- Delivery: Brotli/gzip for text assets and API JSON, a preloaded module graph and a single variable UI font (`docs/STREAMING.md` §4).

**Tests:** `npm test` runs 408 unit and server tests. The ffmpeg integration tests among them are skipped unless ffmpeg is installed (or `FFMPEG_PATH` is set). `npm run test:e2e` runs 103 browser tests in Chromium. TMDB is replaced by a local fake in both suites, so live TMDB calls are verified by running Lumina with a real key. GitHub Actions runs both on every pull request and on pushes to `main` (`.github/workflows/test.yml`).

**Known gaps**
- **Phone page load is closer but still misses its target.** Emulated mid-range phone LCP went from about 6 s to about 3 s, against a 2.5 s target, and stays there with 5,000 titles in the catalog. The hero backdrop is the remaining cost; the options are in `docs/STREAMING.md` §4.
- **Streaming metrics are not measured.** Time to first frame and rebuffering need real devices and the production telemetry. This test Chromium cannot decode H.264.
- **External services are not connected:** email delivery, malware scanning, payments, DRM, and multi-instance pub/sub (see `docs/AUDIT.md` §6). Velvia's AI conversation needs an API key; otherwise the built-in engine answers.
- **The open movies show the Lumina fallback cover** until an administrator runs the artwork sync with `TMDB_API_TOKEN` set (Admin → Content → **Sync artwork**, or `npm run artwork:sync`), then `npm run catalog:export` for the GitHub Pages preview.
- **Legal pages are drafts** awaiting legal review.
- **Old API keys need rotating.** The legacy pages are gone, but the TMDB and OMDb keys they contained are still in git history.

**Recommended next phase**
1. Rotate the old TMDB and OMDb keys, then set a fresh `TMDB_API_TOKEN` on the server and sync artwork.
2. Add a 1280 px hero backdrop and inline the first hero, then measure on real Android and iOS devices.
3. Move media to object storage behind a CDN, using a managed transcoder (`docs/STREAMING.md` checklist).
4. Connect a mail provider and a malware scanner. Then run a security review against `docs/SECURITY.md`.
5. Move to PostgreSQL and Redis before running more than one server instance.
6. Complete the legal review, then decide on monetisation (`docs/MONETIZATION.md`).

## Content and licensing
- The seed catalog contains four **Blender Foundation open movies** (Creative Commons Attribution). They are streamed from public hosts, and each title page shows its attribution.
- It also contains **Lumina Originals**: Hanami, Kōyō and the series Garden Hours. These were rendered from Lumina's own garden artwork by `npm run media:sample`. Hanami is a true 3840×2160 master and is the only title offered in 4K.
- Lumina Originals’ key art comes from the films’ own frames (`assets/art/originals/`). The open movies show real artwork once synced from TMDB, and the Lumina fallback until then.
- The five identity pictures (`assets/avatars/`) are original artwork made for Lumina.
- Fonts (Cormorant Garamond, Inter) are self-hosted under the SIL Open Font License.
- hls.js is Apache-2.0.

The pages in `content/legal/` are **drafts for legal review**, not documents in effect.

## Legacy files
`watch.html`, `media.html` and `stream.html` were the previous version's pages. Their contents (third-party embeds and hard-coded API credentials) have been removed, and each now redirects to the home page. The old TMDB and OMDb credentials are still in git history, so **rotate them**; see `docs/CREDENTIAL_ROTATION.md`.
