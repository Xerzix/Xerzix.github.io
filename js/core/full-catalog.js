// Whether the full catalogue is there for this visitor, and Lumina's own titles to join it with.
import { api } from '../api/client.js';
import { session } from './session.js';
import { ownMatcher } from './catalog-feed.js';
import { loadSources } from './free-sources.js';
import { parseCatalogId } from './catalog-title.js';

/** A kids profile, or any profile with a maturity limit. */
export const isLimitedProfile = () => !!session.profile?.isKids || (session.profile?.maxAge ?? null) !== null;

/**
 * True when the Movies, TV Shows and Search pages can show the full catalogue. For a kids or
 * maturity-limited profile only the server can hold titles back (server/services/catalog-guard.js),
 * so without it such a profile keeps to Lumina's own titles.
 */
export async function hasFullCatalog() {
  if (isLimitedProfile() && !session.isServer) return false;
  try {
    const [{ configured }] = await Promise.all([api.tmdb.status(), session.isServer ? null : loadSources()]);
    return !!configured;
  } catch {
    return false;
  }
}

const KEEP_MS = 5 * 60_000;
const loaded = new Map();

/**
 * Every Lumina title of one type ('movie' | 'series'), editor's order first: { titles, match }.
 * A synced title of the snapshot (data/catalog.json) is listed by the catalogue under its
 * catalogue id ("catalog-movie-550"): it is not one of Lumina's own and must not match itself,
 * or its catalogue page would redirect to /title/catalog-… and back.
 */
export function ownTitles(type) {
  const key = `${session.profile?.id || ''}|${type}`;
  const hit = loaded.get(key);
  if (hit && hit.until > Date.now()) return hit.value;
  const value = (async () => {
    const page = (n) => api.catalog.titles({ type, sort: 'relevance', page: n, pageSize: 100 });
    const first = await page(1);
    const own = (t) => !parseCatalogId(t.id);
    const titles = first.items.filter(own);
    for (let n = 2, got = first.items.length; got < first.total; n++) {
      const { items } = await page(n);
      if (!items.length) break;
      got += items.length;
      titles.push(...items.filter(own));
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
