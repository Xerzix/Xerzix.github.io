// The front page as a visitor sees it on static hosting: every section, artwork and its
// fallback, hover details, navigation, phones, and no technical wording.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startBrowser, startStaticServer, newPage } from './helpers.js';

const PIXEL = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const ROWS = ['Lumina Selects', 'Recently Added', 'Trending Movies', 'Popular TV Shows', 'Popular Movies', 'Continue Watching', 'Recommended for You'];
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

async function openHome({ artwork = true, ...options } = {}) {
  const page = await newPage(browser, { base: stat.base, ...options });
  if (artwork) await page.route('https://image.tmdb.org/**', (r) => r.fulfill({ contentType: 'image/png', body: PIXEL }));
  await page.goto(`${stat.base}/`);
  await page.waitForSelector('.lm-hero__title');
  await page.evaluate(() => { for (const row of document.querySelectorAll('.lm-row')) row.fill(); });
  return page;
}

test('all sections appear in order; every card names its title, year, type and rating', async () => {
  const page = await openHome();
  assert.deepEqual(await page.locator('.lm-row h2').allTextContents(), ROWS);
  const cards = await page.$$eval('.lm-row[data-variant="poster"] .lm-card', (els) => els.map((e) => ({
    title: e.querySelector('.lm-card__title').textContent, sub: e.querySelector('.lm-card__sub').textContent, img: !!e.querySelector('.lm-card__art img'),
  })));
  assert.ok(cards.length >= 50);
  for (const c of cards) {
    assert.ok(c.title && c.img, c.title);
    assert.match(c.sub, /^(19|20)\d\d · (Movie|Series)(PG|PG-13|R|TV-14|TV-MA)$/, c.title);
  }
  assert.deepEqual(page.errors, []);
  await page.context().close();
});

test('nothing technical is visible on the front page; the artwork credit is in About & Credits', async () => {
  const page = await openHome();
  const text = await page.evaluate(() => document.body.innerText);
  assert.doesNotMatch(text, /tmdb|\btmb\b|\bapi\b|preview mode|static hosting|server|placeholder|undefined|null|NaN/i);
  await page.goto(`${stat.base}/#/settings/about`);
  await page.waitForSelector('.lm-about');
  assert.match(await page.textContent('main'), /This product uses the TMDB API but is not endorsed or certified by TMDB/);
  await page.context().close();
});

test('hovering a poster shows its description and View Details, which opens the title', async () => {
  const page = await openHome();
  const card = page.locator('[data-row="selects"] [data-title-id="severance"]');
  await card.scrollIntoViewIfNeeded();
  await card.hover();
  const details = card.getByRole('link', { name: 'View details: Severance' });
  await details.waitFor({ state: 'visible' });
  assert.match(await card.locator('.lm-card__synopsis').innerText(), /Lumon/);
  await details.click();
  await page.waitForSelector('.lm-seasons');
  assert.equal(await page.textContent('.lm-detail__title'), 'Severance');
  assert.match(await page.textContent('.lm-detail__notice'), /Coming soon/);
  assert.equal(await page.locator('a[href^="#/watch/severance"]').count(), 0);
  assert.deepEqual(page.errors, []);
  await page.context().close();
});

test('artwork that cannot load is replaced by a card that still names the title', async () => {
  const page = await openHome({ artwork: false });
  await page.waitForFunction(() => document.querySelectorAll('[data-row="selects"] .lm-artfb__title').length >= 5);
  const broken = await page.evaluate(() => [...document.images].filter((i) => i.complete && !i.naturalWidth).length);
  assert.equal(broken, 0);
  await page.context().close();
});

test('every navigation and See all link leads to a page with titles', async () => {
  const page = await openHome();
  const links = await page.$$eval('.lm-nav a, .lm-row .lm-see-all', (els) => [...new Set(els.map((a) => a.getAttribute('href')))]);
  assert.deepEqual(links.slice(0, 5), ['#/', '#/movies', '#/tv', '#/recently-added', '#/my-list']);
  for (const href of links.filter((x) => !['#/', '#/my-list'].includes(x))) {
    await page.goto(`${stat.base}/${href}`);
    await page.waitForFunction((h) => location.hash.startsWith(h) && document.querySelector('main .lm-card[data-title-id]'), href);
  }
  assert.deepEqual(page.errors, []);
  await page.context().close();
});

test('phones: rows swipe sideways, the page itself never does', async () => {
  for (const width of [320, 390, 768]) {
    const page = await openHome({ viewport: { width, height: 844 } });
    const r = await page.evaluate(() => {
      const track = document.querySelector('[data-row="popular-tv"] .lm-row__track');
      return { overflow: document.documentElement.scrollWidth - innerWidth, scrolls: track.scrollWidth > track.clientWidth, x: getComputedStyle(track).overflowX };
    });
    assert.ok(r.overflow <= 0, `${width}px overflows by ${r.overflow}`);
    assert.ok(r.scrolls && r.x === 'auto', `${width}px row scrolls`);
    await page.context().close();
  }
});
