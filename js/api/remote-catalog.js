// Static hosting only: the full catalogue through the catalog service (workers/catalog), which
// holds the credential. Its address is in data/catalog-service.json; until one is filled in, the
// site shows the titles in data/library.json as before.
import { ApiError } from './client.js';
import { TmdbCatalog } from '../core/tmdb-catalog.js';

const MAX_AT_ONCE = 4;
const CACHED_PAGES = 200;
const LONGEST_WAIT = 15;

const wait = (seconds) => new Promise((r) => setTimeout(r, seconds * 1000));

/** Runs at most `max` jobs at once; the rest wait their turn. */
export function limiter(max) {
  const queue = [];
  let running = 0;
  const next = () => {
    if (running >= max || !queue.length) return;
    running++;
    const { job, resolve, reject } = queue.shift();
    job().then(resolve, reject).finally(() => {
      running--;
      next();
    });
  };
  return (job) => new Promise((resolve, reject) => {
    queue.push({ job, resolve, reject });
    next();
  });
}

/** A catalogue that asks `service` for everything. */
export function createRemoteCatalog(service, { fetchImpl = (...a) => fetch(...a), sleep = wait } = {}) {
  const base = service.replace(/\/+$/, '');
  const run = limiter(MAX_AT_ONCE);
  let pause = null; // everyone waits when the service asks us to slow down

  async function ask(url) {
    await pause;
    let res;
    try {
      res = await fetchImpl(url, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(20_000) });
    } catch {
      throw new ApiError(0, 'NETWORK', 'We could not reach Lumina. Check your connection and try again.');
    }
    const data = await res.json().catch(() => null);
    if (res.ok && data) return data;
    const e = data?.error || {};
    throw new ApiError(res.status, e.code || 'HTTP_ERROR', e.message || 'Something went wrong.', { retryAfter: Number(res.headers.get('Retry-After')) || null });
  }

  const request = (path, params = {}) => run(async () => {
    const url = `${base}${path}?${new URLSearchParams(Object.entries(params).filter(([, v]) => v !== undefined && v !== null && v !== ''))}`;
    try {
      return await ask(url);
    } catch (err) {
      if (!['TMDB_BUSY', 'RATE_LIMITED'].includes(err.code)) throw err;
      pause ??= sleep(Math.min(err.retryAfter || 3, LONGEST_WAIT)).finally(() => { pause = null; });
      return ask(url);
    }
  });
  return new TmdbCatalog({ request, cacheMax: CACHED_PAGES });
}

/** The address in data/catalog-service.json, or null. */
async function serviceAddress() {
  const res = await fetch('data/catalog-service.json', { cache: 'no-cache' });
  if (!res.ok) return null;
  const { service } = await res.json();
  return typeof service === 'string' && /^https:\/\//.test(service) ? service : null;
}

let ready = null;
async function catalog() {
  ready ??= serviceAddress().then((service) => (service ? createRemoteCatalog(service) : null)).catch(() => {
    ready = null; // offline just now: look again next time
    return null;
  });
  return ready;
}

const call = (use) => async (...args) => {
  const c = await catalog();
  if (!c) throw new ApiError(503, 'SERVER_REQUIRED', 'The full catalog: coming soon to Lumina.');
  return use(c, ...args);
};

/** The `api.tmdb` area on static hosting. */
export const remoteCatalog = {
  status: async () => ({ configured: !!(await catalog()), preview: true }),
  genres: call((c) => c.genres()),
  browse: call((c, type, q) => c.browse({ type, ...q })),
  search: call((c, q) => c.search(q)),
  details: call((c, type, id) => c.details({ type, id })),
  season: call((c, id, number) => c.season({ id, number })),
};
