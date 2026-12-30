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
  const newer = titles
    .filter((t) => !known.has(t.id) && Date.parse(t.addedAt) > since)
    .sort((a, b) => Date.parse(b.addedAt) - Date.parse(a.addedAt))
    .map((title) => ({ title }));

  const personal = live.get('recommended') || [];
  const personalIds = new Set(personal.map((i) => i.title.id));
  const liveTrending = live.get('trending-movies') || [];

  const items = {
    selects: inSection('selects'),
    recent: [...newer, ...pick((e) => e.recentlyAdded)],
    'trending-movies': liveTrending.length >= MIN_LIVE_TRENDING ? liveTrending : inSection('trending-movies'),
    'popular-tv': inSection('popular-tv'),
    'popular-movies': inSection('popular-movies'),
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
