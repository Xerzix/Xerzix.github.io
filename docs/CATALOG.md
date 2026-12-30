# The front-page catalog

Every title on the front page is one entry in **`data/library.json`**. Edit that file and reload: there is nothing to build. The same file feeds GitHub Pages and, on a new database, the Lumina server.

For thousands more titles on Movies, TV Shows and Search, set up the full catalog: `docs/CATALOG_SERVICE.md`.

The entries are placeholders. They have artwork and details, and no video until you add one.

## Connect your video

There are four kinds of `videoSource`:

| Value | Meaning |
|---|---|
| `"bunny:<video id>"` or `"cloudflare:<video id>"` | A video at your video host, played through signed addresses. Set this up once: `docs/VIDEO_HOSTING.md`. |
| `"https://…"` | A public address of an `.mp4` or `.m3u8` file. |
| `"media/…"` | A file in this repository. |
| `null` | No video yet: no Play button, and the player stays closed. |

`npm run video:connect -- <title id> <video source>` fills it in for you, and `npm run library:check` finds mistakes.

**A movie:** set `videoSource` to the address of your file.

```json
"videoSource": "bunny:1a2b3c4d-0000-4000-8000-1234567890ab"
```

**An episode:** list it under its season. Only the episodes you list need details; the rest stay as "Episode n".

```json
{ "number": 1, "year": 2008, "episodeCount": 7, "episodes": [
  { "number": 1, "title": "Pilot", "durationMin": 58, "videoSource": "bunny:1a2b3c4d-0000-4000-8000-1234567890ab" }
] }
```

The title then gets a Play button, resume, history and Continue Watching by itself. `.mp4` (H.264/AAC) and `.m3u8` (HLS) files work. GitHub refuses files over 100 MB, so full-length videos belong at a video host.

Only publish video you have the right to share: anything in this repository or at a public address can be downloaded by anyone.

## Fields

| Field | What it is |
|---|---|
| `id` | Unique, lowercase with hyphens. It is in the page address, so keep it once people have it in My List. |
| `title`, `description`, `year` | Shown on cards and the title page. |
| `type` | `"movie"` or `"series"`. |
| `tmdbId` | Optional: the title's number in the full catalog (`603` in `#/catalog/movie/603`). It makes sure your entry takes the place of exactly that title. Without it Lumina goes by artwork, or name and year. |
| `poster`, `backdrop` | Image address: portrait 2:3 and landscape 16:9. Your own files work too, e.g. `"assets/posters/mine.jpg"`. |
| `genres`, `rating` | Rating is a US code such as `PG-13` or `TV-MA`; it also drives parental controls. |
| `releaseDate`, `durationMin`, `directors` | Movies. |
| `seasons`, `creators` | Series: each season has `number`, `year`, `episodeCount`, `episodes`, and an optional `name`. |
| `cast`, `language`, `palette` | Names, a language code, and the colours used while artwork loads. |
| `videoSource` | `null` until you connect a video. Series use the one inside each episode. |
| `subtitles` | Optional, next to `videoSource`: `[{ "language": "en", "label": "English", "src": "media/subs/film.vtt" }]`. Subtitles inside a hosted video appear by themselves. |
| `skip` | Optional, in seconds: `{ "introStart": 5, "introEnd": 65, "creditsStart": 7200 }` for Skip intro and the next-episode card. |
| `featured` | `true` puts the title in the banner at the top. |
| `recentlyAdded` | `true` puts it in Recently Added. |
| `sections` | Any of `selects`, `trending-movies`, `popular-tv`, `popular-movies`, `recommended`. |
| `sampleProgress` | Optional starter card in Continue Watching. Sample cards disappear as soon as a visitor has progress of their own; delete the field to remove one. |

Rows show titles in the order they have in the file. To replace a placeholder, overwrite its fields; to remove it, delete its `{ … }` block and check the commas.

`npm run library:check` (and `npm test`) checks the file: missing fields, repeated titles, unknown sections and ratings.

**Large catalogs.** Keep the titles that belong on the front page at the top of the file. The page draws itself from the first 150 titles and picks up the rest while you look at it, so thousands of titles do not slow the start.

## With the Lumina server

A new database imports the file on first start. `npm run db:seed` adds entries that are missing later and leaves existing ones alone, so edit titles you have already imported in the admin dashboard. `SEED_LIBRARY=false` turns the import off.

## Artwork credit

Posters and backdrops load from TMDB's image service. Its terms require the notice shown in Settings → About & Credits, so keep that text while you use its images. Free use covers non-commercial projects; a commercial service needs a licence from TMDB, and the artwork itself belongs to its rights holders.
