// Video sources, signed addresses and the playback service. The signatures are checked the way
// the hosts document them, by verifying them here with the matching key.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac, generateKeyPairSync, verify } from 'node:crypto';
import { isHostedSource, parseVideoSource, playlistUrl, sourceKind } from '../../js/core/video-source.js';
import { hostSettings, signHostedSource } from '../../server/services/media/video-hosts.js';
import worker from '../../workers/playback/index.js';

const BUNNY_ID = '1a2b3c4d-0000-4000-8000-1234567890ab';
const CF_ID = 'ab'.repeat(16);
const NOW = 1_800_000_000;
const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const ENV = {
  BUNNY_HOSTNAME: 'vz-test.b-cdn.net', BUNNY_TOKEN_KEY: 'bunny-test-key', PLAYBACK_URL_MINUTES: '60',
  CLOUDFLARE_STREAM_HOSTNAME: 'customer-test.cloudflarestream.com', CLOUDFLARE_STREAM_KEY_ID: 'kid1',
  CLOUDFLARE_STREAM_JWK: Buffer.from(JSON.stringify(privateKey.export({ format: 'jwk' }))).toString('base64'),
};

test('a video source is a path, an address or a video id at a known host', () => {
  assert.deepEqual(parseVideoSource(` bunny:${BUNNY_ID.toUpperCase()} `), { host: 'bunny', id: BUNNY_ID });
  assert.deepEqual(parseVideoSource(`cloudflare:${CF_ID}`), { host: 'cloudflare', id: CF_ID });
  assert.deepEqual(parseVideoSource('media/a.mp4'), { host: null, url: 'media/a.mp4' });
  for (const bad of [null, '', '  ', 'bunny:', 'bunny:../../x', `cloudflare:${BUNNY_ID}`]) assert.equal(parseVideoSource(bad), null, String(bad));
  assert.deepEqual(['media/a.mp4', 'https://x.test/a.m3u8?b=1', `bunny:${BUNNY_ID}`].map(sourceKind), ['progressive', 'hls', 'hls']);
  assert.equal(isHostedSource('https://x.test/a.m3u8'), false);
  assert.equal(playlistUrl({ host: 'bunny', id: BUNNY_ID }, { bunny: 'evil.test/x?' }), null);
});

test('Bunny: an expiring token over the video directory, in the path', async () => {
  const r = await signHostedSource(`bunny:${BUNNY_ID}`, hostSettings(ENV), NOW);
  assert.equal(r.expiresAt, NOW + 3600);
  const m = /^https:\/\/vz-test\.b-cdn\.net\/bcdn_token=HS256-([\w-]+)&expires=(\d+)&token_path=([^/]+)\/(.+)$/.exec(r.src);
  const dir = `/${BUNNY_ID}/`;
  assert.deepEqual([Number(m[2]), decodeURIComponent(m[3]), m[4]], [r.expiresAt, dir, `${BUNNY_ID}/playlist.m3u8`]);
  assert.equal(m[1], createHmac('sha256', ENV.BUNNY_TOKEN_KEY).update(`${dir}${m[2]}token_path=${dir}`).digest('base64url'));
  // A segment address relative to the playlist keeps the token.
  assert.ok(new URL('1080p/video0.ts', r.src).href.includes(`bcdn_token=HS256-${m[1]}`));
  assert.ok(!r.src.includes(ENV.BUNNY_TOKEN_KEY));
});

test('Cloudflare: an RS256 token in place of the video id, never longer than a day', async () => {
  const r = await signHostedSource(`cloudflare:${CF_ID}`, hostSettings({ ...ENV, PLAYBACK_URL_MINUTES: '99999' }), NOW);
  const [head, body, sig] = /cloudflarestream\.com\/([^/]+)\/manifest\/video\.m3u8$/.exec(r.src)[1].split('.');
  assert.deepEqual(JSON.parse(Buffer.from(head, 'base64url')), { alg: 'RS256', kid: 'kid1' });
  const claims = JSON.parse(Buffer.from(body, 'base64url'));
  assert.deepEqual([claims.sub, claims.exp], [CF_ID, r.expiresAt]);
  assert.ok(claims.exp - NOW < 86_400);
  assert.ok(verify('sha256', Buffer.from(`${head}.${body}`), publicKey, Buffer.from(sig, 'base64url')));
});

test('a missing key is an error, never an unsigned address', async () => {
  await assert.rejects(signHostedSource(`bunny:${BUNNY_ID}`, hostSettings({ BUNNY_HOSTNAME: 'vz-test.b-cdn.net' })), { code: 'PLAYBACK_NOT_CONFIGURED' });
  await assert.rejects(signHostedSource(`cloudflare:${CF_ID}`, hostSettings({})), { code: 'PLAYBACK_NOT_CONFIGURED' });
});

// ── The playback service ──────────────────────────────────
const SITE = 'https://xerzix.github.io';
const LIBRARY = { titles: [
  { id: 'film', type: 'movie', videoSource: `bunny:${BUNNY_ID}` },
  { id: 'empty', type: 'movie', videoSource: null },
  { id: 'show', type: 'series', seasons: [{ number: 1, episodeCount: 3, episodes: [{ number: 2, videoSource: `cloudflare:${CF_ID}` }] }] },
] };
const SERVICE = { ...ENV, SITE_URL: SITE, VIEWER_CODES: 'a-long-code-for-family, another-good-code-99, short' };

async function ask(body, { env = SERVICE, origin = SITE, code = 'a-long-code-for-family', method = 'POST', path = '/playback' } = {}) {
  const real = globalThis.fetch;
  globalThis.fetch = async (url) => {
    assert.equal(String(url), `${SITE}/data/library.json`);
    return Response.json(LIBRARY);
  };
  try {
    const res = await worker.fetch(new Request(`https://service.test${path}`, {
      method, headers: { ...(origin ? { Origin: origin } : {}), ...(code ? { Authorization: `Bearer ${encodeURIComponent(code)}` } : {}) }, body: method === 'POST' ? JSON.stringify(body) : undefined,
    }), env);
    return { status: res.status, headers: res.headers, body: await res.json().catch(() => null) };
  } finally {
    globalThis.fetch = real;
  }
}

test('the service signs catalog videos for a viewer with a code', async () => {
  const film = await ask({ titleId: 'film' });
  assert.equal(film.status, 200);
  assert.match(film.body.src, /bcdn_token=HS256-/);
  assert.equal(film.headers.get('access-control-allow-origin'), SITE);
  assert.equal(film.headers.get('cache-control'), 'no-store');
  assert.match((await ask({ titleId: 'show', episodeId: 'show-s1e2' })).body.src, /cloudflarestream/);
});

test('the service refuses everything else', async () => {
  const codeOf = async (...a) => { const r = await ask(...a); return [r.status, r.body.error.code]; };
  assert.deepEqual(await codeOf({ titleId: 'film' }, { code: null }), [401, 'ACCESS_CODE_REQUIRED']);
  assert.deepEqual(await codeOf({ titleId: 'film' }, { code: 'wrong-code-entirely' }), [401, 'ACCESS_CODE_INVALID']);
  assert.deepEqual(await codeOf({ titleId: 'film' }, { code: 'short' }), [401, 'ACCESS_CODE_INVALID'], 'codes under 12 characters never count');
  assert.deepEqual(await codeOf({ titleId: 'film' }, { origin: 'https://evil.test' }), [403, 'ORIGIN_NOT_ALLOWED']);
  assert.deepEqual(await codeOf({ titleId: 'film' }, { origin: null }), [403, 'ORIGIN_NOT_ALLOWED']);
  assert.deepEqual(await codeOf({ titleId: 'film' }, { env: { ...SERVICE, VIEWER_CODES: '' } }), [503, 'PLAYBACK_NOT_CONFIGURED'], 'closed until set up');
  assert.deepEqual(await codeOf({ titleId: 'film' }, { env: { ...SERVICE, LIMITER: { limit: async () => ({ success: false }) } } }), [429, 'RATE_LIMITED']);
  for (const body of [{ titleId: 'empty' }, { titleId: 'nope' }, { titleId: 'show', episodeId: 'show-s1e1' }]) assert.deepEqual(await codeOf(body), [404, 'MEDIA_UNAVAILABLE']);
  assert.deepEqual(await codeOf({ titleId: 7 }), [400, 'BAD_REQUEST']);
});

test('public playback has to be switched on deliberately; preflight works', async () => {
  assert.equal((await ask({ titleId: 'film' }, { code: null, env: { ...SERVICE, VIEWER_CODES: '', PUBLIC_PLAYBACK: 'true' } })).status, 200);
  const pre = await ask(null, { method: 'OPTIONS', code: null });
  assert.deepEqual([pre.status, pre.headers.get('access-control-allow-headers')], [204, 'Authorization, Content-Type']);
});
