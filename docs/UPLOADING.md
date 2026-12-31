# Adding a film or an episode by hand

Lumina's front page is `data/library.json` and its synced catalogue is `data/catalog.json`. Both are plain files you can edit on GitHub in the browser — no tools, no build step. Everything appears after the commit is saved.

Two ways in:

- **A film you have the right to show.** Put the file in this repository and add an entry. Done — it plays in Lumina's own player, with the same progress, resume and Continue Watching as every other title.
- **A film or series a third-party embed host already serves.** `scripts/sync-catalog.mjs` does this by itself every six hours (`docs/EMBED_SOURCES.md`); nobody has to type anything.

## 1. Drop the file into `media/films/`

1. On GitHub, open `media/films/` (create the folder with **Add file → Create new file**, naming it `media/films/your-film.mp4` if the folder does not exist yet).
2. **Add file → Upload files** and drop your `.mp4` in. GitHub's web uploader accepts files up to **25 MB**; the REST API and `git push` accept up to **100 MB** per file.
3. Rename it to something short and lowercase, with hyphens: `my-film.mp4`. The name is in the address, so keep it once people have it.
4. **Commit changes.**

The file must be H.264 video with AAC audio in an `.mp4` container (what every browser plays). A `.m4v` also works.

> **Size.** A full-length film rarely fits in 100 MB. For anything longer than a few minutes, upload to a video host instead and use its address or video id — see `docs/CATALOG.md` (`"videoSource": "bunny:…"`, `"cloudflare:…"`, or an `https://…m3u8` address). The entry below is the same either way.

## 2. Add the entry to `data/library.json`

Open `data/library.json`, press **Edit**, and paste this block as the **first** entry inside `"titles": [ … ]` (so it leads the front page):

```json
{
  "id": "my-film",
  "title": "My Film",
  "type": "movie",
  "poster": "assets/posters/my-film.jpg",
  "backdrop": "assets/backdrops/my-film.jpg",
  "description": "One or two sentences about the film, between 60 and 220 characters long, so cards can show it.",
  "year": 2026,
  "releaseDate": "2026-01-15",
  "genres": ["Drama"],
  "rating": "PG-13",
  "durationMin": 94,
  "directors": ["Your Name"],
  "cast": ["Lead Actor"],
  "language": "en",
  "palette": ["#2a3a4a", "#e8c07d", "#101418"],
  "videoSource": "media/films/my-film.mp4",
  "featured": false,
  "recentlyAdded": true,
  "sections": []
}
```

What each field is — and the only allowed values — is in `docs/CATALOG.md`. The ones that matter here:

| Field | Value |
|---|---|
| `id` | Lowercase words joined by hyphens. Never change it after publishing: My List and progress use it. |
| `videoSource` | `"media/films/my-film.mp4"` for the file you just uploaded. Or a hosted source (see above). |
| `videoSource` for a series | `null` at the top level; each episode that has a video gets its own `videoSource` (template below). |
| `poster`, `backdrop` | A path in this repository or an `https://` address. Portrait 2:3, landscape 16:9. |
| `description` | 60–220 characters. |
| `rating` | One of `G, PG, PG-13, R, NC-17, NR, TV-Y, TV-Y7, TV-G, TV-PG, TV-14, TV-MA`. Drives parental controls. |
| `durationMin` | Whole minutes; required on a movie. |
| `featured` / `recentlyAdded` / `sections` | `true`/`false`; `sections` may hold `selects`, `trending-movies`, `popular-tv`, `popular-movies`, `recommended`. |
| `tmdbId` | Optional. If this film is also in TMDB, add its TMDB number so your entry replaces the synced one everywhere. |

A series episode instead of a movie:

```json
{ "number": 1, "title": "Pilot", "durationMin": 42, "videoSource": "media/films/my-show-s1e1.mp4" }
```

placed inside that season's `"episodes": [ … ]` list.

## 3. Check it

On your machine (needs Node):

```bash
npm run library:check     # says what is wrong, in plain words
npm test                  # also runs the checks above
```

On GitHub: the **Tests** workflow runs on the pull request; a green tick means the entry is valid.

The existing library reader picks the entry up with no code change: `js/core/library.js` turns it into a title and, when `videoSource` is set, a progressive or HLS media record the player plays exactly like the hosted videos.

## What the commit does

- `data/library.json` — your entry, first in the list.
- `media/films/your-film.mp4` — the video file.
- GitHub Pages serves both after the commit lands; reload the page.

## Rights

Only upload video you have the right to show. Anything in this repository can be downloaded by anyone. If you did not make the film, it must be public domain, open-licensed (CC BY, CC BY-SA, CC0), a US government work, or a film whose copyright was not renewed — the rules and the record of what is in Lumina are in `docs/FREE_SOURCES.md`. For a public-domain or Creative Commons title that is already in the full catalogue, prefer the verified-source route there: it is checked by `npm run sources:check` and does not store a copy in this repository.
