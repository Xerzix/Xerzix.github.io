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
- Titles from the full catalog cannot be added to My List yet; add them to `data/library.json` first.
- Profiles for kids or with a maturity limit see only your own titles, because the catalog's lists carry no age ratings.

## Terms

- **Credit.** TMDB asks for its notice and its logo in an "About" or "Credits" section. The notice is in Settings → About & Credits; keep it. The logo is still missing there: download an approved one from themoviedb.org/about/logos-attribution.
- **Commercial use.** The API is free for non-commercial projects. If the main purpose of Lumina is to earn money, you need a licence from TMDB first.
- **Copies.** The service keeps answers for a day at most, and nothing is stored in this repository.
- Posters belong to their rights holders, and none of this is a licence to stream a film.

Read the current terms at themoviedb.org/api-terms-of-use before you launch.
