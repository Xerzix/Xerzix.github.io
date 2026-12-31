// Movies and TV Shows over the full catalogue: lists, genres, years, sorting, search and
// scrolling through every page, with Lumina's own titles joined in. browse.js opens it when the
// full catalogue is available and keeps the original pages for when it is not.
import { h, debounce, newUid } from '../core/dom.js';
import { api } from '../api/client.js';
import { plural } from '../core/format.js';
import { createFeed, findGenre, genreNames } from '../core/catalog-feed.js';
import { CLASSIC_BEFORE, COUNTED_UP_TO } from '../core/tmdb-catalog.js';
import { normalize } from '../core/text.js';
import { isLimitedProfile, ownTitles } from '../core/full-catalog.js';
import { allSources, episodesOf, sourceOf } from '../core/free-sources.js';
import { publicDomainThrough } from '../core/public-domain.js';
import { session } from '../core/session.js';
import { feedGrid } from '../ui/feed-grid.js';
import { canStream } from '../ui/card.js';
import { icon } from '../ui/icons.js';
import { button, emptyState, linkButton } from '../ui/components.js';
import { chipGroup, sortSelect } from './browse.js';

const LISTS = {
  movie: [['popular', 'Popular'], ['ready', 'Ready to watch'], ['top-rated', 'Top rated'], ['new', 'New releases'], ['upcoming', 'Upcoming'], ['classics', 'Classics']],
  tv: [['popular', 'Popular'], ['ready', 'Ready to watch'], ['top-rated', 'Top rated'], ['airing', 'Airing now'], ['new', 'New series'], ['classics', 'Classics']],
};
const SORTS = [
  { value: 'popular', label: 'Popularity' },
  { value: 'newest', label: 'Newest' },
  { value: 'oldest', label: 'Oldest' },
  { value: 'rating', label: 'Highest rated' },
];
const THIS_DECADE = Math.floor(new Date().getFullYear() / 10) * 10;
const YEARS = [
  { value: '', label: 'Any year' },
  ...Array.from({ length: (THIS_DECADE - 1950) / 10 + 1 }, (_, i) => THIS_DECADE - i * 10).map((y) => ({ value: `${y}-${y + 9}`, label: `${y}s` })),
  { value: '1870-1949', label: 'Before 1950' },
];
/** Titles read one by one for a page of "Ready to watch". */
const READY_PAGE = 20;
const num = (n) => n.toLocaleString('en-US');

// Where the visitor was, so Back returns to the same titles. Keyed by history entry.
const visits = new Map();
const KEEP_VISITS = 6;

/** Whether one of Lumina's own titles belongs in a list with these filters. */
export function ownBelongs(t, { genre, from, to, q }) {
  if (genre && !genreNames(genre).some((n) => (t.genres || []).some((g) => normalize(g) === normalize(n))) && !(t.genres || []).some((g) => normalize(g) === normalize(genre))) return false;
  if (from && !(t.year >= from)) return false;
  if (to && !(t.year <= to)) return false;
  if (q && ![t.title, t.originalTitle].some((name) => normalize(name).includes(normalize(q)))) return false;
  return true;
}

export default async function fullBrowse(ctx, { type }) {
  const tv = type === 'tv';
  const name = tv ? 'TV Shows' : 'Movies';
  const base = tv ? '/tv' : '/movies';
  const limited = isLimitedProfile();
  const noun = tv ? ['series', 'series'] : ['film', 'films'];
  ctx.setTitle(name);

  const [own, genres] = await Promise.all([ownTitles(tv ? 'series' : 'movie'), api.tmdb.genres({ signal: ctx.signal }).then((g) => g[type] || []).catch(() => [])]);
  const pick = (key, options, fallback) => (options.includes(ctx.query.get(key)) ? ctx.query.get(key) : fallback);
  const state = {
    list: pick('list', LISTS[type].map(([v]) => v), 'popular'),
    sort: pick('sort', SORTS.map((s) => s.value), 'popular'),
    years: pick('years', YEARS.map((y) => y.value), ''),
    genre: findGenre(genres, ctx.query.get('genre') || '')?.name || '',
    q: (ctx.query.get('q') || '').trim().slice(0, 100),
    page: Math.min(Math.max(parseInt(ctx.query.get('page'), 10) || 1, 1), 500),
  };

  const syncUrl = () => {
    const qs = new URLSearchParams();
    if (state.q) qs.set('q', state.q);
    else {
      if (state.list !== 'popular') qs.set('list', state.list);
      if (state.sort !== 'popular') qs.set('sort', state.sort);
      if (state.years) qs.set('years', state.years);
    }
    if (state.genre) qs.set('genre', state.genre);
    if (state.page > 1) qs.set('page', String(state.page));
    const target = `#${base}${qs.size ? `?${qs}` : ''}`;
    if (location.hash !== target) history.replaceState({ ...(history.state || {}) }, '', target);
  };

  function newFeed() {
    const [from, to] = state.years ? state.years.split('-').map(Number) : [];
    const genre = findGenre(genres, state.genre);
    // With an age limit, pages arrive with the unsuitable titles taken out: fetch until a row fills.
    const inOrder = { startPage: state.page, match: own.match, atLeast: limited ? 12 : 1 };
    if (state.q) {
      const filters = { genre: genre?.name, q: state.q };
      const feed = createFeed({
        ...inOrder,
        fetchPage: (page) => api.tmdb.search({ q: state.q, type, page }),
        own: state.page === 1 ? own.titles.filter((t) => ownBelongs(t, filters)) : [],
        accept: genre ? (item) => item.genres.includes(genre.name) : null,
        ...(genre ? { atLeast: 12 } : {}),
      });
      return feed;
    }
    if (state.list === 'ready') return readyFeed({ genre, from, to, inOrder });
    // Lumina's own titles lead Popular, sit in date order, and otherwise appear where they rank.
    const whole = state.list === 'popular' && state.page === 1;
    const place = !whole || state.sort === 'rating' ? 'found' : state.sort === 'popular' ? 'first' : state.sort;
    return createFeed({
      ...inOrder,
      place,
      fetchPage: (page) => api.tmdb.browse(type, { list: state.list, genre: genre?.id, sort: state.sort, from, to, page }),
      own: whole ? own.titles.filter((t) => ownBelongs(t, { genre: genre?.name, from, to })) : [],
    });
  }

  /** Only what can be played: Lumina's own videos, and titles with a verified source. */
  function readyFeed({ genre, from, to, inOrder }) {
    const filters = { genre: genre?.name, from, to };
    const playable = own.titles.filter((t) => canStream(t) && ownBelongs(t, filters));
    // The catalogue can list films by age, which finds the old ones. Newer films and series are
    // free for other reasons, so they are read one by one, a page at a time.
    const newer = allSources(type).filter((s) => (tv || s.year > publicDomainThrough()) && (!from || tv || s.year >= from) && (!to || tv || s.year <= to));
    if (state.sort === 'newest') newer.sort((a, b) => b.year - a.year);
    if (state.sort === 'oldest') newer.sort((a, b) => a.year - b.year);
    const pages = Array.from({ length: Math.ceil(newer.length / READY_PAGE) }, (_, i) => newer.slice(i * READY_PAGE, (i + 1) * READY_PAGE));
    const last = ['oldest', 'rating'].includes(state.sort); // after the old films, or before them
    const old = (page) => (tv || !allSources(type).length ? { page, totalPages: 0, totalResults: 0, items: [] } : api.tmdb.browse('movie', { list: 'ready', genre: genre?.id, sort: state.sort, from, to, page }));
    const oneByOne = async (i) => (await Promise.all((pages[i] || []).map((s) => api.tmdb.details(type, s.tmdbId).catch(() => null)))).filter((t) => t && ownBelongs(t, filters));
    let oldPages = null;
    return createFeed({
      ...inOrder,
      place: state.page > 1 ? 'skip' : ['newest', 'oldest'].includes(state.sort) ? state.sort : 'first',
      own: state.page > 1 ? [] : playable,
      accept: (item) => !!sourceOf(item),
      atLeast: 12,
      maxPages: 8,
      fetchPage: async (page) => {
        const first = last ? 0 : pages.length;
        oldPages ??= page === first + 1 ? null : (await old(1)).totalPages;
        const isOld = page > first && (oldPages === null || page <= first + oldPages);
        const data = isOld ? await old(page - first) : null;
        oldPages ??= data.totalPages;
        const items = data?.items.length ? data.items : await oneByOne(last ? page - oldPages - 1 : page - 1);
        return { page, totalPages: Math.max(1, oldPages + pages.length), totalResults: allSources(type).length + playable.length, items };
      },
    });
  }

  const sub = h('p', { class: 'lm-disc-head__sub' });
  const describe = (feed) => {
    if (limited && !state.q) {
      sub.textContent = `${name} rated for ${session.profile.name}.`;
      return;
    }
    if (state.q) {
      sub.textContent = `Search results for “${state.q}”${state.genre ? ` in ${state.genre}` : ''}.`;
      return;
    }
    if (state.list === 'ready') {
      const all = allSources(type).length + own.titles.filter(canStream).length;
      if (tv) sub.textContent = `${plural(all, 'series', 'series')} with ${num(allSources('tv').reduce((n, s) => n + episodesOf(s).length, 0))} episodes you can play now, free.`;
      else sub.textContent = state.genre || state.years ? 'Films you can play now, free, that match your filters.' : `${num(all)} films you can play now, free.`;
      return;
    }
    const total = Math.max(feed.totalResults, feed.items.length);
    const kind = total > COUNTED_UP_TO ? `More than ${num(COUNTED_UP_TO)} ${noun[1]}` : plural(total, noun[0], noun[1]).replace(/^\d+/, num(total));
    sub.textContent = feed.totalResults > feed.reachable
      ? `${kind}${state.genre ? ` in ${state.genre}` : ''}. Scroll through the first ${num(feed.reachable)}, or choose a genre or decade to reach the rest.`
      : `${kind}${state.genre ? ` in ${state.genre}` : ''} to browse.`;
  };

  // ── Results ──
  const slot = h('div');
  // Another profile must never get back to this one's titles.
  const key = history.state?.key && `${session.profile?.id || ''}|${history.state.key}`;
  let running = null;
  function show(feed) {
    running?.abort();
    running = new AbortController();
    if (key) {
      visits.delete(key);
      visits.set(key, { url: location.hash, feed });
      for (const old of [...visits.keys()].slice(0, -KEEP_VISITS)) visits.delete(old);
    }
    slot.replaceChildren(feedGrid({
      feed,
      noun,
      signal: running.signal,
      onLoaded: describe,
      onPage: (page) => {
        state.page = page;
        restart();
        slot.scrollIntoView({ block: 'start' });
      },
      empty: () => emptyState({
        title: state.q ? `Nothing matches “${state.q}”` : `No ${name.toLowerCase()} match these filters`,
        message: state.q ? 'Check the spelling, or try the original title.' : 'Try another genre or decade.',
        actions: [button('Clear filters', { variant: 'primary', onClick: clear })],
      }),
    }).el);
  }
  ctx.onDestroy(() => running?.abort());
  const restart = () => {
    syncUrl();
    show(newFeed());
  };
  /** A changed filter starts again from the first page. */
  const change = (patch) => {
    Object.assign(state, patch, { page: 1 });
    paintTools();
    restart();
  };
  function clear() {
    input.value = '';
    change({ list: 'popular', sort: 'popular', years: '', genre: '', q: '' });
  }

  // ── Filters ──
  const id = newUid('find');
  const input = h('input', { id, class: 'lm-srch__input', type: 'search', value: state.q, placeholder: tv ? 'Search TV shows…' : 'Search movies…', autocomplete: 'off', spellcheck: 'false', enterkeyhint: 'search', maxlength: 100 });
  const search = h('form', { class: 'lm-srch__box lm-feed-search', role: 'search' }, h('label', { class: 'visually-hidden', for: id }, tv ? 'Search TV shows' : 'Search movies'), icon('search', { className: 'lm-srch__icon' }), input);
  const apply = () => {
    const q = input.value.trim();
    if (q !== state.q) change({ q });
  };
  const live = debounce(apply, 400);
  input.addEventListener('input', () => { if (input.value.trim().length !== 1) live(); });
  search.addEventListener('submit', (e) => {
    e.preventDefault();
    live.cancel?.();
    apply();
  });
  ctx.onDestroy(() => live.cancel?.());

  const tools = h('div', { class: 'lm-feed-tools' });
  const genreRow = h('div', { class: 'lm-disc-toolbar' });
  function paintTools() {
    // Search has its own order (best match first), so lists, years and sorting step aside.
    const lists = h('div', { class: 'lm-chip-scroll', role: 'group', 'aria-label': 'Lists' }, ...LISTS[type].map(([value, label]) => h('button', {
      type: 'button', class: 'lm-chip', 'data-list': value, 'aria-pressed': String(value === state.list), onClick: () => change({ list: value, sort: 'popular', years: value === 'classics' && state.years && Number(state.years.slice(0, 4)) >= CLASSIC_BEFORE ? '' : state.years }),
    }, label)));
    tools.replaceChildren(...[
      state.q ? null : lists,
      state.q ? null : sortSelect({ label: 'Years', options: YEARS, value: state.years, onChange: (years) => change({ years }) }),
      state.q ? null : sortSelect({ options: state.list === 'top-rated' ? [{ value: 'popular', label: 'Highest rated' }, ...SORTS.filter((s) => ['newest', 'oldest'].includes(s.value))] : SORTS, value: state.sort, onChange: (sort) => change({ sort }) }),
    ].filter(Boolean));
    genreRow.replaceChildren(genres.length
      ? chipGroup({ label: `Filter ${name.toLowerCase()} by genre`, options: genres.map((g) => ({ value: g.name, label: g.name })), selected: state.genre ? [state.genre] : [], onChange: ([genre = '']) => change({ genre }) })
      : h('span'));
  }
  paintTools();

  const saved = history.state?.scroll > 0 && key ? visits.get(key) : null;
  if (saved && saved.url === location.hash) show(saved.feed);
  else show(newFeed());

  return h('div', { class: 'lm-page lm-container lm-disc' },
    h('header', { class: 'lm-page-header lm-disc-head' },
      h('div', null, h('p', { class: 'lm-eyebrow' }, 'Browse'), h('h1', { class: 'lm-h1' }, name), sub),
      h('div', { class: 'lm-cluster lm-feed-head' }, search, linkButton(tv ? 'Movies' : 'TV Shows', tv ? '#/movies' : '#/tv', { variant: 'ghost', size: 'sm', icon: tv ? 'film' : 'tv' }))),
    tools,
    genreRow,
    slot);
}
