// Joins Lumina's own titles (data/library.json, or the server's catalog) with the full
// catalogue, page by page. A title that is in both appears once, as Lumina's own entry, so its
// page, artwork and video stay the ones you set up. Pure logic; no DOM.
import { normalize } from './text.js';

/** Lumina keeps apart what the full catalogue's TV genres combine. */
const COMBINED = { 'Action & Adventure': ['Action', 'Adventure'], 'Sci-Fi & Fantasy': ['Science Fiction', 'Fantasy'], 'War & Politics': ['War', 'Politics'] };
export const genreNames = (name) => COMBINED[name] || [name];

/** The catalogue genre for a Lumina genre name ("Action" is "Action & Adventure" for TV). */
export function findGenre(genres, name) {
  const wanted = normalize(name);
  return genres.find((g) => normalize(g.name) === wanted) || genres.find((g) => genreNames(g.name).some((n) => normalize(n) === wanted)) || null;
}

const kindOf = (t) => (t.type === 'tv' || t.type === 'series' ? 'tv' : 'movie');
const imageFile = (url) => /\/t\/p\/\w+(\/[^/?]+)$/.exec(url || '')?.[1] || null;
export const itemKey = (item) => `${item.type}:${item.id}`;

/**
 * Finds Lumina's own entry for a catalogue item of the same kind: by its catalogue number when
 * the entry has one, otherwise by the same artwork file or the same title within a year.
 */
export function ownMatcher(titles) {
  const byNumber = new Map();
  const byImage = new Map();
  const byName = new Map();
  for (const t of titles) {
    // A number is certain. Names are not: two films of one year can share a title.
    if (t.tmdbId) {
      byNumber.set(`${kindOf(t)}:${t.tmdbId}`, t);
      continue;
    }
    for (const url of [t.poster, t.backdrop]) {
      const file = imageFile(url);
      if (file) byImage.set(`${kindOf(t)}${file}`, t);
    }
    for (const name of new Set([t.title, t.originalTitle].filter(Boolean).map(normalize))) {
      const key = `${kindOf(t)}|${name}`;
      byName.set(key, [...(byName.get(key) || []), t]);
    }
  }
  return (item) => {
    const kind = kindOf(item);
    if (byNumber.has(`${kind}:${item.id}`)) return byNumber.get(`${kind}:${item.id}`);
    for (const image of [item.poster, item.backdrop]) {
      const found = byImage.get(`${kind}${imageFile(image?.src)}`);
      if (found) return found;
    }
    for (const name of [item.title, item.originalTitle]) {
      const found = name && item.year && (byName.get(`${kind}|${normalize(name)}`) || []).find((t) => t.year && Math.abs(t.year - item.year) <= 1);
      if (found) return found;
    }
    return null;
  };
}

/** Titles on one catalogue page. */
const PAGE = 20;
const dateOf = (t) => t.releaseDate || (t.year ? `${t.year}-01-01` : '');

/**
 * → { next(), items, page, totalPages, total, done, own() }
 * `next()` resolves to the entries it added: { own: title } or { item }.
 *
 * @param {object} o
 *   fetchPage(page)  → { page, totalPages, totalResults, items }
 *   own              Lumina's titles that belong in this list, in the order to show them
 *   match            from ownMatcher(), over every own title
 *   place            'first'   own titles lead, then the rest
 *                    'newest' | 'oldest'   own titles are sorted in by date
 *                    'found'   an own title appears where the catalogue has it
 *                    'skip'    own titles are left out (they are shown elsewhere on the page)
 *   accept(item)     extra filter for things the catalogue cannot filter by itself
 *   startPage        where to begin (page navigation)
 *   atLeast, maxPages   with `accept`, keep fetching until this many titles or pages
 */
export function createFeed({ fetchPage, own = [], match = () => null, place = 'first', accept = null, startPage = 1, atLeast = 1, maxPages = 5 }) {
  const seen = new Set();
  const waiting = place === 'first' || place === 'newest' || place === 'oldest' ? [...own] : [];
  if (place === 'newest') waiting.sort((a, b) => dateOf(b).localeCompare(dateOf(a)));
  if (place === 'oldest') waiting.sort((a, b) => dateOf(a).localeCompare(dateOf(b)));
  const feed = { items: [], filtered: !!accept, firstPage: startPage, page: startPage - 1, totalPages: startPage, totalResults: 0, reach: null, started: false, done: false };

  const emit = (list, entry, key) => {
    if (seen.has(key)) return;
    seen.add(key);
    list.push(entry);
  };
  const emitOwn = (list, t) => emit(list, { own: t }, `own:${t.id}`);

  /** Own titles that lead the list. They are there at once, whatever the network does. */
  feed.lead = () => {
    const added = [];
    if (place === 'first') while (waiting.length) emitOwn(added, waiting.shift());
    feed.items.push(...added);
    return added;
  };

  feed.next = async () => {
    const added = feed.lead();
    const before = added.length;
    for (let i = 0; i < maxPages && !feed.done; i++) {
      const data = await fetchPage(feed.page + 1);
      feed.page += 1;
      feed.started = true;
      feed.totalPages = data.totalPages;
      feed.totalResults = data.totalResults;
      feed.filtered ||= !!data.filtered;
      feed.reach = data.reach ?? null;
      const fresh = [];
      for (const item of data.items) {
        if (accept && !accept(item)) continue;
        if (seen.has(itemKey(item))) continue;
        while (waiting.length && dateOf(item) && (place === 'newest' ? dateOf(waiting[0]) >= dateOf(item) : dateOf(waiting[0]) <= dateOf(item))) emitOwn(fresh, waiting.shift());
        const mine = match(item);
        if (!mine) emit(fresh, { item }, itemKey(item));
        else if (place !== 'skip') emitOwn(fresh, mine);
      }
      feed.done = feed.page >= feed.totalPages;
      if (feed.done) while (waiting.length) emitOwn(fresh, waiting.shift());
      added.push(...fresh);
      feed.items.push(...fresh);
      if (added.length - before >= atLeast) break;
    }
    return added;
  };

  /** How many catalogue titles this list can reach (the provider stops at page 500). */
  Object.defineProperty(feed, 'reachable', { get: () => feed.reach ?? Math.min(feed.totalResults, feed.totalPages * PAGE) });
  return feed;
}

/** Shows two typed lists as one, alternating between them. */
export function alternate(a, b) {
  const items = [];
  for (let i = 0; i < Math.max(a.items.length, b.items.length); i++) items.push(...[a.items[i], b.items[i]].filter(Boolean));
  const reach = (x) => x.reach ?? Math.min(x.totalResults, x.totalPages * PAGE);
  return { page: Math.max(a.page, b.page), totalPages: Math.max(a.totalPages, b.totalPages), totalResults: a.totalResults + b.totalResults, filtered: a.filtered || b.filtered, reach: reach(a) + reach(b), items };
}
