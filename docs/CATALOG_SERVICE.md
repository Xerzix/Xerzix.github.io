# The full movie and TV catalog

`data/library.json` holds the titles you edit by hand. The full catalog adds everything else: films and series from The Movie Database (TMDB), with posters, years, genres and ratings, on Movies, TV Shows and Search.

GitHub Pages cannot keep a secret, so the TMDB credential lives in a small service of its own:

```
Movies / TV Shows / Search ──asks──▶ catalog service (workers/catalog) ──▶ TMDB
                                     holds the credential, caches answers
```

Without the service, the site shows the titles in `data/library.json`, as before. If you run the Lumina server (`npm start`), you do not need the service: set `TMDB_API_TOKEN` in `.env`.

## Set-up

The service runs as the Worker `lumina-catalog` at `https://lumina-catalog.xerzix.workers.dev`, and `data/catalog-service.json` points the site to it. It was deployed from `workers/catalog/index.js` on 30 December 2026.

**The credential.** In the Cloudflare dashboard open Workers & Pages → `lumina-catalog` → Settings → Variables and Secrets, and add a **Secret** named `TMDB_API_TOKEN`. Its value is TMDB's API Read Access Token or its shorter API Key (themoviedb.org → Settings → API); the service recognises either. Never put it in this repository or in a chat. To replace it, edit the secret there. Do not reuse the old key from this repository's history (`docs/CREDENTIAL_ROTATION.md`).

**A new version.** After changing `workers/catalog/index.js`, run `npx wrangler deploy` in `workers/catalog`, or paste the file into the Worker's editor in the dashboard. The secret stays.

**Switching it off.** Set `"service"` in `data/catalog-service.json` to `null`: the site shows the titles in `data/library.json` again.

The service answers only `https://xerzix.github.io`. For another address set the variable `ALLOWED_ORIGINS` (comma-separated).

## How many titles

TMDB decides. It reports the size of every list, and the pages show that number. It stops counting at 20,000, so for the longest lists the pages say "More than 20,000". **It never serves more than 500 pages of 20 titles, so any one list stops at 10,000.** That is TMDB's rule, not a setting here. Each genre, decade, list and sort is a list of its own with its own 10,000, and search looks through everything.

Nothing is downloaded in bulk. A page of 20 is fetched when a visitor scrolls to it.

## Your own titles

- Entries in `data/library.json` always stay. They lead the Popular list, and a title that is in both places appears once, as your entry.
- To give any other title a video, add it to `data/library.json` (`docs/CATALOG.md`) with its `videoSource`. From then on your entry, with its Play button, replaces the catalog one everywhere.
- The front page only ever shows `data/library.json`, plus catalog films you have started, in Continue Watching.
- Films and episodes with a verified free source have a Play button of their own: `docs/FREE_SOURCES.md`.
- My List takes any title. For catalog titles it keeps a small copy of their details, read again every month and never kept past six months.
- Profiles for kids or with a maturity limit (Lumina server only) get catalog titles whose official US rating fits. The server checks each one; a title with no rating, or one that cannot be read, is held back.

## Terms

Read on 30 December 2026 at themoviedb.org/api-terms-of-use (dated 20 October 2023) and developer.themoviedb.org/docs/faq. This is a summary, not legal advice; read them yourself before you launch.

- **Commercial use needs a written agreement with TMDB.** Its examples include charging for access to content, advertising, and using its data on a "destination" website. TMDB decides what counts. If Lumina will ever charge or show ads, or if you are unsure, ask TMDB first.
- **Credit.** Its logo, a link and its notice are in Settings → About & Credits. The terms and the FAQ word the notice differently, so both are there. Do not remove them, recolour the logo or make it larger than Lumina's.
- **Copies** may be kept for six months at most. The service keeps answers for a day.
- **Not for AI.** The terms rule out using TMDB's data in connection with AI-based applications. Velvia Suggestions therefore only uses Lumina's own titles and never the full catalog. Keep it that way, and ask TMDB before you connect Velvia to an AI provider.
- Posters belong to their rights holders, and none of this is a licence to stream a film.
