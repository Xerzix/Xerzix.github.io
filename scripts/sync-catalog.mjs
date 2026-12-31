// Fills data/catalog.json and the embed list in data/free-sources.json from TMDB, so the site
// shows the newest films and series without anyone editing a file. Run by
// .github/workflows/catalog-sync.yml every six hours; never in the browser.
//
//   TMDB_API_KEY=… node scripts/sync-catalog.mjs          (a v3 key; a v4 token goes in TMDB_API_TOKEN)
//
// Node 20+, no dependencies. The key is read from the environment and is never written anywhere.
// What it does, in order:
//   1. reads the lists that matter (trending, now playing, popular, top rated, on the air, airing today, recent releases)
//   2. adds, updates or prunes titles of data/catalog.json (existing titles keep their addedAt)
//   3. health-checks each embed host for a sample of the titles and writes the ones that answer
//      to data/free-sources.json under "embeds" (movies and shows there are left untouched)
//   4. writes data/sync-report.json
// Nothing is written unless it changed, so a quiet run leaves no commit behind.
import { readFileSync, writeFileSync, renameSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { checkHost, HOSTS, HOST_ORDER } from '../js/core/embed-providers.js';

const ROOT = new URL('../', import.meta.url);
const file = (name) => fileURLToPath(new URL(`data/${name}`, ROOT));
const API = (process.env.TMDB_API_BASE || 'https://api.themoviedb.org/3').replace(/\/+$/, '');
const IMAGE = (process.env.TMDB_IMAGE_BASE || 'https://image.tmdb.org/t/p').replace(/\/+$/, '');
const MAX_TITLES = Number(process.env.CATALOG_MAX || 2000);
const MAX_MOVIES = Number(process.env.EMBED_MOVIES || 120);
const MAX_SHOWS = Number(process.env.EMBED_SHOWS || 60);
const MAX_BYTES = 5 * 1024 * 1024;
const DAY = 86_400_000;
const NOW = Date.now();
const iso = (ms) => new Date(ms).toISOString();
const day = (ms) => new Date(ms).toISOString().slice(0, 10);
const pause = (ms) => new Promise((r) => setTimeout(r, ms));

const report = { ranAt: iso(NOW), durationMs: 0, requests: 0, counts: { added: 0, updated: 0, removed: 0, kept: 0, total: 0, embeds: 0 }, errors: [], providers: {}, pruned: 0 };

// ── TMDB ──────────────────────────────────────────────────────────────────
function credential() {
  const token = (process.env.TMDB_API_TOKEN || '').trim();
  const key = (process.env.TMDB_API_KEY || '').trim();
  if (token) return { header: `Bearer ${token}` };
  if (key) return { query: key };
  return null;
}

async function tmdb(path, params = {}) {
  const cred = credential();
  if (!cred) throw new Error('No TMDB credential: set TMDB_API_KEY or TMDB_API_TOKEN');
  const url = new URL(`${API}${path}`);
  for (const [k, v] of Object.entries({ language: 'en-US', ...params })) if (v !== undefined && v !== null && v !== '') url.searchParams.set(k, String(v));
  if (cred.query) url.searchParams.set('api_key', cred.query);
  for (let attempt = 1; ; attempt++) {
    report.requests++;
    try {
      const res = await fetch(url, { headers: { Accept: 'application/json', ...(cred.header ? { Authorization: cred.header } : {}) }, signal: AbortSignal.timeout(20_000) });
      if (res.ok) return await res.json();
      if (res.status === 429 && attempt <= 3) { await pause(1500 * attempt); continue; }
      throw new Error(`HTTP ${res.status}`);
    } catch (err) {
      if (attempt >= 3 || /^HTTP 4/.test(String(err.message))) throw err;
      await pause(1200 * attempt);
    }
  }
}

/** The full list of films and series to keep fresh: [path, params, kind, list name]. */
function listsOf() {
  const recent = day(NOW - 60 * DAY);
  const today = day(NOW);
  return [
    ['/trending/all/day', {}, 'mixed', 'trending'],
    ['/movie/now_playing', { region: 'US' }, 'movie', 'now-playing'],
    ['/movie/popular', {}, 'movie', 'popular'],
    ['/movie/top_rated', {}, 'movie', 'top-rated'],
    ['/tv/on_the_air', {}, 'tv', 'on-the-air'],
    ['/tv/airing_today', {}, 'tv', 'airing-today'],
    ['/tv/popular', {}, 'tv', 'popular'],
    ['/tv/top_rated', {}, 'tv', 'top-rated'],
    ['/discover/movie', { sort_by: 'popularity.desc', 'primary_release_date.gte': recent, 'primary_release_date.lte': today, 'vote_count.gte': 5 }, 'movie', 'new-releases'],
    ['/discover/tv', { sort_by: 'popularity.desc', 'first_air_date.gte': recent, 'first_air_date.lte': today }, 'tv', 'new-releases'],
  ];
}

/** One row of any list → the small record the catalogue keeps. */
function fromList(r, kind, list, genreNames, rank) {
  const type = kind === 'mixed' ? r.media_type : kind;
  if (type !== 'movie' && type !== 'tv') return null;
  const movie = type === 'movie';
  const date = (movie ? r.release_date : r.first_air_date) || null;
  return {
    id: r.id, type, title: (movie ? r.title || r.original_title : r.name || r.original_name) || 'Untitled',
    originalTitle: (movie ? r.original_title : r.original_name) || null, overview: r.overview || '', releaseDate: date, year: date && /^\d{4}/.test(date) ? Number(date.slice(0, 4)) : null,
    posterPath: r.poster_path || null, backdropPath: r.backdrop_path || null, genreIds: r.genre_ids || [], voteAverage: typeof r.vote_average === 'number' ? Math.round(r.vote_average * 10) / 10 : null,
    voteCount: r.vote_count || 0, originalLanguage: r.original_language || null, popularity: Number(r.popularity) || 0,
    lists: new Set([list]), rank, // earlier list = stronger signal; rank within it
  };
}

async function fetchLists(genreNames, errors) {
  const found = new Map();
  for (const [path, params, kind, list] of listsOf()) {
    const pages = list === 'trending' || list === 'new-releases' ? 1 : 2;
    for (let page = 1; page <= pages; page++) {
      let data;
      try { data = await tmdb(path, { ...params, page }); } catch (err) { errors.push(`${path}${page > 1 ? ` page ${page}` : ''}: ${err.message}`); break; }
      (data.results || []).forEach((r, i) => {
        const rec = fromList(r, kind, list, genreNames, page * 20 + i);
        if (!rec) return;
        const key = `${rec.type}:${rec.id}`;
        const prev = found.get(key);
        if (prev) { prev.lists.add(list); for (const g of rec.genreIds) if (!prev.genreIds.includes(g)) prev.genreIds.push(g); prev.popularity = Math.max(prev.popularity, rec.popularity); }
        else found.set(key, rec);
      });
      if (report.requests % 4 === 0) await pause(50); // stay well inside TMDB's rate limit
    }
  }
  return found;
}

async function genreTables(errors) {
  const names = { movie: new Map(), tv: new Map() };
  for (const type of ['movie', 'tv']) {
    try { for (const g of (await tmdb(`/genre/${type}/list`)).genres || []) names[type].set(g.id, g.name); }
    catch (err) { errors.push(`/genre/${type}/list: ${err.message}`); }
  }
  return names;
}

// ── The snapshot shape static-backend.js reads ────────────────────────────
const srcset = (path, kind) => (path ? (kind === 'backdrop' ? ['w300', 'w780', 'w1280'] : ['w185', 'w342', 'w500']).map((w) => `${IMAGE}/${w}${path} ${w.slice(1)}w`).join(', ') : null);
const imageAt = (path, kind) => (path ? `${IMAGE}/${kind === 'backdrop' ? 'w1280' : 'w342'}${path}` : null);

/**
 * One synced TMDB record → a title of data/catalog.json, in the shape static-backend.js already
 * reads (a TitleSummary: id, type, title, synopsis, poster, backdrop, addedAt, playable, …).
 * Its id is the catalogue id ('catalog-movie-550'): cards, My List and /watch/ all take that form.
 * The full item (for the details page) is kept in extra.item when the title plays.
 */
function snapshotTitle(rec, addedAt, extra = {}) {
  const movie = rec.type === 'movie';
  return {
    id: `catalog-${rec.type}-${rec.id}`, catalog: true, type: movie ? 'movie' : 'series',
    title: rec.title, originalTitle: rec.originalTitle && rec.originalTitle !== rec.title ? rec.originalTitle : null,
    synopsis: rec.overview || '', year: rec.year ?? null, releaseDate: rec.releaseDate || null,
    runtimeMin: movie ? extra.runtimeMin ?? null : extra.episodeRuntimeMin ?? null,
    ageRating: null, ratingSource: 'official', minAge: 0,
    genres: (rec.genreIds || []).map((g) => rec.genreNames?.get(g)).filter(Boolean),
    tags: [], moods: [], keywords: [], countries: [], originalLanguage: rec.originalLanguage || null,
    directors: [], cast: [], awards: [],
    poster: imageAt(rec.posterPath, 'poster'), backdrop: imageAt(rec.backdropPath, 'backdrop'),
    posterSrcset: srcset(rec.posterPath, 'poster'), backdropSrcset: srcset(rec.backdropPath, 'backdrop'),
    palette: [], resolutions: [], quality: null, hdr: null, audioLanguages: [], subtitleLanguages: [], audioFormats: [], hasSubtitles: false,
    seasonCount: movie ? null : extra.seasonCount ?? null, episodeCount: movie ? null : extra.episodeCount ?? null,
    availability: 'stream', playable: !!extra.playable, hasTrailer: false, memberRating: null, viewerScore: rec.voteAverage ?? null,
    featured: false, editorialRank: 1000, status: 'published', addedAt, publishedAt: addedAt,
    credits: { directors: [], cast: [], crew: [] }, license: {}, artworkCredit: null, trailerMediaId: null, creator: null,
    lists: [...(rec.lists || [])], hot: rec.hot ?? 0,
    // What the details page needs when the catalog service is not there (docs/EMBED_SOURCES.md).
    ...(extra.seasons ? { seasons: extra.seasons } : {}),
    ...(extra.imdbId ? { imdbId: extra.imdbId } : {}),
  };
}

/** The lists a title is on, for the home page rows (trending, new releases, popular). */
const isTrending = (t) => (t.lists || []).some((l) => ['trending', 'now-playing', 'airing-today', 'on-the-air'].includes(l));

async function main() {
  const started = Date.now();
  const errors = [];
  if (!credential()) {
    report.errors.push('No TMDB credential: add the TMDB_API_KEY (or TMDB_API_TOKEN) secret to this repository.');
    writeFileSync(file('sync-report.json'), `${JSON.stringify({ ...report, durationMs: Date.now() - started }, null, 1)}\n`);
    console.error(report.errors[0]);
    process.exitCode = 1;
    return;
  }

  const genreNames = await genreTables(errors);
  const found = await fetchLists(genreNames, errors);

  // Existing snapshot: Lumina's own titles and any previously synced ones stay.
  const catalog = existsSync(file('catalog.json')) ? JSON.parse(readFileSync(file('catalog.json'), 'utf8')) : { version: 1, titles: [], media: {} };
  const existing = new Map((catalog.titles || []).map((t) => [t.id, t]));
  const library = existsSync(file('library.json')) ? JSON.parse(readFileSync(file('library.json'), 'utf8')) : { titles: [] };
  const own = new Set((library.titles || []).map((t) => `catalog-${t.type === 'series' ? 'tv' : 'movie'}-${t.tmdbId}`));

  // Which titles get to play through the embed players: the newest and the most popular.
  const plays = new Set();
  const choose = (type, limit) => [...found.values()].filter((r) => r.type === type)
    .filter((r) => !own.has(`catalog-${type}-${r.id}`))
    .sort((a, b) => (b.lists.has('trending') - a.lists.has('trending')) || (b.lists.has('new-releases') - a.lists.has('new-releases')) || b.popularity - a.popularity)
    .slice(0, limit);
  const playableMovies = choose('movie', MAX_MOVIES);
  const playableShows = choose('tv', MAX_SHOWS);
  for (const r of [...playableMovies, ...playableShows]) plays.add(`${r.type}:${r.id}`);

  // Details for the titles that will get a Play button: runtime, seasons, imdb id.
  const details = new Map();
  for (const r of [...playableMovies, ...playableShows]) {
    try {
      const d = await tmdb(`/${r.type}/${r.id}`, { append_to_response: r.type === 'movie' ? 'external_ids' : 'external_ids' });
      details.set(`${r.type}:${r.id}`, d);
    } catch (err) { errors.push(`/${r.type}/${r.id}: ${err.message}`); }
  }

  const nowIso = iso(NOW);
  const titles = [];
  let added = 0;
  let updated = 0;
  for (const [key, rec] of found) {
    const id = `catalog-${rec.type}-${rec.id}`;
    if (own.has(id)) continue; // Lumina's own entry shows instead
    const prev = existing.get(id);
    const d = details.get(key);
    const movie = rec.type === 'movie';
    const extra = {
      playable: plays.has(key),
      runtimeMin: movie ? d?.runtime || null : (d?.episode_run_time?.[0] || d?.last_episode_to_air?.runtime || null),
      seasonCount: movie ? null : d?.number_of_seasons ?? null,
      episodeCount: movie ? null : d?.number_of_episodes ?? null,
      seasons: !movie && d?.seasons?.length ? d.seasons.filter((s) => s.episode_count > 0).map((s) => ({ number: s.season_number, name: s.name || `Season ${s.season_number}`, year: s.air_date ? Number(String(s.air_date).slice(0, 4)) : null, episodeCount: s.episode_count })) : undefined,
      imdbId: d?.external_ids?.imdb_id || null,
      genreNames: genreNames[rec.type],
    };
    const title = snapshotTitle(rec, prev?.addedAt || nowIso, extra);
    if (prev) { updated++; title.addedAt = prev.addedAt || nowIso; title.publishedAt = title.addedAt; } else added++;
    titles.push(title);
  }
  // Titles of earlier runs that no list names today stay, with their own addedAt.
  for (const [id, t] of existing) if (t.catalog && !titles.some((x) => x.id === id)) titles.push(t);

  // Cap: keep the ones a list names now and the newest arrivals; prune the rest, oldest first.
  let kept = titles;
  let removed = 0;
  if (kept.length > MAX_TITLES) {
    const order = [...kept].sort((a, b) => (isTrending(b) - isTrending(a)) || Date.parse(b.addedAt || 0) - Date.parse(a.addedAt || 0));
    const keep = new Set(order.slice(0, MAX_TITLES).map((t) => t.id));
    removed = kept.length - keep.size;
    kept = kept.filter((t) => keep.has(t.id));
  }
  const ownTitles = (catalog.titles || []).filter((t) => !t.catalog); // Lumina's own, untouched

  // ── Embed entries: one per (title, host) that answers ──
  // The films and series already in the file are left exactly as they are; this only owns "embeds".
  const free = existsSync(file('free-sources.json')) ? JSON.parse(readFileSync(file('free-sources.json'), 'utf8')) : { movies: [], shows: [] };
  const healthy = {};
  for (const host of HOST_ORDER) {
    const probeMovie = playableMovies[0]?.id ?? 550;
    const probeShow = playableShows[0]?.id;
    const checks = [await checkHost(host, { tmdbId: probeMovie }, { now: () => Date.now() })];
    if (probeShow) checks.push(await checkHost(host, { tmdbId: probeShow, season: 1, episode: 1 }, { now: () => Date.now() }));
    healthy[host] = checks.every((c) => c.ok);
    report.providers[host] = { name: HOSTS[host].name, ok: healthy[host], checks: checks.map((c) => ({ status: c.status, ms: c.ms, reason: c.reason })) };
    if (!healthy[host]) errors.push(`embed host ${host}: ${checks.find((c) => !c.ok)?.reason || 'failed'}`);
  }
  const hosts = HOST_ORDER.filter((h) => healthy[h]);
  const embeds = [];
  const checkedAt = nowIso;
  // Every entry is checked itself; a title whose player does not answer on a host is simply left off that host.
  const work = [];
  for (const r of playableMovies) for (const host of hosts) work.push({ rec: r, host, probe: { tmdbId: r.id } });
  for (const r of playableShows) for (const host of hosts) work.push({ rec: r, host, probe: { tmdbId: r.id, season: 1, episode: 1 } });
  const results = new Array(work.length);
  let next = 0;
  const worker = async () => {
    while (next < work.length) {
      const i = next++;
      const { rec, host, probe } = work[i];
      const r = await checkHost(host, probe, { now: () => Date.now(), timeoutMs: 8000 });
      if (r.ok) results[i] = { tmdbId: rec.id, type: rec.type, provider: host, checkedAt, title: rec.title, year: rec.year ?? null };
      if (!r.ok) (report.providers[host].failed ||= []).push(`${rec.type}:${rec.id} ${r.reason}`);
    }
  };
  await Promise.all(Array.from({ length: 6 }, worker));
  for (const e of results) if (e) embeds.push(e);
  // Order by host reliability, then catalogue number, so the file's lines are stable between runs.
  embeds.sort((a, b) => (hosts.indexOf(a.provider) - hosts.indexOf(b.provider)) || String(a.type).localeCompare(String(b.type)) || a.tmdbId - b.tmdbId);

  // ── Write data/catalog.json (one title per line, so a change is one line) ──
  const snapshot = { version: 1, generatedAt: nowIso, syncedAt: nowIso, titles: [...ownTitles, ...kept], media: catalog.media || {} };
  let text = `{\n"version": 1,\n"generatedAt": ${JSON.stringify(nowIso)},\n"syncedAt": ${JSON.stringify(nowIso)},\n"titles": [\n${snapshot.titles.map((t) => JSON.stringify(t)).join(',\n')}\n],\n"media": ${JSON.stringify(snapshot.media)}\n}\n`;
  if (Buffer.byteLength(text) > MAX_BYTES) {
    // Still too large: drop the least valuable synced titles until it fits.
    while (Buffer.byteLength(text) > MAX_BYTES) {
      const order = kept.filter((t) => !isTrending(t)).sort((a, b) => Date.parse(a.addedAt || 0) - Date.parse(b.addedAt || 0));
      const drop = order[0] || kept[kept.length - 1];
      if (!drop) break;
      kept = kept.filter((t) => t !== drop);
      snapshot.titles = [...ownTitles, ...kept];
      removed++;
      text = `{\n"version": 1,\n"generatedAt": ${JSON.stringify(nowIso)},\n"syncedAt": ${JSON.stringify(nowIso)},\n"titles": [\n${snapshot.titles.map((t) => JSON.stringify(t)).join(',\n')}\n],\n"media": ${JSON.stringify(snapshot.media)}\n}\n`;
    }
  }
  writeIfChanged(file('catalog.json'), text);

  // ── Write the embed list into data/free-sources.json, leaving films and series as they are ──
  const freeText = formatFree({ ...free, embeds, embedsCheckedAt: checkedAt });
  writeIfChanged(file('free-sources.json'), freeText);

  report.counts = { added, updated, removed, kept: kept.length, total: snapshot.titles.length, embeds: embeds.length };
  report.pruned = removed;
  report.hosts = hosts;
  report.errors = errors;
  report.durationMs = Date.now() - started;
  writeIfChanged(file('sync-report.json'), `${JSON.stringify(report, null, 1)}\n`);
  console.log(`catalog: ${snapshot.titles.length} titles (${added} new, ${updated} updated, ${removed} removed); embeds: ${embeds.length} via ${hosts.join(', ') || 'none'}; ${report.requests} TMDB requests; ${report.durationMs} ms${errors.length ? `; ${errors.length} error(s)` : ''}`);
}

/** data/free-sources.json in its one-entry-per-line layout. Kept in step with scripts/free-sources.mjs's format(). */
export function formatFree({ movies, shows = [], embeds, embedsCheckedAt, ...head }) {
  const lines = (list, pad) => list.map((m) => `${pad}${JSON.stringify(m)}`).join(',\n');
  const show = ({ videos, ...s }) => `    ${JSON.stringify(s).slice(0, -1)},"videos":[\n${lines(videos, '      ')}\n    ]}`;
  // After "shows", where scripts/free-sources.mjs's format() ends the file: its own rewrites then keep embeds.
  const embedBlock = embeds === undefined ? '' : `,\n  "embeds": [\n${lines(embeds, '    ')}\n  ]`;
  const checked = embedsCheckedAt && embeds !== undefined ? `,\n  "embedsCheckedAt": ${JSON.stringify(embedsCheckedAt)}` : '';
  return `${JSON.stringify(head, null, 2).replace(/\n}$/, '')},\n  "movies": [\n${lines(movies, '    ')}\n  ],\n  "shows": [\n${shows.map(show).join(',\n')}\n  ]${embedBlock}${checked}\n}\n`;
}

/** Writes through a temporary file so a crash mid-write never leaves half a JSON file. */
function writeIfChanged(target, content) {
  let prev = null;
  try { prev = readFileSync(target, 'utf8'); } catch { /* first write */ }
  if (prev && prev.replace(/\r\n/g, '\n') === content) return false;
  const tmp = `${target}.tmp`;
  writeFileSync(tmp, content);
  renameSync(tmp, target);
  return true;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((err) => {
    report.errors.push(String(err?.message || err));
    report.durationMs = Date.now() - NOW;
    try { writeFileSync(file('sync-report.json'), `${JSON.stringify(report, null, 1)}\n`); } catch { /* best effort */ }
    console.error(err);
    process.exitCode = 1;
  });
}
