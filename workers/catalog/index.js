// Lumina catalog service: a small Cloudflare Worker for sites on static hosting, which cannot
// keep a secret. It holds the TMDB credential and passes on the few read-only requests the
// Movies, TV Shows, Search and title pages make. Everything else is refused.
//
// Answers are cached at Cloudflare's edge, so many visitors looking at the same page cost one
// TMDB request. This file has no imports on purpose: it can be pasted into the Cloudflare
// dashboard as it is. Set-up steps: docs/CATALOG_SERVICE.md.
//
// Secret:             TMDB_API_TOKEN  (TMDB's "API Read Access Token", or its shorter "API Key")
// Optional variable:  ALLOWED_ORIGINS  (comma-separated; defaults to the address below)
const DEFAULT_ORIGIN = 'https://xerzix.github.io';
const API = 'https://api.themoviedb.org/3';
const MAX_PAGE = 500; // TMDB's own limit for every list
const HOUR = 3600;

const LIST = ['page', 'sort_by', 'with_genres', 'vote_count.gte'];
const ROUTES = [
  { path: /^\/genre\/(movie|tv)\/list$/, params: [], ttl: 24 * HOUR },
  { path: /^\/discover\/movie$/, params: [...LIST, 'primary_release_date.gte', 'primary_release_date.lte'], ttl: HOUR },
  { path: /^\/discover\/tv$/, params: [...LIST, 'first_air_date.gte', 'first_air_date.lte', 'air_date.gte', 'air_date.lte'], ttl: HOUR },
  { path: /^\/search\/(multi|movie|tv)$/, params: ['query', 'page'], ttl: HOUR },
  { path: /^\/(movie|tv)\/\d{1,9}$/, params: ['append_to_response'], ttl: 24 * HOUR },
  { path: /^\/tv\/\d{1,9}\/season\/\d{1,4}$/, params: [], ttl: 24 * HOUR },
];
const VALID = {
  page: (v) => /^\d{1,3}$/.test(v) && v >= 1 && v <= MAX_PAGE,
  sort_by: (v) => /^(popularity|vote_average|primary_release_date|first_air_date)\.(asc|desc)$/.test(v),
  with_genres: (v) => /^\d{1,7}$/.test(v),
  'vote_count.gte': (v) => /^\d{1,6}$/.test(v),
  query: (v) => v.length >= 1 && v.length <= 100,
  append_to_response: (v) => /^[a-z_]+(,[a-z_]+){0,5}$/.test(v) && v.split(',').every((x) => ['credits', 'aggregate_credits', 'release_dates', 'content_ratings', 'recommendations'].includes(x)),
};
const isDate = (v) => /^\d{4}-\d{2}-\d{2}$/.test(v);

/** The TMDB path and parameters for a request, or null when it is not one we pass on. */
export function readRequest(url) {
  const path = url.pathname.replace(/\/+$/, '');
  const route = ROUTES.find((r) => r.path.test(path));
  if (!route) return null;
  const params = new URLSearchParams({ language: 'en-US' });
  if (/^\/(discover|search)\//.test(path)) params.set('include_adult', 'false');
  for (const name of route.params) {
    const value = url.searchParams.get(name);
    if (value === null || value === '') continue;
    if (!(VALID[name] || isDate)(value)) return null;
    params.set(name, value);
  }
  if (path.startsWith('/search/') && !params.has('query')) return null;
  return { path, params, ttl: route.ttl };
}

/** TMDB has two credentials: a long token for a header, and a 32-character key for the address. */
function withCredential(target, headers, env) {
  const secret = (env.TMDB_API_TOKEN || env.TMDB_API_KEY).trim();
  if (/^[0-9a-f]{32}$/i.test(secret)) target.searchParams.set('api_key', secret);
  else headers.Authorization = `Bearer ${secret}`;
}

const failure = (status, code, message, headers = {}) => Response.json({ error: { code, message } }, { status, headers: { 'Cache-Control': 'no-store', ...headers } });

async function answer(request, env, ctx) {
  const asked = readRequest(new URL(request.url));
  if (!asked) return failure(404, 'NOT_FOUND', 'Nothing here.');
  if (!env.TMDB_API_TOKEN && !env.TMDB_API_KEY) return failure(503, 'TMDB_NOT_CONFIGURED', 'The catalog is not set up yet.');

  const cache = globalThis.caches?.default;
  const key = new Request(`https://catalog.cache${asked.path}?${asked.params}`);
  const hit = await cache?.match(key);
  if (hit) return hit;

  if (env.LIMITER) {
    const { success } = await env.LIMITER.limit({ key: request.headers.get('CF-Connecting-IP') || 'unknown' });
    if (!success) return failure(429, 'RATE_LIMITED', 'Too many requests. Wait a moment and try again.', { 'Retry-After': '10' });
  }

  const target = new URL(`${env.TMDB_API_BASE || API}${asked.path}?${asked.params}`);
  const headers = { Accept: 'application/json' };
  withCredential(target, headers, env);
  let res;
  try {
    res = await fetch(target, { headers, signal: AbortSignal.timeout(10_000) });
  } catch {
    return failure(502, 'TMDB_UNAVAILABLE', 'The catalog could not be reached. Try again later.');
  }
  if (res.status === 404) return failure(404, 'NOT_FOUND', 'There is no title at this address.');
  if (res.status === 401) return failure(502, 'TMDB_AUTH_FAILED', 'The catalog credential was not accepted.');
  if (res.status === 429) return failure(503, 'TMDB_BUSY', 'The catalog is busy. Try again in a few seconds.', { 'Retry-After': res.headers.get('Retry-After') || '5' });
  if (!res.ok) return failure(502, 'TMDB_UNAVAILABLE', 'The catalog could not be reached. Try again later.');

  const out = new Response(await res.text(), { headers: { 'Content-Type': 'application/json', 'Cache-Control': `public, max-age=${asked.ttl}` } });
  if (cache) ctx.waitUntil(cache.put(key, out.clone()));
  return out;
}

export default {
  async fetch(request, env, ctx) {
    const origin = request.headers.get('Origin');
    const allowed = (env.ALLOWED_ORIGINS || DEFAULT_ORIGIN).split(',').map((o) => o.trim());
    if (!origin || !allowed.includes(origin)) return failure(403, 'ORIGIN_NOT_ALLOWED', 'This site may not use this service.', { Vary: 'Origin' });
    let res;
    if (request.method !== 'GET') res = failure(405, 'METHOD_NOT_ALLOWED', 'This service only answers GET.');
    else {
      try {
        res = await answer(request, env, ctx);
      } catch (err) {
        console.error('catalog failed', err?.name);
        res = failure(500, 'INTERNAL', 'Something went wrong. Please try again.');
      }
    }
    const headers = new Headers(res.headers);
    headers.set('Access-Control-Allow-Origin', origin);
    headers.set('Access-Control-Expose-Headers', 'Retry-After');
    headers.set('X-Content-Type-Options', 'nosniff');
    headers.set('Vary', 'Origin');
    return new Response(res.body, { status: res.status, headers });
  },
};
