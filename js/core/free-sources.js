// Films and series of the full catalogue that Lumina can play: the verified sources listed
// in data/free-sources.json. That file is the only place a source comes from. It names a file at
// a provider, never an address, so an entry cannot lead anywhere but to that provider.
// What a title is (name, poster, genres) comes from the catalogue; where it plays, from here.
// How entries are found and checked: docs/FREE_SOURCES.md and docs/EMBED_SOURCES.md.
//
// Two kinds of entry live in the file:
//   movies, shows   a free, openly licensed or public-domain file (Archive, Commons) — basis by age/licence/…
//   embeds          a title a third-party embed player offers (host named in js/core/embed-providers.js)
// An embed host is tried first; a licensed file the title also has stays the fallback if every host fails.
import { ApiError } from '../api/client.js';
import { publicDomainThrough } from './public-domain.js';
import { embedUrl, HOST_ORDER, HOSTS, isHost } from './embed-providers.js';
import { store } from './storage.js';

const ITEM = /^[A-Za-z0-9][A-Za-z0-9._-]{1,120}$/;
const FILE = /^[^/\\\0][^\\\0]*\.(mp4|m4v)$/i;
const COMMONS_FILE = /^[^/\\\0|#<>[\]{}]+\.(webm|ogv|ogg)$/i;
const COMMONS_DIR = /^([0-9a-f])\/\1[0-9a-f]$/;
const HEIGHTS = new Set([120, 144, 160, 180, 240, 360, 480, 720, 1080, 1440, 2160]);
/** Open licences that allow showing the work on another site, with the page that explains each. */
export const LICENCES = {
  'CC BY 2.5': 'https://creativecommons.org/licenses/by/2.5/',
  'CC BY 3.0': 'https://creativecommons.org/licenses/by/3.0/',
  'CC BY 4.0': 'https://creativecommons.org/licenses/by/4.0/',
  'CC BY-SA 3.0': 'https://creativecommons.org/licenses/by-sa/3.0/',
  'CC BY-SA 4.0': 'https://creativecommons.org/licenses/by-sa/4.0/',
  'CC0 1.0': 'https://creativecommons.org/publicdomain/zero/1.0/',
};
/** American works of these years had to be renewed in their 28th year, or lost their copyright. */
const RENEWED = { from: 1931, to: 1963 };

const inPath = (name) => encodeURIComponent(name).replace(/'/g, '%27');

export const PROVIDERS = {
  'internet-archive': {
    name: 'Internet Archive',
    page: (s) => `https://archive.org/details/${encodeURIComponent(s.item)}`,
    // The address the Archive gives out for use on other sites. It leads to whichever of its
    // servers has the file today, so the servers themselves are never named here.
    video: (s) => `https://archive.org/download/${encodeURIComponent(s.item)}/${s.file.split('/').map(encodeURIComponent).join('/')}`,
    record: (s) => `https://archive.org/metadata/${encodeURIComponent(s.item)}`,
    problem(s) {
      if (!ITEM.test(s.item || '')) return 'not an Internet Archive item';
      return !FILE.test(s.file || '') || s.file.split('/').some((part) => part === '..' || !part) ? 'not an MP4 file' : null;
    },
    /** The Archive's own record says whether a source is still there. */
    state(record, s) {
      if (record.is_dark || !record.metadata || !Array.isArray(record.files) || record.metadata['access-restricted-item']) return 'gone';
      const file = record.files.find((f) => f.name === s.file);
      return file && !file.private ? 'ok' : 'gone';
    },
  },
  // Commons makes smaller copies of each video itself, and says other sites may play its files:
  // https://commons.wikimedia.org/wiki/Commons:Reusing_content_outside_Wikimedia/technical
  'wikimedia-commons': {
    name: 'Wikimedia Commons',
    page: (s) => `https://commons.wikimedia.org/wiki/File:${inPath(s.file)}`,
    copy: (s, kind) => `https://upload.wikimedia.org/wikipedia/commons/transcoded/${s.dir}/${inPath(s.file)}/${inPath(s.file)}.${kind}`,
    // `original` is the height of the uploaded file, for films whose smaller copies jump too slowly.
    video: (s, height = usualHeight(s)) => (height === s.original
      ? `https://upload.wikimedia.org/wikipedia/commons/${s.dir}/${inPath(s.file)}`
      : PROVIDERS['wikimedia-commons'].copy(s, `${height}p.vp9.webm`)),
    record: (s) => `https://commons.wikimedia.org/w/api.php?origin=*&format=json&formatversion=2&action=query&prop=imageinfo&iiprop=size&titles=${encodeURIComponent(`File:${s.file}`)}`,
    problem(s) {
      if (!COMMONS_FILE.test(s.file || '') || !COMMONS_DIR.test(s.dir || '')) return 'not a Commons video';
      if (s.original) return s.original > 0 && Number.isInteger(s.original) && !s.heights && /\.webm$/i.test(s.file) ? null : 'not an original that plays in a browser';
      return s.heights?.length && s.heights.every((h) => HEIGHTS.has(h)) ? null : 'no copy that plays in a browser';
    },
    state(record) {
      const page = record.query?.pages?.[0];
      if (!page) return 'unknown';
      return page.missing || !page.imageinfo ? 'gone' : 'ok';
    },
  },
  // A third-party embed player. Its address is built from the host's template every time
  // (js/core/embed-providers.js) and is never stored, so an entry cannot point elsewhere.
  embed: {
    name: 'Embed player',
    video: (s) => embedUrl(s.provider, s),
    page: (s) => (isHost(s.provider) ? HOSTS[s.provider].origin : null),
    problem: (s) => (s.basis !== 'embed' ? 'not an embed entry' : !isHost(s.provider) ? 'unknown embed host' : !embedUrl(s.provider, s) ? 'not an embed address' : null),
  },
};

/** The copy to start with: sharp enough for a full screen, without loading the largest file. */
const sizesOf = (s) => (s.original ? [s.original] : s.heights);
const usualHeight = (s) => sizesOf(s).find((h) => h >= 480) ?? sizesOf(s).at(-1);

/** Why a title may not be shown on the grounds its entry gives, or null when it may. */
function rightsProblem(s, now) {
  // An embed entry makes no claim about rights: the third-party player serves it, Lumina
  // hosts nothing. The host must still be one this site knows.
  if (s.basis === 'embed') return isHost(s.provider) ? null : 'unknown embed host';
  if (s.licence) return LICENCES[s.licence.name] && /^https:\/\//.test(s.licence.evidence || '') && s.licence.credit ? null : 'licence without proof';
  if (s.basis === 'us-government') return null;
  if (s.basis === 'not-renewed') return s.year >= RENEWED.from && s.year <= RENEWED.to ? null : 'renewal does not matter for this year';
  if (s.basis) return 'unknown grounds';
  return s.year <= publicDomainThrough(now) ? null : 'not in the public domain by age';
}

const fileProblem = (s) => {
  if (s.basis === 'embed') return PROVIDERS.embed.problem({ ...s, provider: s.provider, type: s.type, season: s.season ?? null, episode: s.episode ?? null });
  const provider = PROVIDERS[s.provider || 'internet-archive'];
  if (!provider) return 'unknown provider';
  return provider.problem(s) || (s.seconds > 0 ? null : 'no length');
};

/** Why a film may not be used, or null when it may. */
export function sourceProblem(s, now = Date.now()) {
  if (!Number.isInteger(s?.tmdbId) || s.tmdbId < 1) return 'no catalogue number';
  if (!s.title || !Number.isInteger(s.year)) return 'no title or year';
  // An embed entry (basis 'embed', as readEmbeds adds it) names a host of the embed table.
  if (s.basis === 'embed') {
    if (s.season !== undefined && (!Number.isInteger(s.season) || s.season < 0)) return 'not an embed address';
    if (s.episode !== undefined && (!Number.isInteger(s.episode) || s.episode < 1)) return 'not an embed address';
    return isHost(s.provider) ? null : 'unknown embed host';
  }
  return fileProblem(s) || rightsProblem(s, now);
}

/** Why one video of a series may not be used, or null. One file can hold several episodes. */
export function episodeProblem(v) {
  if (!Number.isInteger(v?.season) || v.season < 0) return 'no season';
  if (!v.episodes?.length || !v.episodes.every((e, i) => Number.isInteger(e.number) && e.number > 0 && e.name && (i ? e.at > (v.episodes[i - 1].at || 0) && e.at < v.seconds : !e.at))) return 'no episode';
  return fileProblem(v);
}

/** Why a series may not be used, or null when it may. */
export function showProblem(s, now = Date.now()) {
  if (!Number.isInteger(s?.tmdbId) || s.tmdbId < 1) return 'no catalogue number';
  if (!s.title || !Number.isInteger(s.year)) return 'no title or year';
  if (!s.videos?.length) return 'no videos';
  return rightsProblem(s, now);
}

/** The file's contents → Map of catalogue number → film. Entries with a problem are left out. */
export function readSources(data, now = Date.now()) {
  const map = new Map();
  for (const s of data?.movies || []) if (!sourceProblem(s, now)) map.set(s.tmdbId, { provider: 'internet-archive', checkedAt: data.checkedAt || null, ...s });
  return map;
}

/**
 * The file's "embeds" list → Map of catalogue number → one embed source per title:
 * { basis: 'embed', tmdbId, type, title, year, providers: [host, …], checkedAt }.
 * providers is in the order the player should try them (embed-providers.js HOST_ORDER).
 * A title may have an entry for several hosts; the first is the one that was checked best.
 */
export function readEmbeds(data, now = Date.now()) {
  const groups = new Map();
  for (const raw of Array.isArray(data?.embeds) ? data.embeds : []) {
    const e = { ...raw, basis: 'embed' };
    if (sourceProblem(e, now)) continue;
    const key = `${e.type}:${e.tmdbId}`;
    if (!groups.has(key)) groups.set(key, { tmdbId: e.tmdbId, type: e.type, title: e.title, year: e.year, hosts: new Map() });
    const g = groups.get(key);
    const at = e.checkedAt || data.embedsCheckedAt || null;
    const prev = g.hosts.get(e.provider);
    if (!prev || String(at) > String(prev)) g.hosts.set(e.provider, at);
  }
  const out = new Map();
  for (const g of groups.values()) {
    const providers = [...g.hosts.keys()].sort((a, b) => HOST_ORDER.indexOf(a) - HOST_ORDER.indexOf(b));
    if (!providers.length) continue;
    out.set(g.tmdbId, { basis: 'embed', tmdbId: g.tmdbId, type: g.type, title: g.title, year: g.year, providers, checkedAt: g.hosts.get(providers[0]) || null });
  }
  return out;
}

export const episodeId = (season, number) => `s${season}e${number}`;

/** … and its series, with their videos in order. A series without a usable video is left out. */
export function readShows(data, now = Date.now()) {
  const map = new Map();
  for (const s of data?.shows || []) {
    if (showProblem(s, now)) continue;
    const videos = s.videos
      .map((v) => ({ provider: s.provider, ...v }))
      .filter((v) => !episodeProblem(v))
      .sort((a, b) => a.season - b.season || a.episodes[0].number - b.episodes[0].number);
    if (videos.length) map.set(s.tmdbId, { provider: 'internet-archive', checkedAt: data.checkedAt || null, ...s, videos, seasons: seasonsOf(videos) });
  }
  return map;
}

/** Every episode of a series that plays: { id, season, number, name, at, video }. An embed-only series lists none here: its episodes come from the catalogue. */
export const episodesOf = (show) => (show.videos || []).flatMap((video) => video.episodes.map((e) => ({ ...e, id: episodeId(video.season, e.number), season: video.season, video })));

/**
 * A series' videos in the shape Lumina's player knows: seasons with one entry per video. A video that
 * holds two episodes is one entry with both names, under the number of the first.
 */
function seasonsOf(videos) {
  const seasons = new Map();
  for (const v of videos) {
    if (!seasons.has(v.season)) seasons.set(v.season, { number: v.season, name: v.season ? `Season ${v.season}` : 'Specials', synopsis: '', year: null, episodes: [] });
    seasons.get(v.season).episodes.push({
      id: episodeId(v.season, v.episodes[0].number), seasonNumber: v.season, number: v.episodes[0].number, name: v.episodes.map((e) => e.name).join(' / '),
      synopsis: '', runtimeMin: Math.max(1, Math.round(v.seconds / 60)), still: null, airDate: null, hasMedia: true,
    });
  }
  return [...seasons.values()];
}

export const videoAddress = (s) => PROVIDERS[s.provider]?.video(s) ?? PROVIDERS.embed.video(s);
export const providerPage = (s) => PROVIDERS[s.provider]?.page(s) ?? PROVIDERS.embed.page(s);
export const providerName = (s) => (s.basis === 'embed' ? `Embed` : PROVIDERS[s.provider]?.name || 'Unknown');
/** Display name of one embed host ("VidLink"). */
export const hostName = (host) => HOSTS[host]?.name || host;

/** One plain sentence on why the title may be shown. */
export function rightsNote(s, now = Date.now()) {
  if (s.basis === 'embed') return 'Streamed by a third-party embed player. Lumina hosts no copy and makes no claim about its rights.';
  if (s.licence) return `${s.licence.credit}, licensed under ${s.licence.name}.`;
  const elsewhere = 'other countries have their own rules.';
  if (s.basis === 'us-government') return `Made by the United States government, whose works are in the public domain in the United States; ${elsewhere}`;
  if (s.basis === 'not-renewed') return `Released in ${s.year}. No renewal of its copyright was found in the records of the US Copyright Office, so it is in the public domain in the United States; ${elsewhere}`;
  return `Released in ${s.year}. Films published before ${publicDomainThrough(now) + 1} are in the public domain in the United States; ${elsewhere}`;
}

/**
 * The source as the player's media record (the same shape as js/core/library.js makes). For a
 * series, `video` is the entry of its videos to play. Commons offers several sizes, and an older
 * kind of file for browsers without WebM; all of them are copies of the same file.
 *
 * An embed source (basis 'embed') gives kind 'embed': `players` lists the hosts to try in
 * order. When the title also has a licensed file, it is offered as the last fallback.
 */
export function mediaOf(s, video = null, { season = null, episode = null } = {}) {
  if (s.basis === 'embed') return embedMedia(s, season, episode);
  const v = video || s;
  const commons = v.provider === 'wikimedia-commons';
  const { copy, video: address } = PROVIDERS[v.provider];
  return {
    id: `free-${s.tmdbId}${video ? `-${episodeId(v.season, v.episodes[0].number)}` : ''}`, titleId: `catalog-${video ? 'tv' : 'movie'}-${s.tmdbId}`,
    episodeId: video ? episodeId(v.season, v.episodes[0].number) : null, role: 'main', kind: 'progressive', src: videoAddress(v),
    fallbacks: commons && v.mov ? [{ kind: 'progressive', src: copy(v, '360p.mpeg4.mov') }] : [],
    variants: commons ? sizesOf(v).map((height) => ({ height, src: address(v, height) })) : [],
    resolutions: commons ? sizesOf(v) : v.height ? [v.height] : [], verified: true, audioTracks: [], audioFormats: [], subtitleTracks: [],
    hdr: null, durationS: v.seconds, introStart: null, introEnd: null, creditsStart: null,
  };
}

/** The embed players for a title or one episode, in order. `fallbacks` are the licensed copies, if any. */
export function embedMedia(s, season = null, episode = null) {
  const series = s.type === 'tv';
  const se = series && Number.isInteger(season) ? season : null;
  const ep = series && Number.isInteger(episode) ? episode : null;
  const players = (s.providers || [])
    .map((provider) => ({ provider, src: embedUrl(provider, { tmdbId: s.tmdbId, season: se, episode: ep }) }))
    .filter((p) => p.src);
  return {
    id: `free-${s.tmdbId}${series && se !== null ? `-${episodeId(se, ep)}` : ''}`, titleId: `catalog-${series ? 'tv' : 'movie'}-${s.tmdbId}`,
    episodeId: series && se !== null ? episodeId(se, ep) : null, role: 'main', kind: 'embed', src: players[0]?.src || null, provider: players[0]?.provider || null,
    players,
    fallbacks: (s.licensed ? [mediaOf(s.licensed)] : []).map((m) => ({ kind: m.kind, src: m.src, variants: m.variants, fallbacks: m.fallbacks })),
    variants: [], resolutions: [], verified: true, audioTracks: [], audioFormats: [], subtitleTracks: [],
    hdr: null, durationS: null, introStart: null, introEnd: null, creditsStart: null,
  };
}

// ── In the browser ──
let films = new Map();
let shows = new Map();
let embeds = new Map();
let loading = null;

/** Reads the list once. Without it nothing is playable: a source is never assumed. */
export function loadSources() {
  loading ??= fetch('data/free-sources.json', { cache: 'no-cache' })
    .then((res) => (res.ok ? res.json() : null))
    .then((data) => { films = readSources(data); shows = readShows(data); embeds = readEmbeds(data); })
    .catch((err) => {
      loading = null; // offline just now: look again next time
      console.warn('Could not read data/free-sources.json', err);
    });
  return loading;
}

/**
 * The verified source of a catalogue item, once loadSources() has finished; otherwise null.
 * For a series it is the series' entry, which has at least one episode that plays.
 * A licensed file (Archive, Commons) always comes first; a title without one that an embed
 * host offers gets that embed entry (basis 'embed') instead.
 */
export const sourceOf = (item) => ({ movie: films, tv: shows }[item?.type]?.get(Number(item.id)) || embeds.get(Number(item?.id)) || null);
export const allSources = (type = 'movie') => [...(type === 'tv' ? shows : films).values()];
/** The embed entry of a catalogue item (also when it has a licensed file), or null. */
export const embedOf = (item) => embeds.get(Number(item?.id)) || null;

/** Whether a source is still there, from its provider's own record. → 'ok' | 'gone' | 'unknown' */
export function stillThere(record, source) {
  if (!record || typeof record !== 'object') return 'unknown';
  if (source.basis === 'embed') return 'unknown';
  return PROVIDERS[source.provider].state(record, source);
}

/**
 * Asks the provider about a source just before it plays. A video that has been taken down stops
 * here with a clear message; Lumina does not go looking for it anywhere else. An embed host is
 * asked by the player itself, which tries its players in order and reports what happens.
 */
export async function confirmSource(source, { fetchImpl = (...a) => fetch(...a) } = {}) {
  if (source.basis === 'embed') return 'unknown';
  let state = 'unknown';
  try {
    const res = await fetchImpl(PROVIDERS[source.provider].record(source), { signal: AbortSignal.timeout(8000) });
    if (res.ok) state = stillThere(await res.json(), source);
  } catch {
    /* No answer proves nothing: the player tries the film and reports what happens. */
  }
  if (state === 'gone') throw new ApiError(410, 'SOURCE_REMOVED', `The ${providerName(source)} no longer offers this video.`);
  return state;
}

// ── What viewers reported as broken (localStorage) ──
// Kept per title and episode, per host: the player skips hosts reported broken here and the
// report area (quality-panel.js) lists them.
export const embedReports = {
  all() { return store.get('embed.reports', {}) || {}; },
  key(titleId, episodeId = null) { return `${titleId}${episodeId ? `::${episodeId}` : ''}`; },
  broken(titleId, episodeId = null) { return this.all()[this.key(titleId, episodeId)] || {}; },
  report(titleId, episodeId, provider, reason = 'reported') {
    const all = this.all();
    const k = this.key(titleId, episodeId);
    all[k] = { ...(all[k] || {}), [provider]: { reason, at: new Date().toISOString(), count: ((all[k]?.[provider]?.count) || 0) + 1 } };
    store.set('embed.reports', all);
    return all[k];
  },
  clear(titleId, episodeId = null) {
    const all = this.all();
    delete all[this.key(titleId, episodeId)];
    store.set('embed.reports', all);
  },
};
