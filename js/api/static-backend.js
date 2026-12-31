// Preview-mode backend for static hosting (GitHub Pages). It reads the published catalog
// snapshot (data/catalog.json) and the front-page library (data/library.json), and keeps a device-local library in localStorage for a
// single "Guest" profile. It never pretends to have accounts, reviews, uploads or
// moderation: those calls throw ServerRequiredError.
import { ServerRequiredError, ApiError } from './client.js';
import { hostedPlayback } from './hosted-playback.js';
import { buildIndex, search, suggest, parseSearchParams } from '../core/search.js';
import { similarTitles } from '../core/similarity.js';
import { composeHome } from '../core/home-rows.js';
import { composeFrontPage } from '../core/front-page.js';
import { libraryTitles } from '../core/library.js';
import { readLibrary } from '../core/library-stream.js';
import { bus } from '../core/bus.js';
import { catalogId, catalogTitle, KEEP_AT_MOST_MS, parseCatalogId, REFRESH_AFTER_MS, savedItem } from '../core/catalog-title.js';
import { store } from '../core/storage.js';

const DEFAULT_PREFS = {
  appearance: {},
  subtitles: { size: 'medium', color: '#F8F5F2', background: 'shadow', position: 'bottom' },
  playback: { autoplayNext: true, skipIntro: false, skipCredits: false, defaultQuality: 'auto', saveProgress: true, dataSaver: false },
  home: { hiddenRows: [] },
  privacy: { useHistoryForRecommendations: true, statsEnabled: true },
};

function deepMerge(base, patch) {
  const out = { ...base };
  for (const [k, v] of Object.entries(patch || {})) {
    out[k] = v && typeof v === 'object' && !Array.isArray(v) && base?.[k] && typeof base[k] === 'object' ? deepMerge(base[k], v) : v;
  }
  return out;
}

const notInPreview = (feature) => () => {
  throw new ServerRequiredError(feature);
};

// Enough for a front page with full rows. Smaller catalogs are simply read whole.
const FIRST_TITLES = 150;

export async function createStaticBackend() {
  const load = async (file, read) => {
    try {
      const res = await fetch(file, { cache: 'no-cache' });
      return res.ok ? await read(res) : null;
    } catch (err) {
      // One unreadable file (offline, or a typo in the JSON) must not take the other down.
      console.warn(`Could not read ${file}`, err);
      return null;
    }
  };
  const [snapshot, stream] = await Promise.all([
    load('data/catalog.json', (res) => res.json()),
    load('data/library.json', (res) => readLibrary(res, FIRST_TITLES)),
  ]);
  const build = (library) => buildBackend(snapshot || {}, library || {});
  if (!stream) return build(null);
  const everything = stream.all.then(build, (err) => {
    console.warn('Could not read data/library.json', err);
    return build(null);
  });
  const first = await stream.first;
  if (!first || first.complete) return everything;
  return growingBackend(build(first), everything);
}

/**
 * Serves the front page from the first titles of a large catalog, and answers everything else
 * once the rest has arrived. If that changes a row of the front page, the page redraws them.
 */
function growingBackend(early, everything) {
  const rowsOf = (home) => JSON.stringify(home.rows.map((r) => [r.id, r.items.map((i) => i.title.id)]));
  let shown = null;
  const later = (area, now = {}) => new Proxy(now, {
    get: (own, name) => own[name] || (async (...args) => (await everything)[area][name](...args)),
  });
  let full = null;
  everything.then(async (backend) => {
    full = backend;
    if (shown && shown !== rowsOf(await backend.catalog.home())) bus.emit('library:refresh-home', {});
  });
  const home = async () => {
    if (full) return full.catalog.home();
    const page = await early.catalog.home();
    shown = rowsOf(page);
    return page;
  };
  return {
    ...early,
    catalog: later('catalog', { home }),
    discover: later('discover'),
    library: later('library', { summary: early.library.summary }),
    collections: later('collections'),
    velvia: later('velvia', { status: early.velvia.status }),
  };
}

function buildBackend(snapshot, library) {
  // A title in both files comes from the library, unless only the snapshot has its video.
  const ready = new Set((snapshot.titles || []).filter((t) => t.playable).map((t) => t.id));
  const extra = libraryTitles(library);
  extra.titles = extra.titles.filter((t) => t.playable || !ready.has(t.id));
  const libraryIds = new Set(extra.titles.map((t) => t.id));
  const titles = [...extra.titles, ...(snapshot.titles || []).filter((t) => !libraryIds.has(t.id))];
  const media = { ...snapshot.media, ...Object.fromEntries(extra.media.map((m) => [m.id, m])) };
  const byId = new Map(titles.map((t) => [t.id, t]));
  // Synced TMDB titles of the snapshot (data/catalog.json): they have a catalogue id and are
  // served the catalogue way (details, playback), not as Lumina's own titles.
  const snapshotById = new Map((snapshot.titles || []).filter((t) => t.catalog).map((t) => [t.id, t]));
  /** Lumina's own title (data/library.json or the seed), as opposed to a synced catalogue title of the snapshot. */
  const isOwn = (id) => byId.has(id) && !snapshotById.has(id);
  // Built on the first search or browse, so a large catalog does not slow the front page down.
  let searchIndex = null;
  const index = () => (searchIndex ??= buildIndex(titles));
  const now = () => new Date().toISOString();

  // ── Device-local state ──
  // `films` keeps the details of played films of the full catalogue, as My List does for saved ones.
  const lib = () => store.get('local.library', { watchlist: [], progress: {}, history: [], collections: [], follows: [] });
  const saveLib = (l) => store.set('local.library', l);
  const profile = () => {
    const p = store.get('local.profile', null) || {};
    return {
      id: 'local',
      name: p.name || 'Guest',
      avatar: p.avatar || 'sakura',
      isKids: false,
      maxAge: null,
      hasPin: false,
      uiLanguage: p.uiLanguage || 'en',
      audioLanguage: p.audioLanguage || null,
      subtitleLanguage: p.subtitleLanguage || null,
      subtitlesDefault: !!p.subtitlesDefault,
      autoplayNext: p.autoplayNext !== false,
      autoplayPreviews: p.autoplayPreviews !== false,
      preferences: deepMerge(DEFAULT_PREFS, p.preferences || {}),
    };
  };

  const requireTitle = (id) => {
    const t = byId.get(id);
    if (!t) throw new ApiError(404, 'NOT_FOUND', 'That title is not in the Lumina catalog.');
    return t;
  };
  const fromCatalog = async ({ type, id }) => (await import('./remote-catalog.js')).remoteCatalog.details(type, id);
  /** A catalogue item (TMDB details shape) from the snapshot, for when the catalog service is not there. */
  const itemOfSnapshot = (s) => {
    const ref = parseCatalogId(s.id);
    const img = (src, srcset) => (src ? { src, srcset: srcset || null } : null);
    return {
      id: ref.id, type: ref.type, title: s.title, originalTitle: s.originalTitle || null, overview: s.synopsis || '',
      releaseDate: s.releaseDate || null, year: s.year ?? null, rating: s.viewerScore ?? null, voteCount: 0, genres: s.genres || [], originalLanguage: s.originalLanguage || null,
      poster: img(s.poster, s.posterSrcset), backdrop: img(s.backdrop, s.backdropSrcset), runtimeMin: s.runtimeMin ?? null, seasonCount: s.seasonCount ?? null, episodeCount: s.episodeCount ?? null, certification: null,
      seasons: (s.seasons || []).map((x) => ({ number: x.number, name: x.name || (x.number === 0 ? 'Specials' : `Season ${x.number}`), year: x.year ?? null, episodeCount: x.episodeCount ?? 0, overview: x.overview || '' })),
      countries: [], spokenLanguages: [], directors: [], directorLabel: ref.type === 'movie' ? 'Director' : 'Created by', writers: [], cast: [], tagline: null, status: null,
      homepage: null, tmdbUrl: `https://www.themoviedb.org/${ref.type}/${ref.id}`, recommendations: [], genreIds: [],
    };
  };
  /** One catalogue item by its reference: the catalog service, or the snapshot when it cannot answer. */
  async function itemOf(ref) {
    try {
      return await fromCatalog(ref);
    } catch (err) {
      const s = snapshotById.get(catalogId(ref));
      if (s) return itemOfSnapshot(s);
      throw err;
    }
  }
  /** Every episode of an embed series, with names where the catalog service can give them. */
  async function embedEpisodes(item) {
    const out = [];
    for (const s of (item.seasons || []).filter((x) => x.episodeCount > 0 || x.number === 0)) {
      let list = [];
      try { list = (await (await import('./remote-catalog.js')).remoteCatalog.season(item.id, s.number)).episodes || []; } catch { list = []; }
      if (!list.length) list = Array.from({ length: s.episodeCount || 0 }, (_, k) => ({ number: k + 1, name: `Episode ${k + 1}`, overview: '', runtimeMin: null, still: null, airDate: null }));
      for (const e of list) out.push({ id: `s${s.number}e${e.number}`, seasonNumber: s.number, number: e.number, name: e.name || `Episode ${e.number}`, synopsis: e.overview || '', runtimeMin: e.runtimeMin ?? null, still: e.still || null, airDate: e.airDate || null, hasMedia: true });
    }
    return out;
  }
  /** The seasons of an embed series in the shape catalogTitle() and the episodes drawer use. */
  const embedSeasons = (item, episodes) => {
    const by = new Map();
    for (const e of episodes) {
      if (!by.has(e.seasonNumber)) by.set(e.seasonNumber, { number: e.seasonNumber, name: e.seasonNumber ? `Season ${e.seasonNumber}` : 'Specials', synopsis: '', year: null, episodes: [] });
      by.get(e.seasonNumber).episodes.push(e);
    }
    return [...by.values()];
  };
  /** js/core/free-sources.js with its list loaded: the only titles of the full catalogue that play. */
  const freeSources = async () => {
    const free = await import('../core/free-sources.js');
    await free.loadSources();
    return free;
  };
  // Read before any page asks for progress, so finding a film's title needs no waiting.
  let free = null;
  const playedFilms = () => lib().films || {};
  const withFilms = async () => {
    if (!free && Object.keys(playedFilms()).length) free = await freeSources();
  };
  /** A film of the full catalogue that was played here, or null (also once its source is gone). */
  function playedFilm(titleId) {
    const saved = playedFilms()[titleId];
    const source = saved && free?.sourceOf(saved.item);
    return source && Date.now() - Date.parse(saved.savedAt) < KEEP_AT_MOST_MS ? catalogTitle(saved.item, source) : null;
  }
  const titleOf = (id) => byId.get(id) || playedFilm(id);
  /** Any title that can have progress: Lumina's own, or a catalogue film with a verified source. */
  async function requirePlayable(id) {
    if (isOwn(id)) return byId.get(id);
    const ref = parseCatalogId(id);
    free ??= ref && await freeSources();
    if (!ref || !free.sourceOf(ref)) return requireTitle(id);
    return titleOf(id);
  }
  /**
   * Playback of a catalogue title from its source, or an error that says why not.
   * A licensed file (Archive, Commons) plays as it always has. A title with an embed entry
   * plays through the embed hosts; when it also has a licensed file, that file is the fallback
   * the player switches to if every embed host fails.
   */
  async function freePlayback(ref, titleId, wantedEpisode) {
    free ??= await freeSources();
    const licensed = free.sourceOf(ref);
    const embed = free.embedOf(ref);
    const isEmbedOnly = licensed?.basis === 'embed';
    const source = isEmbedOnly ? null : licensed;
    const embeds = embed || (isEmbedOnly ? licensed : null);
    if (!source && !embeds) throw new ApiError(404, 'MEDIA_UNAVAILABLE', 'No playable media is available for this title yet.');
    const item = await itemOf(ref);
    const film = { item: savedItem(item), savedAt: now() };
    const l = lib();
    l.films = { ...l.films, [titleId]: film };
    saveLib(l);
    // An embed host is tried first; the licensed file (when there is one) is the fallback the
    // player switches to if every host fails. A title with only a licensed file plays as before.
    if (embeds) return embedPlayback({ ref, titleId, wantedEpisode, embed: embeds, item, licensed: source, l });
    return licensedPlayback({ titleId, wantedEpisode, source, item, l });
  }
  /** A licensed file (Archive or Commons): the path every free title has always taken. */
  async function licensedPlayback({ titleId, wantedEpisode, source, item, l }) {
    const wanted = source.videos ? wantedVideo(source, titleId, wantedEpisode) : null;
    await free.confirmSource(wanted?.video || source);
    const { seasons = [], ...title } = catalogTitle(item, source);
    const eps = seasons.flatMap((s) => s.episodes);
    const i = wanted ? source.videos.indexOf(wanted.video) : -1;
    const episode = eps[i] || null;
    const saved = l.progress[progressKey(titleId, episode?.id)];
    const savedAt = saved && !saved.completed ? saved.positionS : 0;
    // The second episode in a file starts where it begins, unless the viewer was further already.
    const resumeAt = Math.max(savedAt, wanted?.at || 0);
    return { titleId, title, episode, media: free.mediaOf(source, wanted?.video), next: eps[i + 1] && i >= 0 ? eps[i + 1] : null, previous: i > 0 ? eps[i - 1] : null, resumeAt };
  }
  /** A title reached through third-party embed hosts: every episode of a series can be asked for. */
  async function embedPlayback({ ref, titleId, wantedEpisode, embed, item, licensed, l }) {
    const series = ref.type === 'tv'; // the catalogue reference, not what the snapshot called it
    let episodes = [];
    if (series) {
      episodes = (await embedEpisodes(item)).map((e) => ({ ...e, id: `s${e.seasonNumber}e${e.number}` }));
    }
    const { seasons = [], ...baseTitle } = catalogTitle(item, null);
    const title = series ? { ...baseTitle, seasons: embedSeasons(item, episodes), playable: true } : { ...baseTitle, playable: true };
    // Pick the episode: the one asked for, else where the viewer is in the series, else the first.
    let episode = null;
    let i = -1;
    if (series && episodes.length) {
      if (wantedEpisode) {
        episode = episodes.find((e) => e.id === wantedEpisode) || null;
        if (!episode) throw new ApiError(404, 'MEDIA_UNAVAILABLE', 'No playable media is available for this episode yet.');
      } else {
        const last = Object.values(l.progress).filter((p) => p.titleId === titleId).sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))[0];
        const at = last ? episodes.findIndex((e) => e.id === last.episodeId) : -1;
        episode = episodes[last?.completed ? at + 1 : at] || episodes[0];
      }
      i = episodes.indexOf(episode);
    }
    const media = free.mediaOf({ ...embed, basis: 'embed', licensed: licensed && licensed.basis !== 'embed' ? licensed : null },
      null, episode ? { season: episode.seasonNumber, episode: episode.number } : {});
    if (!media.players.length) throw new ApiError(404, 'MEDIA_UNAVAILABLE', 'No playable media is available for this title yet.');
    const saved = l.progress[progressKey(titleId, episode?.id)];
    const resumeAt = saved && !saved.completed ? saved.positionS : 0;
    return { titleId, title, episode, media, next: i >= 0 ? episodes[i + 1] || null : null, previous: i > 0 ? episodes[i - 1] : null, resumeAt };
  }
  /** The video with an episode; without one, where the viewer is in the series. → { video, at } */
  function wantedVideo(show, titleId, id) {
    const eps = free.episodesOf(show);
    if (id) {
      const e = eps.find((x) => x.id === id);
      if (!e) throw new ApiError(404, 'MEDIA_UNAVAILABLE', 'No playable media is available for this episode yet.');
      return e;
    }
    const last = Object.values(lib().progress).filter((p) => p.titleId === titleId).sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))[0];
    const i = last ? show.videos.findIndex((v) => free.episodeId(v.season, v.episodes[0].number) === last.episodeId) : -1;
    return { video: show.videos[last?.completed ? i + 1 : i] || show.videos[0], at: 0 };
  }
  /** A saved catalogue title, read again when it is a month old; never shown past six months. */
  async function freshItem(titleId, item, savedAt) {
    const age = Date.now() - Date.parse(savedAt || 0);
    if (item && age < REFRESH_AFTER_MS) return item;
    let next = null;
    try {
      next = savedItem(await itemOf(parseCatalogId(titleId)));
    } catch {
      if (item && age < KEEP_AT_MOST_MS) return item;
    }
    const l = lib();
    const entry = l.watchlist.find((w) => w.titleId === titleId);
    if (entry) Object.assign(entry, { item: next, savedAt: next ? now() : null });
    saveLib(l);
    return next;
  }
  const allEpisodes = (t) => (t.seasons || []).flatMap((s) => s.episodes);
  const mediaFor = (titleId, episodeId, role = 'main') => Object.values(media).find((m) => m.titleId === titleId && m.role === role && (role !== 'main' || (episodeId ? m.episodeId === episodeId : !m.episodeId)));
  const progressKey = (titleId, episodeId) => `${titleId}::${episodeId || ''}`;

  function progressRows() {
    const l = lib();
    return Object.values(l.progress)
      .map((p) => ({ p, t: titleOf(p.titleId) }))
      .filter(({ t }) => t)
      .sort((a, b) => Date.parse(b.p.updatedAt) - Date.parse(a.p.updatedAt))
      .map(({ p, t }) => {
        const ep = p.episodeId ? allEpisodes(t).find((e) => e.id === p.episodeId) : null;
        return { ...p, episode: ep || null, ...(t.item ? { title: t } : {}) };
      });
  }

  function nextEpisodeAfter(t, episodeId) {
    const eps = allEpisodes(t).filter((e) => e.hasMedia !== false);
    const i = eps.findIndex((e) => e.id === episodeId);
    return i >= 0 ? eps[i + 1] || null : null;
  }

  function signals() {
    const l = lib();
    const prefs = profile().preferences;
    const history = [...l.history].sort((a, b) => Date.parse(b.watchedAt) - Date.parse(a.watchedAt));
    const seen = new Set();
    return {
      progress: progressRows().map((p) => (p.completed && p.episodeId ? { ...p, nextEpisode: nextEpisodeAfter(titleOf(p.titleId), p.episodeId) } : p)),
      watchlist: [...l.watchlist].sort((a, b) => a.sortOrder - b.sortOrder).map((w) => ({ titleId: w.titleId, addedAt: w.addedAt })),
      history: history.filter((h) => (seen.has(h.titleId) ? false : seen.add(h.titleId))).map((h) => ({ titleId: h.titleId, watchedAt: h.watchedAt })),
      ratings: {},
      useHistory: prefs.privacy?.useHistoryForRecommendations !== false,
    };
  }

  const backend = {
    mode: 'static',
    session: {
      get: async () => ({
        mode: 'static',
        account: null,
        profile: profile(),
        profileCount: 1,
        elevated: false,
        plan: null,
        features: { registration: false, reviewComments: false, watchParties: false, sharedCollections: false, requireSigninToPlay: false, velviaProvider: 'local' },
        limits: { maxProfiles: 1 },
      }),
    },
    auth: { register: notInPreview('Creating an account'), login: notInPreview('Signing in'), logout: async () => null, forgot: notInPreview('Password recovery'), reset: notInPreview('Password recovery'), elevate: notInPreview('Account security') },
    account: new Proxy({}, { get: (_, k) => notInPreview('Account management') }),
    // Separate accounts need the Lumina server: Preview lists none and explains why.
    identities: { list: async () => ({ max: 5, identities: [], freeSlots: 5, preview: true }), switch: notInPreview('Switching accounts'), remove: notInPreview('Switching accounts') },
    profiles: {
      list: async () => ({ profiles: [profile()], max: 1 }),
      create: notInPreview('Additional profiles'),
      update: async (id, d) => {
        const p = store.get('local.profile', {}) || {};
        store.set('local.profile', { ...p, ...d, preferences: deepMerge(p.preferences || {}, d.preferences || {}) });
        return { profile: profile() };
      },
      remove: notInPreview('Profile management'),
      select: async () => ({ profile: profile() }),
      setPin: notInPreview('Profile PINs'),
      updatePreferences: async (id, preferences) => {
        const p = store.get('local.profile', {}) || {};
        store.set('local.profile', { ...p, preferences: deepMerge(p.preferences || {}, preferences) });
        return { profile: profile() };
      },
    },
    catalog: {
      home: async () => {
        await withFilms();
        return composeFrontPage(titles, signals(), library);
      },
      titles: async (q) => search(index(), { ...parseSearchParams(q || {}), q: '' }),
      title: async (id) => {
        const ref = isOwn(id) ? null : parseCatalogId(id);
        if (!ref) return requireTitle(id);
        const [item, fr] = await Promise.all([itemOf(ref), freeSources()]);
        const source = fr.sourceOf(item);
        const title = catalogTitle(item, source);
        // An embed series plays every episode: the episodes drawer lists them all.
        if (source?.basis === 'embed' && item.type === 'tv') {
          const episodes = (await embedEpisodes(item)).map((e) => ({ ...e, id: `s${e.seasonNumber}e${e.number}` }));
          return { ...title, seasons: embedSeasons(item, episodes) };
        }
        return title;
      },
      similar: async (id) => {
        const ref = isOwn(id) ? null : parseCatalogId(id);
        if (!ref) return { items: similarTitles(requireTitle(id), titles, 12) };
        const [item, fr] = await Promise.all([itemOf(ref), freeSources()]);
        // Films that can be watched come first.
        const items = item.recommendations.map((r) => catalogTitle(r, fr.sourceOf(r)));
        return { items: [...items.filter((t) => t.playable), ...items.filter((t) => !t.playable)].slice(0, 12) };
      },
      search: async (q) => search(index(), parseSearchParams(q || {})),
      suggest: async (q) => ({ suggestions: suggest(index(), q) }),
      genres: async () => {
        const counts = new Map();
        for (const t of titles) for (const g of t.genres || []) counts.set(g, (counts.get(g) || 0) + 1);
        return { genres: [...counts].map(([name, count]) => ({ name, count })).sort((a, b) => a.name.localeCompare(b.name)) };
      },
      playback: async (titleId, { episodeId, role } = {}) => {
        const film = isOwn(titleId) || role === 'trailer' ? null : parseCatalogId(titleId);
        if (film) return freePlayback(film, titleId, episodeId);
        const t = requireTitle(titleId);
        const { seasons, credits, license, ...summary } = t;
        let episode = null;
        if (role !== 'trailer' && t.type === 'series') {
          const eps = allEpisodes(t);
          if (episodeId) episode = eps.find((e) => e.id === episodeId);
          if (!episode) {
            const last = progressRows().find((p) => p.titleId === titleId);
            episode = (last && (last.completed ? nextEpisodeAfter(t, last.episodeId) : eps.find((e) => e.id === last.episodeId))) || eps.find((e) => e.hasMedia !== false) || eps[0];
          }
        }
        const m = mediaFor(titleId, episode?.id, role === 'trailer' ? 'trailer' : 'main');
        if (!m) throw new ApiError(404, 'MEDIA_UNAVAILABLE', 'No playable media is available for this title yet.');
        const hosted = await hostedPlayback(m, { titleId, episodeId: episode?.id || null });
        const saved = lib().progress[progressKey(titleId, episode?.id)];
        const eps = t.type === 'series' ? allEpisodes(t).filter((e) => e.hasMedia !== false) : [];
        const i = episode ? eps.findIndex((e) => e.id === episode.id) : -1;
        return {
          titleId,
          title: summary,
          episode,
          media: { ...m, ...hosted },
          next: i >= 0 ? eps[i + 1] || null : null,
          previous: i > 0 ? eps[i - 1] : null,
          resumeAt: saved && !saved.completed ? saved.positionS : 0,
        };
      },
    },
    discover: {
      get: async () => {
        const home = composeHome(titles, signals());
        return { sections: home.rows.filter((r) => r.id !== 'continue') };
      },
    },
    library: {
      summary: async () => {
        const l = lib();
        // Not limited to known titles: with a large catalog this runs before they have all arrived.
        const progress = {};
        for (const p of Object.values(l.progress).sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))) progress[p.titleId] ??= { ...p, episode: null };
        return { watchlistIds: [...l.watchlist].sort((a, b) => a.sortOrder - b.sortOrder).map((w) => w.titleId), progress, ratings: {} };
      },
      watchlist: async () => {
        const items = await Promise.all([...lib().watchlist].sort((a, b) => a.sortOrder - b.sortOrder).map(async ({ item, savedAt, ...w }) => {
          if (isOwn(w.titleId)) return { ...w, title: byId.get(w.titleId) };
          if (!parseCatalogId(w.titleId)) return null;
          const fresh = await freshItem(w.titleId, item, savedAt);
          return fresh && { ...w, title: catalogTitle(fresh, (await freeSources()).sourceOf(fresh)) };
        }));
        return { items: items.filter(Boolean) };
      },
      addToList: async (titleId, title) => {
        // A title of the full catalogue is saved with a small copy of its details.
        const ref = isOwn(titleId) ? null : parseCatalogId(titleId);
        if (!ref) requireTitle(titleId);
        const extra = ref ? { item: savedItem(title?.item || await itemOf(ref)), savedAt: now() } : {};
        const l = lib();
        if (!l.watchlist.some((w) => w.titleId === titleId)) {
          const min = Math.min(0, ...l.watchlist.map((w) => w.sortOrder));
          l.watchlist.push({ titleId, addedAt: now(), sortOrder: min - 1, ...extra });
        }
        saveLib(l);
        return { ok: true };
      },
      removeFromList: async (titleId) => {
        const l = lib();
        l.watchlist = l.watchlist.filter((w) => w.titleId !== titleId);
        saveLib(l);
        return { ok: true };
      },
      reorderList: async (ids) => {
        const l = lib();
        for (const w of l.watchlist) w.sortOrder = ids.indexOf(w.titleId) >= 0 ? ids.indexOf(w.titleId) : 9999;
        saveLib(l);
        return { ok: true };
      },
      continueWatching: async () => (await withFilms(), { items: progressRows().filter((p) => !p.completed && p.positionS >= 15).filter((p, i, arr) => arr.findIndex((x) => x.titleId === p.titleId) === i).map((p) => ({ ...p, title: titleOf(p.titleId) })) }),
      titleProgress: async (titleId) => ({ items: Object.values(lib().progress).filter((p) => p.titleId === titleId) }),
      saveProgress: async ({ titleId, episodeId = null, positionS, durationS = null, completed, watchedDelta = 0 }) => {
        // Written at once when it can be: the page may be closing, or the next view about to read it.
        if (!titleOf(titleId)) await requirePlayable(titleId);
        if (profile().preferences.playback?.saveProgress === false) return { completed: false, positionS, durationS };
        const l = lib();
        const done = completed ?? !!(durationS && positionS / durationS >= 0.95);
        const ts = now();
        l.progress[progressKey(titleId, episodeId)] = { titleId, episodeId: episodeId || null, positionS, durationS, completed: done, updatedAt: ts };
        const last = [...l.history].reverse().find((h) => h.titleId === titleId && (h.episodeId || null) === (episodeId || null));
        if (last && Date.now() - Date.parse(last.updatedAt) < 30 * 60_000) {
          last.seconds += Math.round(Math.max(0, Math.min(watchedDelta, 60)));
          last.updatedAt = ts;
        } else {
          l.history.push({ id: Date.now(), titleId, episodeId: episodeId || null, watchedAt: ts, updatedAt: ts, seconds: Math.round(Math.max(0, Math.min(watchedDelta, 60))) });
          if (l.history.length > 2000) l.history.splice(0, l.history.length - 2000);
        }
        saveLib(l);
        return { completed: done, positionS, durationS, updatedAt: ts };
      },
      markWatched: async (titleId, episodeId) => {
        const t = await requirePlayable(titleId);
        const l = lib();
        const ts = now();
        const targets = t?.type === 'series' && !episodeId ? allEpisodes(t).map((e) => e.id) : [episodeId || null];
        for (const ep of targets) l.progress[progressKey(titleId, ep)] = { titleId, episodeId: ep, positionS: 0, durationS: null, completed: true, updatedAt: ts };
        l.history.push({ id: Date.now(), titleId, episodeId: episodeId || null, watchedAt: ts, updatedAt: ts, seconds: 0 });
        saveLib(l);
        return { ok: true };
      },
      unmarkWatched: async (titleId) => {
        const l = lib();
        for (const k of Object.keys(l.progress)) if (l.progress[k].titleId === titleId) delete l.progress[k];
        // "Mark as watched" leaves a zero-second history entry; undoing the mark removes it too.
        l.history = l.history.filter((h) => h.titleId !== titleId || h.seconds > 0);
        saveLib(l);
        return { ok: true };
      },
      history: async (page = 1) => {
        await withFilms();
        const items = [...lib().history].filter((h) => titleOf(h.titleId)).sort((a, b) => Date.parse(b.watchedAt) - Date.parse(a.watchedAt));
        const pageSize = 50;
        return {
          total: items.length,
          page,
          pageSize,
          items: items.slice((page - 1) * pageSize, page * pageSize).map((h) => {
            const t = titleOf(h.titleId);
            const ep = h.episodeId ? allEpisodes(t).find((e) => e.id === h.episodeId) : null;
            return { ...h, title: t, episode: ep ? { id: ep.id, seasonNumber: ep.seasonNumber, number: ep.number, name: ep.name } : null };
          }),
        };
      },
      removeHistory: async (id) => {
        const l = lib();
        l.history = l.history.filter((h) => String(h.id) !== String(id));
        saveLib(l);
        return { ok: true };
      },
      clearHistory: async () => {
        const l = lib();
        l.history = [];
        l.progress = {};
        delete l.films;
        saveLib(l);
        return { ok: true };
      },
      stats: async () => {
        if (profile().preferences?.privacy?.statsEnabled === false) return { enabled: false };
        const { computeStats } = await import('../core/stats.js');
        await withFilms();
        return computeStats(lib().history, [...titles, ...Object.keys(playedFilms()).map(playedFilm).filter(Boolean)]);
      },
    },
    collections: {
      list: async () => ({ items: lib().collections.map((c) => ({ ...c, itemCount: c.items.length, items: undefined, previews: c.items.slice(0, 4).map((i) => byId.get(i.titleId)).filter(Boolean) })) }),
      create: async ({ name, description = '' }) => {
        const l = lib();
        const c = { id: `col_${Date.now().toString(36)}`, name, description, visibility: 'private', items: [], createdAt: now(), updatedAt: now() };
        l.collections.push(c);
        saveLib(l);
        return { collection: c };
      },
      get: async (id) => {
        const c = lib().collections.find((x) => x.id === id);
        if (!c) throw new ApiError(404, 'NOT_FOUND', 'That collection no longer exists.');
        return { collection: { ...c, items: c.items.filter((i) => byId.has(i.titleId)).map((i) => ({ ...i, title: byId.get(i.titleId) })) } };
      },
      update: async (id, d) => {
        const l = lib();
        const c = l.collections.find((x) => x.id === id);
        if (!c) throw new ApiError(404, 'NOT_FOUND', 'That collection no longer exists.');
        if (d.visibility && d.visibility !== 'private') throw new ServerRequiredError('Sharing collections');
        Object.assign(c, { name: d.name ?? c.name, description: d.description === undefined ? c.description : (d.description ?? ''), updatedAt: now() });
        saveLib(l);
        return { collection: c };
      },
      remove: async (id) => {
        const l = lib();
        l.collections = l.collections.filter((x) => x.id !== id);
        saveLib(l);
        return { ok: true };
      },
      addItem: async (id, titleId) => {
        requireTitle(titleId);
        const l = lib();
        const c = l.collections.find((x) => x.id === id);
        if (!c) throw new ApiError(404, 'NOT_FOUND', 'That collection no longer exists.');
        if (!c.items.some((i) => i.titleId === titleId)) c.items.push({ titleId, addedAt: now(), position: c.items.length });
        c.updatedAt = now();
        saveLib(l);
        return { ok: true };
      },
      removeItem: async (id, titleId) => {
        const l = lib();
        const c = l.collections.find((x) => x.id === id);
        if (c) c.items = c.items.filter((i) => i.titleId !== titleId);
        saveLib(l);
        return { ok: true };
      },
      shared: notInPreview('Shared collections'),
    },
    follows: {
      list: async () => ({ items: lib().follows }),
      follow: async (type, id) => {
        const l = lib();
        if (!l.follows.some((f) => f.type === type && f.id === id)) l.follows.push({ type, id, createdAt: now() });
        saveLib(l);
        return { ok: true };
      },
      unfollow: async (type, id) => {
        const l = lib();
        l.follows = l.follows.filter((f) => !(f.type === type && f.id === id));
        saveLib(l);
        return { ok: true };
      },
    },
    reviews: new Proxy({}, { get: (_, k) => (k === 'list' ? async () => ({ items: [], summary: null, mine: null, unavailable: true }) : notInPreview('Reviews and ratings')) }),
    quality: {
      report: notInPreview('Playback quality reports'),
      summary: async () => ({ unavailable: true }),
      session: async () => null,
      error: async () => null,
    },
    velvia: {
      status: async () => ({ provider: 'local', available: true, grounded: true, model: null, preview: true }),
      chat: async (payload) => {
        const { respond } = await import('../core/velvia-engine.js');
        // The engine honours options.useHistory and the profile's privacy preference
        // (signals().useHistory), and skips completed films using progress.
        // Films of the full catalogue stay out: its data may not be used for AI features.
        const own = signals();
        return respond(titles, payload, { ...own, progress: own.progress.filter((p) => byId.has(p.titleId)) });
      },
    },
    // The full catalogue, through the catalog service once one is set up (docs/CATALOG_SERVICE.md).
    // Loaded on first use: the front page does not need it.
    tmdb: {
      ...Object.fromEntries(['status', 'genres', 'browse', 'search', 'details', 'season'].map((name) => [name, async (...args) => (await import('./remote-catalog.js')).remoteCatalog[name](...args)])),
      trending: notInPreview('Explore'),
      popular: notInPreview('Explore'),
      topRated: notInPreview('Explore'),
      discover: notInPreview('Explore'),
    },
    creators: new Proxy({}, { get: () => notInPreview('Creator submissions') }),
    uploads: new Proxy({}, { get: () => notInPreview('Uploads') }),
    notifications: {
      list: notInPreview('Notifications'),
      unreadCount: async () => ({ unread: 0 }),
      read: notInPreview('Notifications'),
      readAll: notInPreview('Notifications'),
      remove: notInPreview('Notifications'),
      prefs: notInPreview('Notification preferences'),
      setPrefs: notInPreview('Notification preferences'),
    },
    parties: new Proxy({}, { get: () => notInPreview('Watch parties') }),
  };
  return backend;
}
