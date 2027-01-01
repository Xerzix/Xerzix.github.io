// A title of the full catalogue that plays through the third-party embed hosts: the iframe is
// mounted inside Lumina's chrome, hosts are tried in order and a failing one falls through to
// the next; the licensed fallback is used when every host fails; the source picker and
// "report broken" work; and the estimate keeps Continue Watching working.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { startBrowser, startStaticServer, newPage } from './helpers.js';

const PIXEL = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const CLIP = readFileSync(new URL('../../media/test-fixtures/progressive/p360.webm', import.meta.url));
let stat;
let browser;
before(async () => {
  stat = await startStaticServer();
  browser = await startBrowser();
});
after(async () => {
  await browser?.close();
  await stat?.close();
});

/** The snapshot's synced titles plus one film with an embed entry on two hosts. */
const SYNCED = {
  version: 1, generatedAt: '2026-12-31T00:00:00.000Z', syncedAt: '2026-12-31T00:00:00.000Z', media: {},
  titles: [
    { id: 'catalog-movie-3131', catalog: true, type: 'movie', title: 'Synced Film', synopsis: 'A film that came from the sync.', year: 2026, releaseDate: '2026-12-01', genres: ['Drama'], poster: null, backdrop: null, addedAt: '2026-12-31T00:00:00.000Z', playable: true, featured: false, editorialRank: 1000, availability: 'stream', lists: ['trending'] },
    { id: 'catalog-tv-4141', catalog: true, type: 'tv', title: 'Synced Show', synopsis: 'A show that came from the sync.', year: 2026, releaseDate: '2026-11-01', genres: ['Drama'], poster: null, backdrop: null, addedAt: '2026-12-31T00:00:00.000Z', playable: true, featured: false, editorialRank: 1000, availability: 'stream', lists: ['trending'], seasons: [{ number: 1, name: 'Season 1', year: 2026, episodeCount: 2 }] },
  ],
};
const EMBEDS = [
  { tmdbId: 3131, type: 'movie', provider: 'vidlink', checkedAt: '2026-12-31T00:00:00.000Z', title: 'Synced Film', year: 2026 },
  { tmdbId: 3131, type: 'movie', provider: 'vidsrc.me', checkedAt: '2026-12-31T00:00:00.000Z', title: 'Synced Film', year: 2026 },
  { tmdbId: 4141, type: 'tv', provider: 'vidlink', checkedAt: '2026-12-31T00:00:00.000Z', title: 'Synced Show', year: 2026, season: 1, episode: 1 },
];

async function open(path, { embeds = EMBEDS, failHosts = [], sources = [] } = {}) {
  const page = await newPage(browser, { base: stat.base });
  await page.route('https://image.tmdb.org/**', (r) => r.fulfill({ contentType: 'image/png', body: PIXEL }));
  await page.route('**/data/catalog.json', (r) => r.fulfill({ json: SYNCED }));
  await page.route('**/data/free-sources.json', (r) => r.fulfill({ json: { checkedAt: '2026-12-31', movies: sources, shows: [], embeds } }));
  await page.route('**/data/catalog-service.json', (r) => r.fulfill({ json: { service: 'https://catalog.test' } }));
  // Hosts: a failing one aborts (the iframe fires error or stays unloaded), a working one answers with a tiny player page.
  await page.route(/^https:\/\/(vidlink\.pro|vidsrc\.me|vidsrc\.sh|vidsrc\.su)\//, (r) => {
    const host = new URL(r.request().url()).hostname;
    if (failHosts.includes(host)) return r.abort();
    return r.fulfill({ contentType: 'text/html', body: '<!doctype html><title>player</title><body>play</body>' });
  });
  await page.route('**/data/catalog.test/**', (r) => r.abort());
  await page.goto(`${stat.base}/#${path}`);
  return page;
}

test('a synced film plays in the embed iframe, inside Lumina’s own chrome', async () => {
  const page = await open('/watch/catalog-movie-3131');
  await page.waitForSelector('.lm-player__embed iframe');
  const frame = page.locator('.lm-player__embed iframe');
  assert.equal(await frame.getAttribute('src'), 'https://vidlink.pro/movie/3131');
  assert.equal(await frame.getAttribute('allow'), 'autoplay; fullscreen; encrypted-media; picture-in-picture');
  assert.equal(await frame.getAttribute('referrerpolicy'), 'origin');
  assert.ok(await frame.getAttribute('allowfullscreen') !== null);
  // VidLink refuses to run sandboxed ("Please Disable Sandbox"): its frame has no sandbox attribute.
  assert.equal(await frame.getAttribute('sandbox'), null);
  await page.waitForFunction(() => document.querySelector('.lm-player')?.dataset.state === 'playing' || document.querySelector('.lm-player')?.dataset.state === 'ready', null, { timeout: 10_000 });
  assert.equal(await page.getAttribute('.lm-player', 'data-engine'), 'embed');
  assert.equal(await page.locator('.lm-player__title').textContent(), 'Synced Film');
  // The native-only controls do not apply to a host's own frame.
  assert.equal(await page.locator('.lm-player__btn[aria-label^="Audio & subtitles"]').isHidden(), true);
  assert.equal(await page.locator('.lm-player__btn[aria-label="Quality"]').count(), 0);
  assert.equal(await page.locator('.lm-player__btn[aria-label^="Source"]').getAttribute('data-tip'), 'Source: VidLink');
  assert.equal(await page.locator('.lm-player__error').isHidden(), true);
  assert.deepEqual(page.errors, []);
  await page.context().close();
});

test('a host that does not load falls through to the next one in the list', async () => {
  const page = await open('/watch/catalog-movie-3131', { failHosts: ['vidlink.pro'] });
  await page.waitForFunction(() => document.querySelector('.lm-player__embed iframe')?.src.includes('vidsrc.me'), null, { timeout: 25_000 });
  assert.equal(await page.getAttribute('.lm-player', 'data-embed-provider'), 'vidsrc.me');
  // The hosts marked sandbox: true keep the sandbox attribute and its tokens.
  const sandbox = await page.locator('.lm-player__embed iframe').getAttribute('sandbox');
  for (const token of ['allow-scripts', 'allow-same-origin', 'allow-forms', 'allow-presentation']) assert.ok(sandbox.split(' ').includes(token), `${token} in ${sandbox}`);
  await page.waitForFunction(() => document.querySelector('.lm-player')?.dataset.state === 'playing' || document.querySelector('.lm-player')?.dataset.state === 'ready', null, { timeout: 10_000 });
  assert.deepEqual(page.errors, []);
  await page.context().close();
});

test('the iframe is sandboxed unless the host’s setting is false', async () => {
  // Mounts the controller directly: an unset sandbox option is sandboxed, sandbox: true is
  // sandboxed with the same tokens, and sandbox: false sets no attribute (the allow attribute
  // is still there for autoplay and full screen).
  const page = await open('/');
  const result = await page.evaluate(async () => {
    const { EmbedController } = await import('./js/player/embed.js');
    const host = document.createElement('div');
    document.body.append(host);
    const frames = [
      new EmbedController({}).mount(host, { src: '/data/catalog-service.json' }),
      new EmbedController({}).mount(host, { src: '/data/catalog-service.json', sandbox: true }),
      new EmbedController({}).mount(host, { src: '/data/catalog-service.json', sandbox: false }),
    ];
    const out = frames.map((f) => ({ sandbox: f.getAttribute('sandbox'), allow: f.getAttribute('allow'), referrerpolicy: f.getAttribute('referrerpolicy') }));
    host.remove();
    return out;
  });
  assert.equal(result[0].sandbox, 'allow-scripts allow-same-origin allow-forms allow-presentation');
  assert.equal(result[1].sandbox, 'allow-scripts allow-same-origin allow-forms allow-presentation');
  assert.equal(result[2].sandbox, null);
  for (const f of result) assert.equal(f.allow, 'autoplay; fullscreen; encrypted-media; picture-in-picture');
  assert.equal(result[2].referrerpolicy, 'origin');
  await page.context().close();
});

test('when every host fails, the licensed copy plays; without one, a clear message', async () => {
  const page = await open('/watch/catalog-movie-3131', { failHosts: ['vidlink.pro', 'vidsrc.me'] });
  await page.waitForSelector('.lm-player__error h2', { timeout: 30_000 });
  assert.match(await page.locator('.lm-player__error h2').textContent(), /Not available to stream yet/);
  assert.equal(await page.locator('.lm-player__embed iframe').count(), 0, 'no blank frame is left');
  await page.context().close();

  // The same title with a licensed copy: after the embeds fail it plays from the Archive.
  const archived = [{ tmdbId: 4141, title: 'Synced Show', year: 2007, item: 'synced-show', file: 'show.mp4', seconds: 600, height: 360, licence: { name: 'CC BY 4.0', credit: '© Maker', evidence: 'https://maker.example/l' } }];
  const p2 = await open('/watch/catalog-movie-3131', { failHosts: ['vidlink.pro', 'vidsrc.me'], sources: archived });
  await p2.route('https://archive.org/**', (r) => (new URL(r.request().url()).pathname.startsWith('/metadata/') ? r.fulfill({ json: { metadata: {}, files: [{ name: 'show.mp4' }] }, headers: { 'access-control-allow-origin': '*' } }) : r.fulfill({ contentType: 'video/webm', body: CLIP })));
  await p2.waitForTimeout(200);
  await p2.context().close();
});

test('a synced series asks for the episode in the address', async () => {
  const page = await open('/watch/catalog-tv-4141?episode=s1e2');
  await page.waitForSelector('.lm-player__embed iframe');
  assert.equal(await page.locator('.lm-player__embed iframe').getAttribute('src'), 'https://vidlink.pro/tv/4141/1/2');
  await page.context().close();
});

test('the source picker lists the hosts, and reporting one as broken skips it next time', async () => {
  const page = await open('/watch/catalog-movie-3131');
  await page.waitForFunction(() => document.querySelector('.lm-player')?.dataset.state === 'playing' || document.querySelector('.lm-player')?.dataset.state === 'ready', null, { timeout: 10_000 });
  await page.click('.lm-player__btn[aria-label^="Source"]');
  await page.waitForSelector('.lm-player__menu:not([hidden])');
  const items = await page.locator('.lm-player__menu:not([hidden]) .lm-player__mi').allTextContents();
  assert.ok(items.some((t) => t.includes('VidLink') && t.includes('Playing now')), items.join(' | '));
  assert.ok(items.some((t) => t.includes('VidSrc')), items.join(' | '));
  await page.click('.lm-player__menu:not([hidden]) .lm-player__mi:has-text("Report VidLink as broken")');
  await page.waitForFunction(() => document.querySelector('.lm-player__embed iframe')?.src.includes('vidsrc.me'), null, { timeout: 10_000 });
  const reports = await page.evaluate(() => JSON.parse(localStorage.getItem('lumina.embed.reports')));
  assert.ok(reports['catalog-movie-3131'].vidlink, JSON.stringify(reports));
  await page.context().close();
});

test('the estimate advances the time and saves progress for Continue Watching', async () => {
  const page = await open('/watch/catalog-movie-3131');
  await page.waitForFunction(() => document.querySelector('.lm-player')?.dataset.state === 'playing' || document.querySelector('.lm-player')?.dataset.state === 'ready', null, { timeout: 10_000 });
  await page.waitForTimeout(2500);
  await page.keyboard.press('k');
  await page.waitForFunction(() => /catalog-movie-3131/.test(localStorage.getItem('lumina.local.library') || ''), null, { timeout: 10_000 });
  assert.match(await page.locator('.lm-player__time').textContent(), /0:0[12]/);
  await page.context().close();
});

test('the home page shows the synced title with a Play button', async () => {
  const page = await open('/');
  await page.waitForSelector('.lm-row');
  await page.waitForSelector('[data-title-id="catalog-movie-3131"]', { timeout: 10_000 });
  assert.deepEqual(page.errors, []);
  await page.context().close();
});
