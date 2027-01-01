// The full catalogue as a visitor of the static site sees it: the page talks to the real catalog
// service (workers/catalog), which talks to a stand-in for TMDB with 42,000 titles.
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import worker from '../../workers/catalog/index.js';
import { calls, control, fakeTmdb, library, ratingOf, startFakeTmdb, TOKEN } from '../helpers/fake-tmdb.js';
import { config } from '../../server/config.js';
import { gotoView, newPage, sessionCookie, startApp, startBrowser, startStaticServer } from './helpers.js';

const PIXEL = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const CLIP = readFileSync(new URL('../../media/test-fixtures/progressive/p360.webm', import.meta.url));
const SEED_SNAPSHOT = (() => { const c = JSON.parse(readFileSync(new URL('../../data/catalog.json', import.meta.url), 'utf8')); return { ...c, titles: (c.titles || []).filter((t) => !t.catalog) }; })();
const SERVICE = 'https://catalog.test';
const movies = library.filter((t) => t.type === 'movie');
const shows = library.filter((t) => t.type === 'series');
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
beforeEach(() => {
  control.mode = 'ok';
  calls.length = 0;
});

async function open(path, options = {}) {
  const page = await newPage(browser, { base: stat.base, ...options });
  page.posters = new Set();
  await page.route('https://image.tmdb.org/**', (r) => {
    page.posters.add(r.request().url());
    r.fulfill({ contentType: 'image/png', body: PIXEL });
  });
  await page.route('**/data/catalog-service.json', (r) => r.fulfill({ json: { service: options.service === undefined ? SERVICE : options.service } }));
  // The free films are a list of made-up ones here, and the Archive is a stand-in with one short clip.
  await page.route('**/data/free-sources.json', (r) => r.fulfill({ json: { checkedAt: '2026-12-30', movies: options.sources || [], shows: options.shows || [] } }));
  // The snapshot holds synced titles from the catalog-sync workflow; these tests are about the
  // seed titles and the full-catalogue service, so serve the seed titles only.
  await page.route('**/data/catalog.json', (r) => r.fulfill({ json: options.snapshot || SEED_SNAPSHOT }));
  page.archive = [];
  await page.route('https://archive.org/**', (r) => {
    const { pathname } = new URL(r.request().url());
    page.archive.push(pathname);
    if (pathname.startsWith('/metadata/')) return r.fulfill({ json: options.removed ? {} : { metadata: {}, files: [{ name: 'the film.mp4' }] }, headers: { 'access-control-allow-origin': '*' } });
    return r.fulfill({ contentType: 'video/webm', body: CLIP });
  });
  // Commons is one too; `options.stop` makes its videos fail.
  page.commons = [];
  await page.route('https://commons.wikimedia.org/**', (r) => {
    page.commons.push(new URL(r.request().url()).searchParams.get('titles'));
    return r.fulfill({ json: { query: { pages: [options.removed ? { missing: true } : { imageinfo: [{ size: 1 }] }] } }, headers: { 'access-control-allow-origin': '*' } });
  });
  await page.route('https://upload.wikimedia.org/**', (r) => {
    page.commons.push(new URL(r.request().url()).pathname);
    return options.stop ? r.fulfill({ status: 404, body: '' }) : r.fulfill({ contentType: 'video/webm', body: CLIP });
  });
  await page.route(`${SERVICE}/**`, async (r) => {
    const real = globalThis.fetch;
    globalThis.fetch = (url, init) => (String(url).startsWith('https://api.themoviedb.org') ? fakeTmdb(url, init) : real(url, init));
    const res = await worker.fetch(new Request(r.request().url(), { headers: { Origin: 'https://xerzix.github.io' } }), { TMDB_API_TOKEN: TOKEN }, { waitUntil() {} });
    globalThis.fetch = real;
    await r.fulfill({ status: res.status, headers: { ...Object.fromEntries(res.headers), 'access-control-allow-origin': '*' }, body: await res.text() });
  });
  await page.goto(`${stat.base}/#${path}`);
  return page;
}
const cards = (page) => page.locator('.lm-feed > li');
const atLeast = (page, n) => page.waitForFunction((x) => document.querySelectorAll('.lm-feed > li').length >= x, n);
const bottom = (page) => page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
const statusText = (page) => page.locator('.lm-disc-count').first().textContent();
const noOverflow = async (page) => assert.ok(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth) <= 0, 'the page never scrolls sideways');

test('Movies: Lumina’s titles first, then page after page as you scroll', async () => {
  const page = await open('/movies');
  await atLeast(page, movies.length + 1);
  const first = await page.$$eval('.lm-feed > li .lm-card', (els, n) => els.slice(0, n).map((e) => e.dataset.titleId), movies.length);
  for (const t of movies) assert.ok((await page.locator(`.lm-feed [data-title-id="${t.id}"]`).count()) === 1, t.id);
  assert.ok(first.every(Boolean));
  assert.match(await page.locator('.lm-disc-head__sub').textContent(), /More than 20,000 films\. Scroll through the first 10,000/);
  for (let i = 0; i < 4; i++) {
    const n = await cards(page).count();
    await bottom(page);
    await atLeast(page, n + 1);
  }
  await atLeast(page, 100);
  assert.match(await statusText(page), /Showing \d+ of 10,000 films · page \d+ of 500/);
  const ids = await page.$$eval('.lm-feed .lm-card', (els) => els.map((e) => e.dataset.titleId || e.dataset.catalog));
  assert.equal(new Set(ids).size, ids.length, 'no title twice');
  const card = page.locator('.lm-feed [data-catalog="movie:9"]');
  assert.match(await card.locator('.lm-card__title').textContent(), /^Film \d+$/);
  assert.match(await card.locator('.lm-card__sub').textContent(), /^\d{4} · [A-Z]/);
  assert.match(await card.locator('.lm-card__badges .lm-tmdb-score').textContent(), /^\d+\.\d$/);
  assert.deepEqual(page.errors, []);
  await page.context().close();
});

test('posters load as they come near, not all at once', async () => {
  const page = await open('/movies?page=2');
  await atLeast(page, 20);
  await page.waitForFunction(() => document.querySelector('.lm-feed img') && !document.querySelector('.lm-feed img').hasAttribute('data-loading'));
  for (let i = 0; i < 6; i++) {
    const n = await cards(page).count();
    await bottom(page);
    await atLeast(page, n + 1);
  }
  const shown = await page.evaluate(() => [...document.querySelectorAll('.lm-feed img')].every((i) => i.loading === 'lazy' && i.srcset));
  assert.ok(shown);
  assert.equal(await page.locator('.lm-feed .lm-artfb').count(), 0);
  await page.context().close();
});

test('scrolling pauses after ten pages so the footer can be reached; Load more goes on', async () => {
  const page = await open('/tv?page=5');
  await atLeast(page, 20);
  for (let i = 0; i < 14; i++) {
    await bottom(page);
    await page.waitForTimeout(120);
  }
  const n = await cards(page).count();
  assert.ok(n <= 200, `${n} titles without asking`);
  await page.getByRole('button', { name: 'Load more' }).click();
  await atLeast(page, n + 1);
  await page.context().close();
});

test('Go to page reaches the last page there is', async () => {
  const page = await open('/movies');
  await atLeast(page, movies.length + 1);
  await page.getByLabel('Go to page').fill('9999');
  await page.getByRole('button', { name: 'Go', exact: true }).click();
  await page.waitForFunction(() => /the end of this list · page 500 of 500/.test(document.querySelector('.lm-disc-count')?.textContent));
  assert.match(page.url(), /page=500/);
  assert.equal(await cards(page).count(), 20);
  await page.context().close();
});

test('genres, lists, years and sorting combine, and the address remembers them', async () => {
  const page = await open('/movies');
  await atLeast(page, movies.length + 1);
  await page.locator('.lm-disc-toolbar [data-value="Horror"]').click();
  await page.waitForFunction(() => /in Horror/.test(document.querySelector('.lm-disc-head__sub').textContent));
  await bottom(page);
  await atLeast(page, 40);
  const subs = await page.$$eval('.lm-feed [data-catalog] .lm-card__sub', (els) => els.map((e) => e.textContent));
  assert.ok(subs.length > 10 && subs.every((s) => s.includes('Horror')), subs[0]);
  await page.getByLabel('Years').selectOption('1980-1989');
  await page.getByLabel('Sort by').selectOption('newest');
  await page.waitForFunction(() => { const s = [...document.querySelectorAll('.lm-feed [data-catalog] .lm-card__sub')]; return s.length >= 10 && s.every((e) => /^198\d/.test(e.textContent)); });
  const years = await page.$$eval('.lm-feed .lm-card__sub', (els) => els.map((e) => parseInt(e.textContent, 10)));
  assert.deepEqual(years, [...years].sort((a, b) => b - a));
  assert.match(page.url(), /#\/movies\?sort=newest&years=1980-1989&genre=Horror$/);
  await page.reload();
  await atLeast(page, 10);
  assert.equal(await page.locator('.lm-disc-toolbar [data-value="Horror"]').getAttribute('aria-pressed'), 'true');
  await page.locator('[data-list="classics"]').click();
  await page.waitForFunction(() => { const s = [...document.querySelectorAll('.lm-feed .lm-card__sub')]; return s.length >= 10 && s.every((e) => parseInt(e.textContent, 10) < 1980); });
  assert.deepEqual(page.errors, []);
  await page.context().close();
});

test('TV Shows: a series page keeps its seasons and episodes together', async () => {
  const page = await open('/tv');
  await atLeast(page, shows.length + 1);
  for (const t of shows) assert.equal(await page.locator(`.lm-feed [data-title-id="${t.id}"]`).count(), 1, t.id);
  await page.locator('.lm-feed [data-catalog] .lm-card__link').first().press('Enter');
  await page.waitForSelector('.lm-episode');
  assert.match(await page.locator('.lm-detail__title').textContent(), /^Show \d+$/);
  assert.match(await page.locator('.lm-detail__hero .lm-meta').textContent(), /2 seasons/);
  assert.equal(await page.locator('.lm-episode').count(), 8);
  await page.getByLabel('Season').selectOption('2');
  await page.waitForSelector('text=1. Part 1 of season 2');
  assert.match(await page.locator('.lm-detail__notice').textContent(), /Coming soon/);
  assert.equal(await page.locator('a[href^="#/watch/"]').count(), 0, 'nothing to play without a video');
  assert.deepEqual(page.errors, []);
  await page.context().close();
});

test('Back returns to the same place in the list', async () => {
  const page = await open('/movies');
  await atLeast(page, movies.length + 1);
  for (let i = 0; i < 3; i++) {
    const n = await cards(page).count();
    await bottom(page);
    await atLeast(page, n + 1);
  }
  const link = page.locator('.lm-feed [data-catalog] .lm-card__link').nth(40);
  await link.scrollIntoViewIfNeeded();
  const href = await link.getAttribute('href');
  const n = await cards(page).count();
  await link.press('Enter');
  await page.waitForSelector('.lm-tmdb-detail');
  await page.goBack();
  await atLeast(page, n);
  await page.waitForFunction((h) => { const r = document.querySelector(`.lm-feed a[href="${h}"]`)?.getBoundingClientRect(); return r && r.bottom > 0 && r.top < innerHeight; }, href);
  await page.context().close();
});

test('Search covers the whole catalogue, past the first page, with genre and year filters', async () => {
  const page = await open('/search?q=film%20299');
  await atLeast(page, 20);
  const found = await page.locator('.lm-feed .lm-card__title').allTextContents();
  assert.ok(found.every((t) => t.startsWith('Film 299')), 'part of a title is enough');
  await bottom(page);
  await atLeast(page, 40);
  // "Film 27123" is far outside anything the front page or the first pages show.
  const box = page.locator('.lm-srch__input');
  await box.fill('film 27123');
  await page.waitForFunction(() => { const c = [...document.querySelectorAll('.lm-feed .lm-card__title')]; return c.length === 1 && c[0].textContent === 'Film 27123'; });
  await box.fill('interstellar');
  await page.waitForSelector('.lm-srch__results [data-title-id="interstellar"]');
  await page.waitForSelector('text=Everything that matches is shown above.');
  await page.goto(`${stat.base}/#/search?q=film&type=movie&genres=Horror&yearFrom=1980&yearTo=1989`);
  await page.waitForFunction(() => { const s = [...document.querySelectorAll('.lm-feed .lm-card__sub')]; return s.length >= 5 && s.every((e) => /^198\d/.test(e.textContent)); });
  await box.fill('zzzz nothing');
  await page.waitForSelector('text=No results for “zzzz nothing”');
  assert.deepEqual(page.errors, []);
  await page.context().close();
});

test('the search box suggests titles from the full catalogue', async () => {
  const page = await open('/');
  await page.waitForSelector('.lm-hero__title');
  await page.keyboard.press('/');
  await page.locator('.lm-search__input').fill('film 2712');
  const option = page.locator('.lm-suggestion', { hasText: 'Film 27120' });
  await option.click();
  await page.waitForSelector('.lm-detail__title:has-text("Film 27120")');
  await page.context().close();
});

test('phones: two or more posters across, scrolling loads more, nothing sticks out', async () => {
  for (const width of [320, 390]) {
    const page = await open('/movies', { viewport: { width, height: 800 } });
    await atLeast(page, movies.length + 1);
    await noOverflow(page);
    assert.ok(await page.evaluate(() => getComputedStyle(document.querySelector('.lm-feed')).gridTemplateColumns.split(' ').length) >= 2);
    const n = await cards(page).count();
    await bottom(page);
    await atLeast(page, n + 20);
    await noOverflow(page);
    assert.deepEqual(page.errors, []);
    await page.context().close();
  }
});

test('when the catalogue cannot be reached, Lumina’s titles stay and Load more tries again', async () => {
  control.mode = 'down';
  const page = await open('/movies');
  await page.waitForSelector('text=We couldn’t load more titles.');
  assert.equal(await cards(page).count(), await page.locator('.lm-feed .lm-card:not([data-catalog])').count());
  assert.ok(await cards(page).count() >= movies.length);
  control.mode = 'ok';
  await page.getByRole('button', { name: 'Load more' }).click();
  await page.waitForSelector('.lm-feed [data-catalog]');
  await page.context().close();
});

test('nothing names the data provider except About & Credits', async () => {
  const page = await open('/movies');
  await atLeast(page, movies.length + 1);
  const clean = async () => assert.doesNotMatch(await page.evaluate(() => document.body.innerText + [...document.querySelectorAll('main [aria-label], main [title]')].map((e) => `${e.getAttribute('aria-label')} ${e.title}`).join(' ')), /tmdb|movie database|\bapi\b|placeholder|undefined|NaN/i);
  await clean();
  await page.goto(`${stat.base}/#/catalog/movie/5`);
  await page.waitForSelector('.lm-tmdb-detail');
  await clean();
  await page.goto(`${stat.base}/#/catalog/movie/123456789`);
  await page.waitForSelector('text=Title not found');
  await clean();
  await page.context().close();
});

test('a catalogue address of one of Lumina’s own titles opens Lumina’s page', async () => {
  const page = await open(`/catalog/movie/${movies[0].tmdbId}`);
  await page.waitForSelector(`.lm-detail__title:has-text("${movies[0].title}")`);
  assert.match(page.url(), new RegExp(`#/title/${movies[0].id}$`));
  await page.context().close();
});

test('My List keeps a title from the full catalogue, with its poster, on this device', async () => {
  const page = await open('/movies');
  await page.waitForSelector('[data-catalog="movie:9"]');
  await page.locator('[data-catalog="movie:9"]').hover();
  await page.getByRole('button', { name: 'Add Film 9 to My List' }).click();
  await page.waitForSelector('text=Added “Film 9” to My List');
  await page.goto(`${stat.base}/#/catalog/tv/40`);
  await page.getByRole('button', { name: 'Add Show 40 to My List' }).click();
  await page.goto(`${stat.base}/#/title/interstellar`);
  await page.locator('.lm-detail [data-list-toggle="interstellar"]').first().click();
  await page.goto(`${stat.base}/#/my-list`);
  await page.waitForSelector('.lm-lib__grid [data-catalog]');
  const titles = () => page.locator('.lm-lib__grid .lm-card__title').allTextContents();
  assert.deepEqual(await titles(), ['Interstellar', 'Show 40', 'Film 9']);
  // Reloading asks the catalogue for nothing: the details were saved.
  calls.length = 0;
  await page.reload();
  await page.waitForSelector('.lm-lib__grid [data-catalog]');
  assert.equal(calls.length, 0);
  assert.match(await page.locator('.lm-lib__grid [data-catalog="movie:9"] img').getAttribute('src'), /p-movie-9\.jpg$/);
  await page.getByRole('button', { name: 'Remove Film 9 from My List' }).click();
  await page.waitForFunction(() => document.querySelectorAll('.lm-lib__grid .lm-card').length === 2);
  await page.getByRole('button', { name: 'Undo' }).click();
  await page.waitForFunction(() => document.querySelectorAll('.lm-lib__grid .lm-card').length === 3);
  assert.deepEqual(await titles(), ['Interstellar', 'Show 40', 'Film 9']);
  await page.locator('.lm-lib__grid [data-catalog="movie:9"] .lm-card__link').press('Enter');
  await page.waitForSelector('.lm-detail__title:has-text("Film 9")');
  // An address in the form of Lumina's own titles still finds it.
  await page.goto(`${stat.base}/#/title/catalog-tv-40`);
  await page.waitForSelector('.lm-detail__title:has-text("Show 40")');
  assert.deepEqual(page.errors, []);
  await page.context().close();
});

test('About & Credits shows the data provider’s logo, link and notices', async () => {
  const page = await open('/settings/about');
  const logo = page.locator('.lm-about__credit img');
  await logo.waitFor();
  assert.ok(await logo.evaluate((i) => i.decode().then(() => i.naturalWidth > 0)), 'the logo file loads');
  assert.equal(await page.locator('.lm-about__credit').getAttribute('href'), 'https://www.themoviedb.org/');
  const text = await page.locator('main').textContent();
  assert.match(text, /This website uses TMDB and the TMDB APIs but is not endorsed, certified, or otherwise approved by TMDB\./);
  assert.match(text, /This product uses the TMDB API but is not endorsed or certified by TMDB\./);
  await page.context().close();
});

test('a kids profile on the Lumina server only ever sees titles rated for it', async () => {
  const fake = await startFakeTmdb();
  const app = await startApp();
  const saved = { ...config.tmdb };
  Object.assign(config.tmdb, { token: TOKEN, apiKey: '', apiBase: fake.base });
  try {
    const child = await app.userClient({ maxAge: 7, displayName: 'Mika' });
    const page = await newPage(browser, { base: app.base, cookies: [sessionCookie(child)] });
    await page.route('https://image.tmdb.org/**', (r) => r.fulfill({ contentType: 'image/png', body: PIXEL }));
    const allowed = { movie: ['G'], tv: ['TV-Y'] };
    const check = async (min) => {
      await page.waitForFunction((n) => document.querySelectorAll('.lm-feed [data-catalog]').length >= n, min);
      for (const key of await page.$$eval('[data-catalog]', (els) => els.map((e) => e.dataset.catalog))) {
        const [type, id] = key.split(':');
        assert.ok(allowed[type].includes(ratingOf(type, Number(id))), key);
      }
    };
    await gotoView(page, `${app.base}/#/movies`, 'browse');
    await check(12);
    assert.match(await page.locator('.lm-disc-head__sub').textContent(), /Movies rated for Mika/);
    assert.equal(await page.locator('.lm-feed [data-catalog] .lm-badge--solid').first().textContent(), 'G');
    await gotoView(page, `${app.base}/#/tv`, 'browse');
    await check(12);
    await gotoView(page, `${app.base}/#/search?q=film`, 'search');
    await check(5);
    await gotoView(page, `${app.base}/#/catalog/movie/902`, 'title');
    await page.waitForSelector('text=Not available on this profile');
    await page.context().close();
  } finally {
    Object.assign(config.tmdb, saved);
    await app.close();
    await fake.close();
  }
});

// Made-up films of 1930 in the stand-in for TMDB: numbers 100, 199, 298 and so on.
const FREE = Array.from({ length: 60 }, (_, i) => 100 + i * 99);
const sources = FREE.map((id) => ({ tmdbId: id, title: `Film ${id}`, year: 1930, item: `film-${id}`, file: 'the film.mp4', seconds: 600, height: 360 }));
const playing = (page) => page.waitForFunction(() => document.querySelector('.lm-player video')?.currentTime > 0.2, null, { timeout: 20_000 });

test('“Ready to watch” lists the films with a verified source, and nothing else', async () => {
  const page = await open('/movies', { sources });
  await atLeast(page, movies.length + 1);
  // Lumina's own films with a video carry the mark too; no other title on this page does.
  assert.equal(await page.locator('.lm-feed [data-catalog] .lm-badge--ready').count(), 0);
  const own = await page.locator('.lm-feed .lm-badge--ready').count();
  assert.ok(own > 0);
  await page.click('[data-list="ready"]');
  await page.waitForFunction(() => document.querySelectorAll('.lm-feed [data-catalog] .lm-badge--ready').length >= 12);
  assert.match(page.url(), /list=ready/);
  assert.match(await page.locator('.lm-disc-head__sub').textContent(), new RegExp(`^${60 + own} films you can play now, free\\.$`));
  for (let i = 0; i < 40; i++) {
    if (await page.locator('.lm-disc-more button:visible', { hasText: 'Load more' }).count() === 0) break;
    await page.locator('.lm-disc-more button', { hasText: 'Load more' }).click();
    await page.waitForTimeout(150);
  }
  const shown = await page.$$eval('.lm-feed [data-catalog]', (els) => els.map((e) => e.dataset.catalog));
  const known = new Set(FREE.map((id) => `movie:${id}`));
  assert.ok(shown.every((k) => known.has(k)), 'only films with a source');
  // Titles with hardly any votes are left out of the list, so not every number shows.
  assert.ok(shown.length > 50, String(shown.length));
  assert.equal(await page.locator('.lm-feed .lm-card').count(), await page.locator('.lm-feed .lm-badge--ready').count());
  assert.deepEqual(page.archive, [], 'the Archive is not contacted for a list');
  assert.deepEqual(page.errors, []);
  await page.context().close();
});

test('a film with a verified source plays from the Archive, and is remembered', async () => {
  const page = await open('/catalog/movie/100', { sources });
  await page.waitForSelector('text=Ready to watch, free, from the Internet Archive.');
  assert.equal(await page.locator('.lm-facts a', { hasText: 'Internet Archive' }).getAttribute('href'), 'https://archive.org/details/film-100');
  assert.match(await page.locator('.lm-facts').textContent(), /Released in 1930\..*public domain in the United States/);
  await page.click('.lm-detail__actions a:has-text("Play")');
  await playing(page);
  assert.deepEqual([...new Set(page.archive)], ['/metadata/film-100', '/download/film-100/the%20film.mp4']);
  assert.equal(await page.getAttribute('.lm-player', 'data-engine'), 'progressive');
  // The player keeps a place once more than a second has been watched.
  await page.waitForFunction(() => document.querySelector('.lm-player video').currentTime > 1.5);
  await page.keyboard.press('k');
  await page.waitForFunction(() => /catalog-movie-100/.test(JSON.stringify(JSON.parse(localStorage.getItem('lumina.local.library')).history)));
  await page.goto(`${stat.base}/#/my-list/history`);
  await page.waitForSelector('.lm-hist__title[href="#/catalog/movie/100"]');
  // Half-way through, as the player would have saved it later on.
  await page.evaluate(() => {
    const key = 'lumina.local.library';
    const lib = JSON.parse(localStorage.getItem(key));
    lib.progress['catalog-movie-100::'] = { titleId: 'catalog-movie-100', episodeId: null, positionS: 300, durationS: 600, completed: false, updatedAt: new Date().toISOString() };
    localStorage.setItem(key, JSON.stringify(lib));
  });
  await page.goto(`${stat.base}/?x#/`);
  const card = page.locator('[data-title-id="catalog-movie-100"][data-variant="landscape"]');
  await page.waitForSelector('.lm-row');
  // Rows are drawn as they come near.
  await page.waitForFunction(() => { window.scrollBy(0, 400); return document.querySelector('[data-title-id="catalog-movie-100"][data-variant="landscape"]'); }, null, { polling: 150 });
  assert.equal(await card.locator('.lm-card__link').getAttribute('href'), '#/watch/catalog-movie-100');
  assert.equal(await page.locator('.lm-card[data-title-id^="catalog-"]').count(), 1, 'the rest of the front page is unchanged');
  await page.goto(`${stat.base}/#/catalog/movie/100`);
  await page.waitForSelector('.lm-detail__actions a:has-text("Resume")');
  assert.deepEqual(page.errors, []);
  await page.context().close();
});

test('a film the Archive has removed says so, and is not looked for anywhere else', async () => {
  const page = await open('/catalog/movie/100', { sources, removed: true });
  const asked = new Set();
  page.on('request', (r) => { if (r.resourceType() === 'media') asked.add(r.url()); });
  await page.click('.lm-detail__actions a:has-text("Play")');
  await page.waitForSelector('.lm-player__error h2:has-text("No longer available")');
  assert.deepEqual([...asked], []);
  assert.deepEqual(page.archive, ['/metadata/film-100']);
  await page.context().close();
});

test('a title without a verified source has no Play button, and its watch address refuses', async () => {
  const page = await open('/catalog/movie/101', { sources });
  await page.waitForSelector('text=Coming soon: this title does not have a video on Lumina yet.');
  assert.equal(await page.locator('.lm-detail__actions a', { hasText: /^(Play|Resume)/ }).count(), 0);
  await page.goto(`${stat.base}/#/watch/catalog-movie-101`);
  await page.waitForSelector('.lm-player__error h2:has-text("Not available to stream yet")');
  assert.deepEqual(page.archive, []);
  await page.goto(`${stat.base}/#/catalog/tv/900`);
  await page.waitForSelector('.lm-episode');
  assert.equal(await page.locator('a.lm-episode__link').count(), 0, 'episodes without a video are not links');
  await page.context().close();
});

// Series 900 of the stand-in, with two files: one of two episodes, one of a single episode.
const file = (name, more) => ({ file: name, dir: 'd/de', heights: [240, 480], mov: true, seconds: 1300, ...more });
const show = {
  tmdbId: 900, title: 'Series 900', year: 2001, provider: 'wikimedia-commons', licence: { name: 'CC BY 3.0', credit: '© Studio', evidence: 'https://studio.example/' },
  videos: [
    { season: 1, episodes: [{ number: 1, name: 'First' }, { number: 2, name: 'Second', at: 650 }], ...file('One.webm') },
    { season: 2, episodes: [{ number: 3, name: 'Third' }], ...file('Two.webm') },
  ],
};
const COPIES = '/wikipedia/commons/transcoded/d/de';

test('a series plays episode by episode, and only the episodes that have a video', async () => {
  const page = await open('/catalog/tv/900', { shows: [show] });
  await page.waitForSelector('text=3 episodes ready to watch, free, from Wikimedia Commons.');
  await page.waitForSelector('a.lm-episode__link');
  assert.deepEqual(await page.$$eval('a.lm-episode__link', (els) => els.map((e) => e.getAttribute('href'))), ['#/watch/catalog-tv-900?episode=s1e1', '#/watch/catalog-tv-900?episode=s1e2']);
  assert.equal(await page.locator('.lm-episode').count(), 8, 'the others stay listed');
  assert.match(await page.locator('.lm-facts').textContent(), /© Studio, licensed under CC BY 3\.0/);
  await page.click('.lm-detail__actions a:has-text("Play")');
  await playing(page);
  assert.deepEqual([...new Set(page.commons)], ['File:One.webm', `${COPIES}/One.webm/One.webm.480p.vp9.webm`]);
  assert.match(await page.locator('.lm-player').textContent(), /S1:E1 · First \/ Second/);
  await page.waitForFunction(() => document.querySelector('.lm-player video').currentTime > 1.2);
  // The next video in the series is in the next season; the player stays open.
  await page.keyboard.press('n');
  await page.waitForFunction(() => /episode=s2e3/.test(location.hash));
  await playing(page);
  assert.ok(page.commons.includes(`${COPIES}/Two.webm/Two.webm.480p.vp9.webm`));
  await page.waitForFunction(() => document.querySelector('.lm-player video').currentTime > 1.2);
  await page.keyboard.press('k');
  await page.waitForFunction(() => /catalog-tv-900::s2e3/.test(localStorage.getItem('lumina.local.library')));
  await page.goto(`${stat.base}/#/catalog/tv/900`);
  await page.waitForSelector('.lm-detail__actions a:has-text("Continue")');
  await page.waitForSelector('a.lm-episode__link[href$="s2e3"]'); // the season the viewer is in
  await page.goto(`${stat.base}/#/my-list/history`);
  await page.waitForSelector('.lm-hist__title[href="#/catalog/tv/900"]');
  assert.deepEqual(page.errors, []);
  await page.context().close();
});

test('the second episode in a file starts where it begins; one without a video is refused', async () => {
  const page = await open('/watch/catalog-tv-900?episode=s1e2', { shows: [show] });
  await page.waitForFunction(() => window.location.hash.includes('s1e2') && document.querySelector('.lm-player video')?.readyState > 0);
  const { resumeAt, episode } = await page.evaluate(async () => {
    const { api } = await import('./js/api/client.js');
    return api.catalog.playback('catalog-tv-900', { episodeId: 's1e2' });
  });
  assert.equal(resumeAt, 650);
  assert.equal(episode.id, 's1e1', 'both episodes are one video');
  await page.goto(`${stat.base}/#/watch/catalog-tv-900?episode=s1e5`);
  await page.waitForSelector('.lm-player__error h2:has-text("Not available to stream yet")');
  await page.context().close();
});

test('TV Shows: “Ready to watch” lists the series that play', async () => {
  const page = await open('/tv?list=ready', { shows: [show] });
  await page.waitForSelector('.lm-feed [data-catalog="tv:900"] .lm-badge--ready');
  const all = await page.locator('.lm-feed .lm-badge--ready').count(); // with Lumina's own
  assert.equal(await page.locator('.lm-disc-head__sub').textContent(), `${all} series with 3 episodes you can play now, free.`);
  assert.equal(await page.locator('.lm-feed [data-catalog]').count(), 1);
  assert.deepEqual(page.errors, []);
  await page.context().close();
});

test('newer films that are free lead “Ready to watch”, and the old ones follow', async () => {
  const newer = Array.from({ length: 23 }, (_, i) => ({ tmdbId: 5000 + i, title: `Film ${5000 + i}`, year: 1950, provider: 'wikimedia-commons', basis: 'not-renewed', ...file(`F${i}.webm`) }));
  const page = await open('/movies?list=ready', { sources: [...newer, ...sources] });
  await page.waitForSelector('.lm-feed [data-catalog]');
  await bottom(page);
  await page.waitForFunction(() => document.querySelector('.lm-feed [data-catalog="movie:5022"]') && document.querySelector('.lm-feed [data-catalog="movie:100"], .lm-feed [data-catalog="movie:199"]'));
  const order = await page.$$eval('.lm-feed [data-catalog]', (els) => els.map((e) => Number(e.dataset.catalog.split(':')[1])));
  assert.deepEqual(order.slice(0, 23), newer.map((m) => m.tmdbId));
  assert.ok(order.slice(23).every((id) => FREE.includes(id)));
  await page.goto(`${stat.base}/#/catalog/movie/5000`);
  await page.waitForSelector('text=Ready to watch, free, from Wikimedia Commons.');
  assert.match(await page.locator('.lm-facts').textContent(), /No renewal of its copyright was found/);
  assert.deepEqual(page.errors, []);
  await page.context().close();
});

test('a video that cannot be loaded says so, and only copies of the same file are tried', async () => {
  const page = await open('/watch/catalog-tv-900?episode=s2e3', { shows: [show], stop: true });
  await page.waitForSelector('.lm-player__error h2', { timeout: 30_000 });
  assert.ok(page.commons.slice(1).every((p) => p.startsWith(`${COPIES}/Two.webm/`)), page.commons.join());
  assert.deepEqual(page.archive, []);
  await page.context().close();
});

test('without a catalog service everything works as before', async () => {
  const page = await open('/movies', { service: null });
  await page.waitForSelector('.lm-grid .lm-card');
  assert.match(await page.locator('.lm-disc-head__sub').textContent(), /^\d+ films on Lumina\.$/);
  await page.goto(`${stat.base}/#/search?q=dune`);
  await page.waitForSelector('.lm-srch__results [data-title-id="dune-part-two"]');
  assert.equal(await page.locator('.lm-srch__more').count(), 0);
  assert.equal(calls.length, 0);
  assert.deepEqual(page.errors, []);
  await page.context().close();
});
