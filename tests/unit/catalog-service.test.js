// The full catalogue on static hosting: the catalog service (workers/catalog), the browser
// client that talks to it, and the feed that joins it with Lumina's own titles.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import worker, { readRequest } from '../../workers/catalog/index.js';
import { createRemoteCatalog } from '../../js/api/remote-catalog.js';
import { limiter } from '../../js/core/limiter.js';
import { catalogTitle, parseCatalogId, savedItem } from '../../js/core/catalog-title.js';
import { strictestRating } from '../../server/services/catalog-guard.js';
import { alternate, createFeed, findGenre, ownMatcher } from '../../js/core/catalog-feed.js';
import { BROWSE_LISTS, BROWSE_SORTS, browseParams } from '../../js/core/tmdb-catalog.js';
import { libraryTitles } from '../../js/core/library.js';
import { calls, control, fakeTmdb, FILMS, SHOWS, TOKEN } from '../helpers/fake-tmdb.js';

const SITE = 'https://xerzix.github.io';
const ENV = { TMDB_API_TOKEN: TOKEN };
const service = async (url, { env = ENV, origin = SITE, method = 'GET' } = {}) => {
  const real = globalThis.fetch;
  globalThis.fetch = fakeTmdb;
  try {
    return await worker.fetch(new Request(url, { method, headers: origin ? { Origin: origin } : {} }), env, { waitUntil() {} });
  } finally {
    globalThis.fetch = real;
  }
};
const remote = (options) => createRemoteCatalog('https://catalog.test/', { fetchImpl: (url) => service(url), sleep: async () => {}, ...options });
const library = JSON.parse(readFileSync(new URL('../../data/library.json', import.meta.url), 'utf8'));
const { titles: ownAll } = libraryTitles(library);
const ownMovies = ownAll.filter((t) => t.type === 'movie');
const ownShows = ownAll.filter((t) => t.type === 'series');
const keyOf = (e) => (e.own ? `own:${e.own.id}` : `${e.item.type}:${e.item.id}`);

beforeEach(() => {
  control.mode = 'ok';
  calls.length = 0;
});

test('the service passes on catalogue requests and never the credential', async () => {
  const res = await service('https://catalog.test/discover/movie?page=2&sort_by=popularity.desc');
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('access-control-allow-origin'), SITE);
  assert.match(res.headers.get('cache-control'), /max-age=3600/);
  const text = await res.text();
  assert.equal(JSON.parse(text).page, 2);
  assert.ok(!text.includes(TOKEN) && !JSON.stringify([...res.headers]).includes(TOKEN));
  assert.match(calls[0], /include_adult=false/);
});

test('either kind of TMDB credential works under either name, each sent the way TMDB expects', async () => {
  const short = '0123456789abcdef0123456789abcdef';
  const real = globalThis.fetch;
  try {
    for (const name of ['TMDB_API_TOKEN', 'TMDB_API_KEY']) for (const secret of [short, ` ${TOKEN}\n`]) {
      let sent;
      globalThis.fetch = async (url, init) => { sent = { key: new URL(url).searchParams.get('api_key'), auth: init.headers.Authorization }; return Response.json({ genres: [] }); };
      const res = await worker.fetch(new Request('https://catalog.test/genre/movie/list', { headers: { Origin: SITE } }), { [name]: secret }, { waitUntil() {} });
      assert.equal(res.status, 200);
      assert.deepEqual(sent, secret === short ? { key: short, auth: undefined } : { key: null, auth: `Bearer ${TOKEN}` }, name);
    }
  } finally {
    globalThis.fetch = real;
  }
});

test('the service refuses other sites, methods, addresses and parameters', async () => {
  const code = async (...a) => { const r = await service(...a); return [r.status, (await r.json()).error.code]; };
  const ok = 'https://catalog.test/discover/movie?page=1';
  assert.deepEqual(await code(ok, { origin: 'https://evil.test' }), [403, 'ORIGIN_NOT_ALLOWED']);
  assert.deepEqual(await code(ok, { origin: null }), [403, 'ORIGIN_NOT_ALLOWED']);
  assert.deepEqual(await code(ok, { method: 'POST' }), [405, 'METHOD_NOT_ALLOWED']);
  assert.deepEqual(await code(ok, { env: {} }), [503, 'TMDB_NOT_CONFIGURED']);
  assert.deepEqual(await code(ok, { env: { ...ENV, LIMITER: { limit: async () => ({ success: false }) } } }), [429, 'RATE_LIMITED']);
  assert.deepEqual(await code(ok, { env: { TMDB_API_TOKEN: 'wrong' } }), [502, 'TMDB_AUTH_FAILED']);
  for (const path of ['/', '/account', '/authentication/token/new', '/movie/1/rating', '/person/1', '/discover/movie?page=501', '/discover/movie?page=0', '/discover/movie?sort_by=evil', '/search/movie', '/movie/1?append_to_response=account_states']) {
    assert.deepEqual(await code(`https://catalog.test${path}`), [404, 'NOT_FOUND'], path);
  }
  const { params } = readRequest(new URL('https://catalog.test/discover/movie?page=1&api_key=x&include_adult=true'));
  assert.equal(params.get('api_key'), null);
  assert.equal(params.get('include_adult'), 'false');
});

test('every list and sort the site can ask for is one the service accepts', () => {
  for (const type of ['movie', 'tv']) for (const list of BROWSE_LISTS) for (const sort of BROWSE_SORTS) {
    const params = browseParams({ type, list, sort, genre: 18, from: 1990, to: 1999, page: 3 });
    const read = readRequest(new URL(`https://catalog.test/discover/${type}?${new URLSearchParams(params)}`));
    assert.ok(read, `${type} ${list} ${sort}`);
    for (const [k, v] of Object.entries(params)) assert.equal(read.params.get(k), String(v), `${type} ${list} ${sort} ${k}`);
  }
});

test('lists turn into the right dates, and combine with years', () => {
  const now = Date.parse('2026-12-30T12:00:00Z');
  const p = (o) => browseParams({ type: 'movie', now, ...o });
  assert.equal(p({ list: 'upcoming' })['primary_release_date.gte'], '2026-12-31');
  assert.deepEqual([p({ list: 'new' })['primary_release_date.gte'], p({ list: 'new' })['primary_release_date.lte']], ['2026-10-01', '2026-12-30']);
  assert.equal(p({ list: 'classics' })['primary_release_date.lte'], '1979-12-31');
  assert.equal(p({ list: 'classics', from: 1950, to: 1959 })['primary_release_date.lte'], '1959-12-31');
  assert.equal(p({ list: 'top-rated' }).sort_by, 'vote_average.desc');
  assert.equal(p({ sort: 'newest' })['primary_release_date.lte'], '2026-12-30', 'newest means already released');
  assert.equal(browseParams({ type: 'tv', list: 'airing', now })['air_date.gte'], '2026-12-23');
});

test('the client caches pages, runs a few requests at a time and waits when asked to', async () => {
  const c = remote();
  await c.browse({ type: 'movie', page: 7 });
  const n = calls.length;
  await c.browse({ type: 'movie', page: 7 });
  assert.equal(calls.length, n, 'the second visit is answered from memory');
  let now = 0;
  let most = 0;
  const run = limiter(4);
  await Promise.all(Array.from({ length: 30 }, () => run(async () => { most = Math.max(most, ++now); await new Promise((r) => setTimeout(r, 1)); now--; })));
  assert.equal(most, 4);
  control.mode = 'busy-once';
  let slept = 0;
  const d = remote({ sleep: async (s) => { slept = s; } });
  assert.equal((await d.search({ q: 'film', type: 'movie' })).items.length, 20);
  assert.equal(slept, 1, 'waits as long as Retry-After says, then succeeds');
  control.mode = 'down';
  await assert.rejects(remote().browse({ type: 'tv' }), { code: 'TMDB_UNAVAILABLE' });
});

for (const [type, own, total] of [['movie', ownMovies, FILMS], ['tv', ownShows, SHOWS]]) {
  test(`${type}: scrolling reaches all 500 pages, without repeats, and keeps every Lumina title`, async () => {
    const c = remote();
    const feed = createFeed({ fetchPage: (page) => c.browse({ type, page }), own, match: ownMatcher(own) });
    while (!feed.done) await feed.next();
    assert.equal(feed.page, 500);
    assert.equal(feed.totalResults, total);
    assert.equal(feed.reachable, 10_000);
    const keys = feed.items.map(keyOf);
    assert.equal(new Set(keys).size, keys.length, 'no title twice');
    assert.equal(feed.items.filter((e) => e.own).length, own.length);
    assert.deepEqual(feed.items.slice(0, own.length).map((e) => e.own?.id), own.map((t) => t.id), 'Lumina’s titles lead');
    // Every own title is also in the fake catalogue, and is joined with it instead of repeated.
    assert.equal(feed.items.length, 10_000);
  });
}

test('sorted by date, Lumina’s titles sit in order and still appear once', async () => {
  const c = remote();
  const feed = createFeed({ fetchPage: (page) => c.browse({ type: 'movie', sort: 'newest', page }), own: ownMovies, match: ownMatcher(ownMovies), place: 'newest' });
  while (!feed.done) await feed.next();
  const dates = feed.items.map((e) => (e.own || e.item).releaseDate);
  assert.deepEqual(dates, [...dates].sort().reverse());
  assert.equal(new Set(feed.items.map(keyOf)).size, feed.items.length);
  assert.equal(feed.items.filter((e) => e.own).length, ownMovies.length);
});

test('page navigation starts anywhere; a failed page is asked for again, not skipped', async () => {
  const c = remote();
  const feed = createFeed({ fetchPage: (page) => c.browse({ type: 'movie', page }), startPage: 42, match: ownMatcher(ownMovies), place: 'found' });
  await feed.next();
  assert.equal(feed.page, 42);
  control.mode = 'down';
  await assert.rejects(feed.next());
  assert.equal(feed.page, 42);
  control.mode = 'ok';
  await feed.next();
  assert.equal(feed.page, 43);
  assert.equal(feed.items.length, 40);
});

test('extra filters keep fetching until there is something to show, within a limit', async () => {
  const c = remote();
  const feed = createFeed({ fetchPage: (page) => c.search({ q: 'film', type: 'movie', page }), accept: (i) => i.genres.includes('Horror'), atLeast: 12 });
  await feed.next();
  assert.ok(feed.items.length >= 12 && feed.items.every((e) => e.item.genres.includes('Horror')));
  const none = createFeed({ fetchPage: (page) => c.search({ q: 'film', type: 'movie', page }), accept: () => false, atLeast: 12 });
  await none.next();
  assert.equal(none.page, 5);
  assert.equal(none.done, false);
});

test('an entry with a catalogue number takes the place of that title only', () => {
  const match = ownMatcher(ownAll);
  assert.equal(match({ type: 'movie', id: 329865, title: 'Renamed', year: 1900 })?.id, 'arrival');
  assert.equal(match({ type: 'movie', id: 472349, title: 'Arrival', year: 2016 }), null, 'another film of the same name and year stays');
  assert.equal(match({ type: 'tv', id: 329865, title: 'x', year: 2016 }), null);
  assert.equal(new Set(library.titles.map((t) => `${t.type}:${t.tmdbId}`)).size, library.titles.length);
});

test('without a number, titles are matched by artwork, or by name and year; near misses are not', () => {
  const match = ownMatcher(ownAll.map((t) => ({ ...t, tmdbId: null })));
  const film = ownMovies[0];
  assert.equal(match({ type: 'movie', title: 'Another name', year: 1900, poster: { src: `https://image.tmdb.org/t/p/w342${film.poster.slice(film.poster.lastIndexOf('/'))}` } })?.id, film.id);
  assert.equal(match({ type: 'movie', title: film.title.toUpperCase(), year: film.year + 1 })?.id, film.id);
  assert.equal(match({ type: 'movie', title: film.title, year: film.year + 5 }), null);
  assert.equal(match({ type: 'tv', title: film.title, year: film.year }), null);
  assert.equal(match({ type: 'movie', title: film.title, year: null }), null);
});

test('genres by Lumina’s names find the combined TV genres; two lists read as one', () => {
  const tv = [{ id: 10759, name: 'Action & Adventure' }, { id: 18, name: 'Drama' }];
  assert.equal(findGenre(tv, 'Adventure').id, 10759);
  assert.equal(findGenre(tv, 'drama').id, 18);
  assert.equal(findGenre(tv, 'Western'), null);
  const list = (items, totalPages, totalResults) => ({ page: 1, items, totalPages, totalResults });
  const both = alternate(list([1, 2], 500, 90_000), list([3], 2, 40));
  assert.deepEqual([both.items, both.totalPages, both.totalResults, both.reach], [[1, 3, 2], 500, 90_040, 10_040]);
});

test('a limited profile gets the full catalogue only where the server can hold titles back', async () => {
  const { api } = await import('../../js/api/client.js');
  const { session } = await import('../../js/core/session.js');
  const { hasFullCatalog } = await import('../../js/core/full-catalog.js');
  api.tmdb = { status: async () => ({ configured: true }) };
  const profiles = [null, { isKids: false, maxAge: null }, { isKids: true, maxAge: null }, { isKids: false, maxAge: 13 }];
  for (const [mode, expected] of [['static', [true, true, false, false]], ['server', [true, true, true, true]]]) {
    session.mode = mode;
    const seen = [];
    for (session.profile of profiles) seen.push(await hasFullCatalog());
    assert.deepEqual(seen, expected, mode);
  }
});

test('ratings: only official US ones count, and the strictest of several wins', () => {
  const us = (...codes) => ({ results: [{ iso_3166_1: 'DE', release_dates: [{ certification: '0' }] }, { iso_3166_1: 'US', release_dates: codes.map((certification) => ({ certification })) }] });
  assert.equal(strictestRating('movie', us('', 'PG', 'NR')), 'PG');
  assert.equal(strictestRating('movie', us('PG', 'R')), 'R');
  for (const none of [us('', 'NR'), us('U'), { results: [] }, null]) assert.equal(strictestRating('movie', none), null);
  assert.equal(strictestRating('tv', { results: [{ iso_3166_1: 'GB', rating: 'U' }] }), null);
  assert.equal(strictestRating('tv', { results: [{ iso_3166_1: 'US', rating: 'TV-Y7' }] }), 'TV-Y7');
});

test('a catalogue title has the shape of any other title, no video, and counts as adult until rated', () => {
  const t = catalogTitle({ id: 603, type: 'movie', title: 'A film', year: 1999, rating: 8.2, genres: ['Action'] });
  assert.deepEqual([t.id, t.href, t.playable, t.minAge, t.ageRating], ['catalog-movie-603', '#/catalog/movie/603', false, 18, null]);
  assert.equal(catalogTitle({ id: 1, type: 'tv', title: 'x', certification: 'TV-Y' }).minAge, 0);
  assert.deepEqual(parseCatalogId('catalog-tv-1399'), { type: 'tv', id: 1399 });
  for (const bad of ['interstellar', 'catalog-movie-', 'catalog-person-1', 'catalog-movie-1x', null]) assert.equal(parseCatalogId(bad), null);
  assert.deepEqual(Object.keys(savedItem({ id: 1, type: 'tv', title: 'x', cast: [1], recommendations: [2] })).filter((k) => ['cast', 'recommendations'].includes(k)), []);
});

test('the published settings hold an address at most, never a key', () => {
  const settings = JSON.parse(readFileSync(new URL('../../data/catalog-service.json', import.meta.url), 'utf8'));
  assert.deepEqual(Object.keys(settings), ['about', 'service']);
  assert.ok(settings.service === null || /^https:\/\/[^?#@]+$/.test(settings.service));
});
