// The part of the Search page that looks through the full catalogue. Lumina's own matches are
// listed above it, so they are left out here.
import { h, newUid } from '../core/dom.js';
import { api } from '../api/client.js';
import { alternate, createFeed, findGenre } from '../core/catalog-feed.js';
import { canSearchFull, isLimitedProfile, ownTitles } from '../core/full-catalog.js';
import { feedGrid } from '../ui/feed-grid.js';
import { emptyState, linkButton, sectionHead } from '../ui/components.js';

const SORT = { newest: 'newest', oldest: 'oldest', rating: 'rating' };

/** → a section, or null when the filters are ones only Lumina's own titles can answer. */
export async function fullResults({ q, filters, sort, found, signal }) {
  if (!canSearchFull(filters)) return null;
  const { type, genres: wanted = [], yearFrom: from, yearTo: to } = filters;
  const [films, shows, known] = await Promise.all([ownTitles('movie'), ownTitles('series'), api.tmdb.genres()]);
  const match = (item) => (item.type === 'tv' ? shows : films).match(item);
  const kinds = type ? [type === 'series' ? 'tv' : 'movie'] : ['movie', 'tv'];

  let fetchPage;
  let accept = null;
  if (q) {
    // Search itself takes only words: years and genres are checked on the results.
    const names = new Set(wanted.flatMap((g) => kinds.map((k) => findGenre(known[k], g)?.name)).filter(Boolean));
    fetchPage = (page) => api.tmdb.search({ q: q.slice(0, 100), type: type ? kinds[0] : 'multi', page });
    if (wanted.length || from || to) {
      accept = (item) => (!wanted.length || item.genres.some((g) => names.has(g))) && (!from || item.year >= from) && (!to || (item.year && item.year <= to));
    }
  } else {
    // Without words this is browsing, one list per kind (and per genre: any of them counts).
    const lists = kinds.flatMap((k) => (wanted.length ? wanted.map((g) => [k, findGenre(known[k], g)?.id]).filter(([, id]) => id) : [[k, undefined]]));
    if (!lists.length) return null;
    fetchPage = async (page) => (await Promise.all(lists.map(([k, genre]) => api.tmdb.browse(k, { genre, from, to, sort: SORT[sort] || 'popular', page })))).reduce(alternate);
  }

  const feed = createFeed({ fetchPage, match, accept, place: 'skip', atLeast: accept || isLimitedProfile() ? 12 : 1 });
  const id = newUid('beyond');
  return h('section', { class: 'lm-srch__more', 'aria-labelledby': id },
    sectionHead(found ? 'More titles' : 'Titles', { id, subtitle: 'Titles marked “Watch now” can be played. The others are listed for information.' }),
    feedGrid({
      feed,
      signal,
      empty: () => (found ? h('p', { class: 'lm-muted' }, 'Everything that matches is shown above.') : emptyState({
        title: q ? `No results for “${q}”` : 'No titles match these filters',
        message: 'Check the spelling, try the original title, or remove a filter.',
        actions: [linkButton('Browse movies', '#/movies', { variant: 'primary' }), linkButton('Browse TV shows', '#/tv', { variant: 'ghost' })],
      })),
    }).el);
}
