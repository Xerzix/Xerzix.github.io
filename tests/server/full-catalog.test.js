// The full catalogue on the server: age limits that cannot be got round, and My List for titles
// that are not in Lumina's own catalog. TMDB is a local stand-in with 42,000 titles.
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer } from '../helpers/server.js';
import { control, ratingOf, startFakeTmdb, TOKEN } from '../helpers/fake-tmdb.js';
import { config } from '../../server/config.js';

let t;
let fake;
let adult;
let child;
let teen;
const saved = { ...config.tmdb };
before(async () => {
  fake = await startFakeTmdb();
  t = await startTestServer();
  Object.assign(config.tmdb, { token: TOKEN, apiKey: '', apiBase: fake.base });
  adult = await t.userClient();
  child = await t.userClient({ maxAge: 7 });
  teen = await t.userClient({ maxAge: 13 });
});
after(async () => {
  Object.assign(config.tmdb, saved);
  await t?.close();
  await fake?.close();
});
beforeEach(() => {
  Object.assign(control, { mode: 'ok', noRatings: false });
});
const KIDS = { movie: ['G'], tv: ['TV-Y'] };
const TEENS = { movie: ['G', 'PG', 'PG-13'], tv: ['TV-Y', 'TV-PG'] };

test('every list and search holds back what a profile may not see, with or without a rating', async () => {
  for (const [who, allowed] of [[child, KIDS], [teen, TEENS]]) {
    let shown = 0;
    for (const type of ['movie', 'tv']) {
      const paths = [1, 2, 3].flatMap((page) => ['', '&sort=newest', '&list=classics', '&genre=18', '&list=top-rated'].map((x) => `/api/tmdb/${type}/browse?page=${page}${x}`));
      paths.push(`/api/tmdb/${type}/discover?genre=16`, `/api/tmdb/search?type=${type}&q=${type === 'movie' ? 'film' : 'show'}`);
      for (const path of paths) {
        const { status, body } = await who.get(path);
        assert.equal(status, 200, path);
        assert.equal(body.filtered, true);
        for (const item of body.items) {
          assert.ok(allowed[type].includes(ratingOf(type, item.id)), `${path}: ${item.id} is ${ratingOf(type, item.id)}`);
          assert.equal(item.certification, ratingOf(type, item.id));
          shown++;
        }
      }
    }
    assert.ok(shown > 100, `there is something to watch (${shown})`);
  }
  const all = await adult.get('/api/tmdb/movie/browse');
  assert.equal(all.body.items.length, 20);
  assert.equal(all.body.filtered, undefined);
});

test('addresses typed by hand are refused too, and recommendations are checked', async () => {
  // 902 is R / TV-MA, 903 has no rating, 900 is G / TV-Y.
  for (const [type, id] of [['movie', 902], ['movie', 903], ['tv', 902], ['tv', 903]]) {
    const res = await child.get(`/api/tmdb/${type}/${id}`);
    assert.deepEqual([res.status, res.body.error.code], [403, 'PROFILE_RESTRICTED'], `${type} ${id}`);
  }
  assert.equal((await child.get('/api/tmdb/tv/902/season/1')).status, 403);
  assert.equal((await child.get('/api/tmdb/tv/900/season/1')).status, 200);
  const ok = await child.get('/api/tmdb/movie/900');
  assert.equal(ok.status, 200);
  assert.ok(ok.body.recommendations.every((r) => ratingOf('movie', r.id) === 'G'));
  assert.equal((await adult.get('/api/tmdb/movie/902')).status, 200);
});

test('when ratings cannot be read nothing slips through', async () => {
  control.noRatings = true;
  t.services.catalogGuard.known.clear();
  const list = await child.get('/api/tmdb/movie/browse?page=9');
  assert.deepEqual([list.status, list.body.items], [200, []]);
  assert.notEqual((await child.get('/api/tmdb/movie/905')).status, 200);
});

test('the browser never keeps a signed-in answer, so changing profile cannot show an old one', async () => {
  for (const who of [adult, child]) assert.equal((await who.get('/api/tmdb/movie/browse')).headers.get('cache-control'), 'private, no-store');
  const anon = await t.client().get('/api/tmdb/movie/browse');
  assert.match(anon.headers.get('cache-control'), /^public/);
  assert.match(anon.headers.get('vary'), /Cookie/);
});

test('My List takes catalogue titles next to Lumina’s own, in one order', async () => {
  await adult.put('/api/library/watchlist/sintel');
  assert.equal((await adult.put('/api/library/watchlist/catalog-movie-902')).status, 200);
  assert.equal((await adult.put('/api/library/watchlist/catalog-tv-40')).status, 200);
  assert.equal((await adult.put('/api/library/watchlist/catalog-tv-40')).status, 200, 'twice is once');
  const ids = async () => (await adult.get('/api/library/watchlist')).body.items.map((i) => i.titleId);
  assert.deepEqual(await ids(), ['catalog-tv-40', 'catalog-movie-902', 'sintel'], 'newest first');
  const [show, film] = (await adult.get('/api/library/watchlist')).body.items;
  assert.deepEqual([show.title.title, show.title.type, show.title.seasonCount, show.title.playable], ['Show 40', 'series', 2, false]);
  assert.deepEqual([film.title.ageRating, film.title.href], ['R', '#/catalog/movie/902']);
  assert.deepEqual(new Set((await adult.get('/api/library/summary')).body.watchlistIds), new Set(['catalog-tv-40', 'catalog-movie-902', 'sintel']));
  await adult.put('/api/library/watchlist-order', { titleIds: ['sintel', 'catalog-tv-40', 'catalog-movie-902'] });
  assert.deepEqual(await ids(), ['sintel', 'catalog-tv-40', 'catalog-movie-902']);
  await adult.put('/api/library/watchlist/hanami');
  assert.equal((await ids())[0], 'hanami');
  await adult.del('/api/library/watchlist/catalog-tv-40');
  assert.deepEqual(await ids(), ['hanami', 'sintel', 'catalog-movie-902']);
  assert.equal((await adult.put('/api/library/watchlist/catalog-movie-99999999')).status, 404);
  assert.equal((await adult.put('/api/library/watchlist/catalog-person-1')).status, 404);
  assert.deepEqual((await child.get('/api/library/watchlist')).body.items, [], 'lists belong to one profile');
  assert.equal((await adult.get('/api/home')).status, 200);
  assert.equal((await adult.get('/api/account/export')).body.catalogWatchlist.length, 1);
});

test('My List follows the age limit when adding and when the limit changes', async () => {
  assert.equal((await child.put('/api/library/watchlist/catalog-movie-902')).status, 403);
  assert.equal((await child.put('/api/library/watchlist/catalog-movie-903')).status, 403);
  assert.equal((await child.put('/api/library/watchlist/catalog-movie-900')).status, 200);
  assert.equal((await teen.put('/api/library/watchlist/catalog-movie-904')).status, 200, 'PG-13 suits thirteen');
  t.db.run('UPDATE profiles SET max_age = 7 WHERE id = ?', teen.profileId);
  assert.deepEqual((await teen.get('/api/library/watchlist')).body.items, []);
  assert.deepEqual((await teen.get('/api/library/summary')).body.watchlistIds, []);
});

test('saved details are refreshed monthly and never kept past six months', async () => {
  const age = (days) => t.db.run('UPDATE catalog_watchlist SET refreshed_at = ? WHERE profile_id = ?', new Date(Date.now() - days * 86_400_000).toISOString(), child.profileId);
  const row = () => t.db.get('SELECT item, refreshed_at FROM catalog_watchlist WHERE profile_id = ?', child.profileId);
  const items = async () => (await child.get('/api/library/watchlist')).body.items.length;
  t.services.tmdb.cache.clear();
  control.mode = 'down';
  age(60);
  assert.equal(await items(), 1, 'an outage does not empty the list');
  age(200);
  assert.equal(await items(), 0);
  assert.equal(row().item, 'null');
  control.mode = 'ok';
  assert.equal(await items(), 1, 'and it comes back by itself');
  assert.ok(Date.now() - Date.parse(row().refreshed_at) < 60_000);
});
