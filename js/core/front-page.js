// Composes the Lumina front page: the featured banner and a fixed order of rows. Which titles
// go where comes from data/library.json; the viewer's own progress and taste replace the
// starter content of "Continue Watching" and "Recommended for You" as soon as there is any.
// Shared by the server (/api/home) and static hosting. The wider set of themed rows built by
// composeHome() is still what Discover shows.
import { composeHome } from './home-rows.js';

const ROW_LENGTH = 20;
const MIN_LIVE_TRENDING = 8;

/** Row ids and names in front-page order (Settings → Privacy & data lists them too). */
export const FRONT_PAGE_ROWS = [
  { id: 'selects', title: 'Lumina Selects', subtitle: 'Hand-picked by the Lumina team' },
  { id: 'recent', title: 'Recently Added', href: '#/recently-added' },
  { id: 'new-releases', title: 'New Releases', href: '#/new' },
  { id: 'trending-movies', title: 'Trending Movies', href: '#/trending' },
  { id: 'popular-tv', title: 'Popular TV Shows', href: '#/tv' },
  { id: 'popular-movies', title: 'Popular Movies', href: '#/movies' },
  { id: 'continue', title: 'Continue Watching', variant: 'landscape' },
  { id: 'recommended', title: 'Recommended for You', href: '#/discover' },
];

/**
 * @param {object[]} titles   summaries the profile may see (library titles included)
 * @param {object} signals    see composeHome()
 * @param {object} library    parsed data/library.json
 */
export function composeFrontPage(titles, signals, library) {
  const base = composeHome(titles, signals);
  const entries = library?.titles || [];
  if (!entries.length) return base;

  const live = new Map(base.rows.map((r) => [r.id, r.items]));
  const byId = new Map(titles.map((t) => [t.id, t]));
  const pick = (test) => entries.filter((e) => byId.has(e.id) && test(e)).map((e) => ({ title: byId.get(e.id) }));
  const inSection = (id) => pick((e) => (e.sections || []).includes(id));

  // Anything published after the library itself is a newer arrival, so it leads.
  const known = new Set(entries.map((e) => e.id));
  const since = Date.parse(library.addedAt || '') || Infinity;
  // Synced catalogue titles (data/catalog.json, written by scripts/sync-catalog.mjs): they are
  // not in library.json, so they fill the rows the front page is for — trending, new releases
  // and recent arrivals — by the lists they were on when they were synced. A snapshot entry is
  // a summary with "catalog" and "lists" at its top level; a catalogue detail has them on "item".
  const metaOf = (t) => (t.item?.catalog ? t.item : t);
  const isSynced = (t) => !known.has(t.id) && (t.catalog === true || t.item?.catalog === true);
  const listsOf = (t) => metaOf(t).lists || [];
  const synced = titles.filter(isSynced);
  const newer = [
    ...titles.filter((t) => !known.has(t.id) && Date.parse(t.addedAt) > since).sort((a, b) => Date.parse(b.addedAt) - Date.parse(a.addedAt)),
    ...synced.filter((t) => Date.parse(t.addedAt) > since),
  ].map((title) => ({ title }));
  const syncedTrending = synced
    .filter((t) => listsOf(t).includes('trending'))
    .sort((a, b) => ((metaOf(b).hot ?? 0) - (metaOf(a).hot ?? 0)) || Date.parse(b.addedAt || 0) - Date.parse(a.addedAt || 0))
    .map((title) => ({ title }));
  const syncedNew = synced
    .filter((t) => listsOf(t).includes('new-releases') || listsOf(t).includes('now-playing') || listsOf(t).includes('airing-today'))
    .sort((a, b) => Date.parse(b.releaseDate || 0) - Date.parse(a.releaseDate || 0))
    .map((title) => ({ title }));
  const syncedPopular = (type) => synced.filter((t) => t.type === type && (listsOf(t).includes('popular') || listsOf(t).includes('top-rated'))).map((title) => ({ title }));
  // The newest releases the sync brought in, by release date: omitted while there are none.
  const YEAR = 365 * 86_400_000;
  const now = Date.now();
  const newReleases = synced
    .filter((t) => t.releaseDate && now - Date.parse(t.releaseDate) <= YEAR && Date.parse(t.releaseDate) <= now)
    .sort((a, b) => Date.parse(b.releaseDate) - Date.parse(a.releaseDate))
    .map((title) => ({ title }));
  const noDup = (list, seen) => list.filter((i) => (seen.has(i.title.id) ? false : seen.add(i.title.id)));

  const personal = live.get('recommended') || [];
  const personalIds = new Set(personal.map((i) => i.title.id));
  const liveTrending = live.get('trending-movies') || [];
  const seenTrending = new Set();
  const trendingMovies = [...(liveTrending.length >= MIN_LIVE_TRENDING ? liveTrending : inSection('trending-movies')), ...syncedTrending.filter((i) => i.title.type === 'movie')];
  const seenRecent = new Set();
  const recent = noDup([...newer, ...pick((e) => e.recentlyAdded)], seenRecent);

  const items = {
    selects: inSection('selects'),
    recent,
    'new-releases': newReleases,
    'trending-movies': noDup(trendingMovies, seenTrending),
    'popular-tv': noDup([...syncedNew.filter((i) => i.title.type === 'series'), ...syncedPopular('series'), ...inSection('popular-tv')], new Set()),
    'popular-movies': noDup([...syncedPopular('movie'), ...inSection('popular-movies')], new Set()),
    continue: live.get('continue') || starterProgress(entries, byId),
    recommended: [...personal, ...inSection('recommended').filter((i) => !personalIds.has(i.title.id))],
  };

  const featured = pick((e) => e.featured).map((i) => i.title);
  return {
    featured: featured.length ? featured.slice(0, 8) : base.featured,
    rows: FRONT_PAGE_ROWS
      .map((r) => ({ ...r, items: (items[r.id] || []).slice(0, ROW_LENGTH), ...(r.id === 'trending-movies' ? { curated: items[r.id] !== liveTrending } : {}) }))
      .filter((r) => r.items.length),
  };
}

/** Sample "Continue Watching" cards for a viewer who has not started anything yet. */
function starterProgress(entries, byId) {
  return entries.filter((e) => e.sampleProgress && byId.has(e.id)).map((e) => {
    const { percent, season, episode } = e.sampleProgress;
    const title = byId.get(e.id);
    const durationS = title.runtimeMin ? title.runtimeMin * 60 : null;
    return {
      title,
      progress: percent / 100,
      ...(season ? { episode: { seasonNumber: season, number: episode, name: `Episode ${episode}` } } : {}),
      ...(durationS ? { durationS, positionS: Math.round((durationS * percent) / 100) } : {}),
    };
  });
}
