# The full movie and TV catalog

`data/library.json` holds the titles you edit by hand. The full catalog adds everything else: films and series from The Movie Database (TMDB), with posters, years, genres and ratings, on Movies, TV Shows and Search.

GitHub Pages cannot keep a secret, so the TMDB credential lives in a small service of its own:

```
Movies / TV Shows / Search ──asks──▶ catalog service (workers/catalog) ──▶ TMDB
                                     holds the credential, caches answers
```

Until the service is set up, the site shows the titles in `data/library.json`, as before. If you run the Lumina server (`npm start`), you do not need the service: set `TMDB_API_TOKEN` in `.env`.

## Set-up (about 10 minutes, in the browser)

You do these steps, because they use your accounts. The credential must never go in this repository or in a chat.

1. **Get a TMDB credential.** Sign up at themoviedb.org, then open Settings → API and request a key. Copy the **API Read Access Token** (the long one). Do not reuse the old key from this repository's history: it was public (`docs/CREDENTIAL_ROTATION.md`).
2. **Create the service.** In the Cloudflare dashboard (a free account is enough) create a Worker named `lumina-catalog`. Open its code editor, replace everything with the contents of `workers/catalog/index.js`, and deploy.
3. **Add the credential.** In the Worker's settings, under variables and secrets, add a **secret** named `TMDB_API_TOKEN` and paste the token.
4. **Tell the site.** Put the Worker's address in `data/catalog-service.json` and publish:
   ```json
   "service": "https://lumina-catalog.<you>.workers.dev"
   ```

With a terminal instead of steps 2 and 3, in `workers/catalog`: `npx wrangler login`, `npx wrangler deploy`, `npx wrangler secret put TMDB_API_TOKEN`. This also switches on the per-visitor request limit in `wrangler.toml`.

The service answers only `https://xerzix.github.io`. For another address set the variable `ALLOWED_ORIGINS` (comma-separated).

## How many titles

TMDB decides. It reports the size of every list, and the pages show that number. **It never serves more than 500 pages of 20 titles, so any one list stops at 10,000.** That is TMDB's rule, not a setting here. Each genre, decade, list and sort is a list of its own with its own 10,000, and search looks through everything.

Nothing is downloaded in bulk. A page of 20 is fetched when a visitor scrolls to it.

## Your own titles

- Entries in `data/library.json` always stay. They lead the Popular list, and a title that is in both places appears once, as your entry.
- To give any other title a video, add it to `data/library.json` (`docs/CATALOG.md`) with its `videoSource`. From then on your entry, with its Play button, replaces the catalog one everywhere.
- The front page only ever shows `data/library.json`.
- My List takes any title. For catalog titles it keeps a small copy of their details, read again every month and never kept past six months.
- Profiles for kids or with a maturity limit (Lumina server only) get catalog titles whose official US rating fits. The server checks each one; a title with no rating, or one that cannot be read, is held back.

## Terms

Read on 30 December 2026 at themoviedb.org/api-terms-of-use (dated 20 October 2023) and developer.themoviedb.org/docs/faq. This is a summary, not legal advice; read them yourself before you launch.

- **Commercial use needs a written agreement with TMDB.** Its examples include charging for access to content, advertising, and using its data on a "destination" website. TMDB decides what counts. If Lumina will ever charge or show ads, or if you are unsure, ask TMDB first.
- **Credit.** Its logo, a link and its notice are in Settings → About & Credits. The terms and the FAQ word the notice differently, so both are there. Do not remove them, recolour the logo or make it larger than Lumina's.
- **Copies** may be kept for six months at most. The service keeps answers for a day.
- **Not for AI.** The terms rule out using TMDB's data in connection with AI-based applications. Velvia Suggestions therefore only uses Lumina's own titles and never the full catalog. Keep it that way, and ask TMDB before you connect Velvia to an AI provider.
- Posters belong to their rights holders, and none of this is a licence to stream a film.
