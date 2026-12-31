// From catalog entry to moving picture on static hosting: a protected video at an external host,
// signed by the real playback service code, played from a stand-in CDN that refuses any request
// without a valid, unexpired token. The film is one of Lumina's own originals.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { chromium } from 'playwright';
import worker from '../../workers/playback/index.js';
import { startStaticServer, newPage } from './helpers.js';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const KEY = 'stand-in-cdn-key';
const id = (n) => `1a2b3c4d-0000-4000-8000-00000000000${n}`;
const VIDEOS = { [id(1)]: 'hanami', [id(2)]: 'garden-hours-s1e1', [id(3)]: 'garden-hours-s1e2' };
const CODE = 'moonlit garden 2026';
const TYPES = { m3u8: 'application/vnd.apple.mpegurl', ts: 'video/mp2t', vtt: 'text/vtt' };
let stat;
let browser;

before(async () => {
  stat = await startStaticServer();
  browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'], ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}) });
});
after(async () => {
  await browser?.close();
  await stat?.close();
});

async function setUp({ protectedBy = 'service', code = CODE } = {}) {
  const library = JSON.parse(readFileSync(join(ROOT, 'data/library.json'), 'utf8'));
  library.titles.find((t) => t.id === 'arrival').videoSource = `bunny:${id(1)}`;
  library.titles.find((t) => t.id === 'dark').seasons[0].episodes = [{ number: 1, title: 'Secrets', videoSource: `bunny:${id(2)}` }, { number: 2, title: 'Lies', videoSource: `bunny:${id(3)}` }];
  const page = await newPage(browser, { base: stat.base });
  const log = { signed: 0, refused: 0, served: 0, firstExpires: false };
  await page.route('**/data/library.json', (r) => r.fulfill({ json: library }));
  await page.route('**/data/playback.json', (r) => r.fulfill({ json: protectedBy === 'service' ? { service: 'https://play.test' } : protectedBy === 'public' ? { service: null, hosts: { bunny: 'vz-test.b-cdn.net' } } : { service: null, hosts: {} } }));
  await page.route('https://play.test/**', async (r) => {
    const req = r.request();
    const real = globalThis.fetch;
    globalThis.fetch = async () => Response.json(library);
    try {
      const res = await worker.fetch(new Request(req.url(), { method: req.method(), headers: { ...req.headers(), origin: stat.base }, body: req.method() === 'POST' ? req.postData() : undefined }), {
        SITE_URL: stat.base, ALLOWED_ORIGINS: stat.base, BUNNY_HOSTNAME: 'vz-test.b-cdn.net', BUNNY_TOKEN_KEY: KEY, VIEWER_CODES: code || '', PUBLIC_PLAYBACK: code ? '' : 'true',
      });
      if (res.status === 200) log.signed++;
      await r.fulfill({ status: res.status, headers: Object.fromEntries(res.headers), body: Buffer.from(await res.arrayBuffer()) });
    } finally {
      globalThis.fetch = real;
    }
  });
  await page.route('https://vz-test.b-cdn.net/**', (r) => {
    let path = new URL(r.request().url()).pathname;
    const m = /^\/bcdn_token=HS256-([\w-]+)&expires=(\d+)&token_path=([^/]+)(\/.*)$/.exec(path);
    const cors = { 'Access-Control-Allow-Origin': '*' };
    if (protectedBy === 'service') {
      const dir = m && decodeURIComponent(m[3]);
      const good = m && m[1] === createHmac('sha256', KEY).update(`${dir}${m[2]}token_path=${dir}`).digest('base64url') && m[4].startsWith(dir) && Number(m[2]) > Date.now() / 1000;
      // Stands in for a long film: the first address runs out after the opening segment.
      if (good && log.firstExpires && log.signed === 1 && /seg_00[1-9]/.test(path)) { log.refused++; return r.fulfill({ status: 403, headers: cors }); }
      if (!good) { log.refused++; return r.fulfill({ status: 403, headers: cors }); }
      path = m[4];
    }
    const [, video, ...rest] = path.split('/');
    const file = join(ROOT, 'media/originals', VIDEOS[video] || 'none', rest.join('/').replace(/^playlist\.m3u8$/, 'master.m3u8'));
    if (!existsSync(file)) return r.fulfill({ status: 404, headers: cors });
    log.served++;
    return r.fulfill({ headers: { ...cors, 'Content-Type': TYPES[file.split('.').pop()] }, body: readFileSync(file) });
  });
  return { page, log };
}

const playing = (page, t = 0.5) => page.waitForFunction((min) => { const v = document.querySelector('.lm-player video'); return v && !v.paused && v.videoWidth > 0 && v.currentTime > min; }, t, { timeout: 20_000 });

test('a connected title gets Play, asks for the access code once, and plays a signed stream', async () => {
  const { page, log } = await setUp();
  await page.goto(`${stat.base}/#/title/arrival`);
  await page.click('.lm-detail__actions a:has-text("Play")');
  await page.fill('dialog[open] input[name=code]', 'not the right code');
  await page.click('dialog[open] button[type=submit]');
  await page.waitForSelector('dialog[open] .lm-form-error:has-text("not valid")');
  await page.fill('dialog[open] input[name=code]', CODE);
  await page.click('dialog[open] button[type=submit]');
  await playing(page);
  assert.equal(await page.textContent('.lm-player__title'), 'Arrival');
  assert.ok(log.served > 2 && log.refused === 0, JSON.stringify(log));
  await page.reload();
  await playing(page);
  assert.equal(await page.locator('dialog[open]').count(), 0, 'the code is remembered');
  assert.deepEqual(page.errors, []);
  await page.context().close();
});

test('when the address expires mid-film the player gets a new one and carries on', async () => {
  const { page, log } = await setUp({ code: null });
  log.firstExpires = true;
  await page.goto(`${stat.base}/#/watch/arrival`);
  await playing(page, 6); // past the opening segment
  assert.ok(log.refused > 0 && log.signed === 2, JSON.stringify(log));
  assert.equal(await page.locator('.lm-player__error:not([hidden])').count(), 0);
  await page.context().close();
});

test('series: next episode, resume and a real Continue Watching card', async () => {
  const { page } = await setUp({ code: null });
  await page.goto(`${stat.base}/#/title/dark`);
  await page.waitForSelector('.lm-episodes');
  await page.click('.lm-detail__actions a:has-text("Play S1:E1")');
  await playing(page, 1);
  await page.keyboard.press('n');
  await page.waitForFunction(() => /Lies/.test(document.querySelector('.lm-player__subtitle')?.textContent || ''));
  await playing(page, 1);
  // The clip is too short to count as started, so leave the player and record a longer viewing.
  await page.goto(`${stat.base}/#/my-list`);
  await page.waitForFunction(() => !document.querySelector('.lm-player'));
  await page.evaluate(() => {
    const l = JSON.parse(localStorage.getItem('lumina.local.library'));
    l.progress['dark::dark-s1e2'] = { titleId: 'dark', episodeId: 'dark-s1e2', positionS: 1200, durationS: 2600, completed: false, updatedAt: new Date().toISOString() };
    localStorage.setItem('lumina.local.library', JSON.stringify(l));
  });
  await page.goto('about:blank');
  await page.goto(`${stat.base}/#/`);
  await page.waitForSelector('.lm-hero__title');
  await page.evaluate(() => document.querySelector('[data-row="continue"]').fill());
  const cards = page.locator('[data-row="continue"] .lm-card');
  assert.equal(await cards.count(), 1, 'sample cards give way to real progress');
  assert.equal(await cards.first().locator('.lm-card__link').getAttribute('href'), '#/watch/dark?episode=dark-s1e2');
  await page.context().close();
});

test('a public video needs only the host name; without any set-up the player says so', async () => {
  const pub = await setUp({ protectedBy: 'public' });
  await pub.page.goto(`${stat.base}/#/watch/arrival`);
  await playing(pub.page);
  await pub.page.context().close();
  const none = await setUp({ protectedBy: 'nothing' });
  await none.page.goto(`${stat.base}/#/watch/arrival`);
  await none.page.waitForSelector('.lm-player__error h2:has-text("Not ready to play yet")');
  // A title with no video at all never reaches a player with controls.
  await none.page.goto(`${stat.base}/#/watch/inception`);
  await none.page.waitForSelector('.lm-player__error h2:has-text("Not available to stream yet")');
  await none.page.context().close();
});
