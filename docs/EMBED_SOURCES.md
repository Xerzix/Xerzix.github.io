# Embed sources and the automated catalog

Lumina shows the newest films and series without anyone editing a file, and plays many of them through free third-party embed players. This is what runs it, what was verified, and how to change it.

```
GitHub Actions (catalog-sync.yml, every 6 hours)
   │  TMDB_API_KEY (repository secret, never in the browser)
   ▼
scripts/sync-catalog.mjs ──▶ data/catalog.json        the newest films and series (Trending, New Releases, Recently Added)
                         └─▶ data/free-sources.json  "embeds": which host plays which title
owners browser ──iframe──▶ vidlink.pro / vidsrc.me / vidsrc.su
```

Everything is free: GitHub Actions and Pages, TMDB's free API key, and the hosts' own free players. Lumina hosts no video and pays nothing.

## 1. The catalog sync

`.github/workflows/catalog-sync.yml` runs `scripts/sync-catalog.mjs` on a schedule (`cron: '17 */6 * * *'`) and on **Run workflow**. It needs one repository secret:

- **Settings → Secrets and variables → Actions → New repository secret**, name `TMDB_API_KEY`, value your TMDB API key (themoviedb.org → Settings → API). The longer v4 *API Read Access Token* works too, under the name `TMDB_API_TOKEN`.

The script:

1. Reads TMDB's `/trending/all/day`, `/movie/now_playing`, `/movie/popular`, `/movie/top_rated`, `/tv/on_the_air`, `/tv/airing_today`, `/tv/popular`, `/tv/top_rated`, and `/discover/movie` and `/discover/tv` for the last 60 days.
2. Adds or updates those titles in `data/catalog.json`, keeping each title's `addedAt` from the first run it appeared in, plus a top-level `syncedAt`. It never touches Lumina's own titles (the seed titles and `data/library.json`).
3. Caps the file at 2,000 synced titles (env `CATALOG_MAX`) and under 5 MB, pruning the oldest titles that no list names today.
4. Picks the newest and most popular titles to make playable — 120 films and 60 series by default (`EMBED_MOVIES`, `EMBED_SHOWS`) — and fetches each one's details (runtime, seasons, `imdb_id`).
5. Health-checks each embed host and then each title on each host, and writes the ones that answer under `"embeds"` in `data/free-sources.json`. The films and series already in that file are left exactly as they are.
6. Writes `data/sync-report.json`: counts added/updated/removed/kept, the per-host check results, any TMDB errors, and the runtime.
7. Commits the changed data files as `Sync catalog from TMDB [skip ci]`. Nothing else in the repository changes.

Run it locally without a secret in the repository:

```bash
TMDB_API_KEY=your_key node scripts/sync-catalog.mjs
```

Without a credential it writes the reason into `data/sync-report.json` and exits 1, changing nothing else.

`data/catalog.json` keeps the shape `js/api/static-backend.js` already reads (a list of titles with `id`, `type`, `title`, `synopsis`, `poster`, `backdrop`, `addedAt`, `playable`, …). The synced ones carry `"catalog": true` and stay in the full catalogue's own path: cards, details, episodes, My List and playback all work as they do for any title of the full catalogue. The **Tests** workflow checks none of this is broken.

## 2. Embed hosts

`js/core/embed-providers.js` is the table of hosts. Each entry has a display name, its origin and a URL builder from `{ tmdbId, season, episode }` — the address is built from that template every time and is never stored in a file. The order of the table is the order the player tries them.

**Verified live on 31 December 2026** (same user agent as the health check; each returned HTTP 200 with a player in the body, for both a film and a TV episode):

| Host | Entry | Address | Sandbox | Kept because |
|---|---|---|---|---|
| VidLink | `vidlink` | `https://vidlink.pro/movie/{tmdb}` · `/tv/{tmdb}/{s}/{e}` | **off** (`sandbox: false`) — VidLink detects the sandbox attribute and shows "Please Disable Sandbox" instead of playing, so its frame is mounted without one | 200 in 0.2–0.4 s; a server-rendered page naming the title and its player. A title it does not know answers 500. |
| VidSrc (vidsrc.me) | `vidsrc.me` | `https://vidsrc.me/embed/movie?tmdb={tmdb}` · `/embed/tv?tmdb={tmdb}&season={s}&episode={e}` | on (`sandbox: true`) — `allow-scripts allow-same-origin allow-forms allow-presentation` | Redirects to `vidsrc.sh` and returns 200 with `id="player_iframe"` and its `vs_src.php` player. |
| VidSrc SU | `vidsrc.su` | `https://vidsrc.su/embed/movie/{tmdb}` · `/embed/tv/{tmdb}/{s}/{e}` | on (`sandbox: true`) — `allow-scripts allow-same-origin allow-forms allow-presentation` | 200 with the single-page player shell (`id="root"`, `player-vendor` bundle); 0.2–0.5 s. |

**Sandbox.** Each host's `sandbox` field in `js/core/embed-providers.js` decides whether the player
adds the `sandbox` attribute to its iframe; unset means on. **VidLink requires no sandbox** and is
the only host with it off. Turning it off weakens isolation for that host only: the
Content-Security-Policy `frame-src` allowlist (`index.html`, `server/lib/security.js`) still limits
which origins a frame can come from, and the iframe still gets `allow="autoplay; fullscreen;
encrypted-media; picture-in-picture"`, `allowfullscreen` and `referrerpolicy="origin"`. Do not turn
it off for the other hosts unless one is shown to refuse a sandboxed frame.

**Dropped after checking — not in the table:**

| Host tried | What it returned on 31 Dec 2026 | Why dropped |
|---|---|---|
| `vidsrc.to` | 200, an iframe pointing at `keepfast.st/embed/movie/{tmdb}`. `keepfast.st` never completed a TLS handshake for this machine | It is only a redirect page; if the inner host cannot be reached the entry cannot work. Re-check later. |
| `vidsrc.cc` | Cloudflare **522** (origin timed out) on `/v2/embed/movie/550` and on the root | Down. |
| `2embed.cc` (and `www.`) | TLS handshake failed (`SEC_E_INVALID_TOKEN`; port 443 never completed) | Unreachable; also a parked-domain block page on port 80. |
| `multiembed.mov` | TLS handshake failed, same error | Unreachable. |
| `embed.su` | TLS handshake failed / redirected to `router.parklogic.com` (a parked domain) | The service no longer exists there. |
| `player.videasy.net` | 301 to `player.videasy.to`, which does not resolve (ENOTFOUND); `.to` connects but times out | Down. |
| `111movies.com` | TLS handshake failed; HTTP 80 answered with a network block page, not the site | Unreachable. |

The test machine reached `vidsrc.me`/`vidsrc.sh`, `vidlink.pro`, `vidsrc.su` and Cloudflare-fronted hosts normally, so a TLS failure on the others is that host's port 443 not completing a handshake, not a general block. Each host is checked again on every sync run anyway — if one is fixed it can be added back to the table and the next run will use it.

### Adding a host

1. Add an entry to `HOSTS` in `js/core/embed-providers.js`:

   ```js
   'example.host': {
     name: 'Example',
     origin: 'https://example.host',
     sandbox: true,                                     // omit = sandboxed; false only if the host refuses to play sandboxed
     url: (id, season, episode) => (season === null
       ? `https://example.host/e/movie/${num(id)}`
       : `https://example.host/e/tv/${num(id)}/${num(season)}/${num(episode)}`),
     ok: (body) => /<iframe[^>]+player/i.test(body),   // a marker only the real player page has
   },
   ```

   Use `num()` for every number so nothing from a catalogue can leave the host. Put it where it should be tried (top = first). Leave `sandbox` on (or unset) unless the host shows it will not play in a sandboxed frame — only VidLink needs `sandbox: false`.
2. Add its origins to the site's Content Security Policy `frame-src`: **index.html** (line with `frame-src`) and `server/lib/security.js`. The list is `FRAME_ORIGINS` in the same module; `tests/unit/embed-providers.test.js` checks the page's policy covers every host.
3. Test it: `node --input-type=module -e "import { checkHost } from './js/core/embed-providers.js'; console.log(await checkHost('example.host', { tmdbId: 550 }))"`. It must return `ok: true`.
4. Run the sync once (`workflow_dispatch`) or locally. New titles are added to `"embeds"` on the next run, in table order.

Removing a host is deleting its entry and the origin from the two CSP places; entries for it already written are ignored by `readEmbeds()`.

## 3. What an entry looks like

In `data/free-sources.json`, under `"embeds"`:

```json
{"tmdbId":550,"type":"movie","provider":"vidlink","checkedAt":"2026-12-31T20:00:00.000Z","title":"Fight Club","year":1999}
```

`season` and `episode` are optional: when present they name the episode that was checked. The player builds every episode's address from the host's template, so a series' whole season list works even though one entry is stored.

`readEmbeds()` groups the hosts per title in table order. `sourceProblem()` accepts an entry with `basis: 'embed'` only when `provider` is a name in the table — the same rule as before: an entry cannot lead anywhere but to a host this site lists.

## 4. How the player behaves

- A synced title with an embed entry opens `/watch/catalog-…`; `js/api/static-backend.js` returns `media.kind = 'embed'` with `players: [{ provider, src }, …]`.
- `js/player/embed.js` mounts each host in an `<iframe>` (`allow="autoplay; fullscreen; encrypted-media; picture-in-picture"`, `allowfullscreen`, `referrerpolicy="origin"`) inside Lumina's own chrome. The host runs sandboxed (`sandbox="allow-scripts allow-same-origin allow-forms allow-presentation"`) unless its table entry says `sandbox: false` — currently only VidLink, which refuses to play sandboxed.
- Hosts are tried in order. A host that does not load within 18 s, or posts an `error`, is skipped for the next; the viewer is told which one is being tried.
- Progress: if the host posts `timeupdate` / `ended` messages they are used; otherwise a timer estimates the position from the time the frame loaded, so **Continue Watching** still works. Seeking happens inside the host's own controls.
- The **Source** button (where Quality would be) lists every host that answered, and **Report … as broken** saves the report in `localStorage` (`lumina.embed.reports`) and moves on; a reported host is tried last on this device. The download button and subtitles button are hidden — the host's frame has its own.
- If every host fails: the licensed copy (Internet Archive or Wikimedia Commons, when the title has one) is played as the fallback; if there is none, the player shows "Not available to stream yet" — never a blank frame.
- A title with a licensed file keeps playing from that file first, exactly as before; an embed entry on it is only an extra source in the picker.

## 5. Terms

The embed hosts are third-party services that serve the video themselves. They may show advertising, change their addresses, or stop serving a title at any time; that is why every entry is re-checked on each run and why the player falls through. Lumina makes no claim about the rights of anything a host serves, and the page says "third-party player" where that matters. If you want a title to be playable for certain, give it a licensed source (`docs/FREE_SOURCES.md`) or your own file (`docs/UPLOADING.md`).
