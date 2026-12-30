// Whether the full catalogue is there for this visitor, and Lumina's own titles to join it with.
import { api } from '../api/client.js';
import { session } from './session.js';
import { ownMatcher } from './catalog-feed.js';

/**
 * True when the Movies, TV Shows and Search pages can show the full catalogue. Never for a kids
 * or maturity-limited profile: its lists carry no age rating, so nothing could be held back.
 */
export async function hasFullCatalog() {
  if (session.profile?.isKids || (session.profile?.maxAge ?? null) !== null) return false;
  try {
    return !!(await api.tmdb.status()).configured;
  } catch {
    return false;
  }
}

const KEEP_MS = 5 * 60_000;
const loaded = new Map();

/** Every Lumina title of one type ('movie' | 'series'), editor's order first: { titles, match }. */
export function ownTitles(type) {
  const key = `${session.profile?.id || ''}|${type}`;
  const hit = loaded.get(key);
  if (hit && hit.until > Date.now()) return hit.value;
  const value = (async () => {
    const page = (n) => api.catalog.titles({ type, sort: 'relevance', page: n, pageSize: 100 });
    const first = await page(1);
    const titles = [...first.items];
    for (let n = 2; titles.length < first.total; n++) {
      const { items } = await page(n);
      if (!items.length) break;
      titles.push(...items);
    }
    return { titles, match: ownMatcher(titles) };
  })();
  loaded.set(key, { value, until: Date.now() + KEEP_MS });
  value.catch(() => loaded.delete(key));
  return value;
}

/** The filters the full catalogue knows. With any other one set, only Lumina's titles can answer. */
const SHARED_FILTERS = new Set(['type', 'genres', 'yearFrom', 'yearTo']);
export const canSearchFull = (filters) => Object.keys(filters).every((k) => SHARED_FILTERS.has(k));
