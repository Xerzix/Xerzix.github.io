// The front-page library on the Lumina server: seeded once, served by /api/home, not playable.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer } from '../helpers/server.js';
import { importLibrary } from '../../server/seed/seed.js';

let t;
before(async () => { t = await startTestServer({ library: true }); });
after(() => t?.close());

test('/api/home serves the front page rows in order with artwork', async () => {
  const { body } = await t.client().get('/api/home');
  assert.deepEqual(body.rows.map((r) => r.id), ['selects', 'recent', 'trending-movies', 'popular-tv', 'popular-movies', 'continue', 'recommended']);
  assert.equal(body.featured[0].id, 'interstellar');
  for (const item of body.rows.flatMap((r) => r.items)) assert.ok(item.title.poster && item.title.posterSrcset, item.title.id);
});

test('library titles have their seasons and no playable media; the original catalog still plays', async () => {
  const c = t.client();
  const { body } = await c.get('/api/titles/breaking-bad');
  assert.deepEqual([body.seasonCount, body.episodeCount, body.playable, body.artworkCredit], [5, 62, false, null]);
  const blocked = await c.get('/api/playback/interstellar');
  assert.deepEqual([blocked.status, blocked.body.error.code], [404, 'MEDIA_UNAVAILABLE']);
  assert.equal((await c.get('/api/playback/hanami')).status, 200);
});

test('a video at an external host is signed by the server, and the key never leaves it', async () => {
  const { config } = await import('../../server/config.js');
  const { importCatalog } = await import('../../server/seed/seed.js');
  const { librarySeed } = await import('../../js/core/library.js');
  const { buildCsp } = await import('../../server/lib/security.js');
  const id = '1a2b3c4d-0000-4000-8000-1234567890ab';
  importCatalog(t.db, librarySeed({ titles: [{ id: 'hosted-film', title: 'Hosted Film', type: 'movie', year: 2020, rating: 'PG', videoSource: `bunny:${id}` }] }));
  t.services.catalog.invalidate();
  const before = config.media.hosts;
  try {
    const off = await t.client().get('/api/playback/hosted-film');
    assert.deepEqual([off.status, off.body.error.code], [503, 'PLAYBACK_NOT_CONFIGURED']);
    config.media.hosts = { ...before, bunny: { hostname: 'vz-test.b-cdn.net', tokenKey: 'server-only-key' } };
    const { status, body } = await t.client().get('/api/playback/hosted-film');
    assert.equal(status, 200);
    assert.match(body.media.src, new RegExp(`^https://vz-test\\.b-cdn\\.net/bcdn_token=HS256-.*/${id}/playlist\\.m3u8$`));
    assert.ok(body.media.expiresAt > Date.now() / 1000 && body.media.kind === 'hls');
    assert.ok(!JSON.stringify(body).includes('server-only-key'));
    assert.match(buildCsp(), /media-src[^;]*https:\/\/vz-test\.b-cdn\.net/);
  } finally {
    config.media.hosts = before;
  }
});

test('importing again adds nothing and keeps edits', () => {
  t.db.run("UPDATE titles SET synopsis = 'Edited' WHERE id = 'dune'");
  assert.equal(importLibrary(t.db), 0);
  assert.equal(t.db.get("SELECT synopsis FROM titles WHERE id = 'dune'").synopsis, 'Edited');
});
