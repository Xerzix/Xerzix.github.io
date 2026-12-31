// A catalog of 2,000 titles on static hosting: the front page does not wait for the whole file,
// and search, title pages and rows still see every title once it has arrived.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { startBrowser, startStaticServer, newPage } from './helpers.js';

const library = JSON.parse(readFileSync(new URL('../../data/library.json', import.meta.url), 'utf8'));
for (let i = 0; i < 2000; i++) library.titles.push({ ...library.titles[i % 49], id: `extra-${i}`, title: `Extra Title ${i}`, sections: [], featured: false, recentlyAdded: i === 1999, sampleProgress: undefined });
const text = JSON.stringify(library);
const SEED_SNAPSHOT = (() => { const c = JSON.parse(readFileSync(new URL('../../data/catalog.json', import.meta.url), 'utf8')); return { ...c, titles: (c.titles || []).filter((t) => !t.catalog) }; })();
let stat;
let proxy;
let browser;
let finish;
before(async () => {
  stat = await startStaticServer();
  browser = await startBrowser();
  // Passes everything through, but holds back the second part of the catalog until told.
  proxy = createServer(async (req, res) => {
    if (req.url.startsWith('/data/library.json')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.write(text.slice(0, 200_000));
      await new Promise((r) => { finish = r; });
      return res.end(text.slice(200_000));
    }
    if (req.url.startsWith('/data/catalog.json')) {
      // Seed titles only: the synced snapshot would add rows the checks below do not expect.
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify(SEED_SNAPSHOT));
    }
    const r = await fetch(stat.base + req.url);
    res.writeHead(r.status, { 'Content-Type': r.headers.get('content-type') });
    return res.end(Buffer.from(await r.arrayBuffer()));
  });
  await new Promise((r) => proxy.listen(0, '127.0.0.1', r));
});
after(async () => {
  await browser?.close();
  proxy.closeAllConnections();
  await new Promise((r) => proxy.close(r));
  await stat?.close();
});

test('the front page appears before the catalog has finished downloading', async () => {
  const base = `http://127.0.0.1:${proxy.address().port}`;
  const page = await newPage(browser, { base });
  await page.goto(base);
  await page.waitForSelector('.lm-hero__title');
  assert.equal(await page.locator('.lm-row').count(), 7);
  const recent = page.locator('[data-row="recent"] li');
  await page.evaluate(() => document.querySelector('[data-row="recent"]').fill());
  assert.equal(await recent.count(), 9);
  finish();
  // The very last title is marked as recently added: the row picks it up without a reload.
  await page.waitForFunction(() => { const r = document.querySelector('[data-row="recent"]'); r.fill(); return r.querySelectorAll('li').length === 10; });
  await page.goto(`${base}/#/title/extra-1500`);
  await page.waitForSelector('.lm-detail__title:has-text("Extra Title 1500")');
  await page.goto(`${base}/#/search?q=${encodeURIComponent('extra title 1777')}`);
  await page.waitForSelector('.lm-srch__results a[href="#/title/extra-1777"]');
  await page.goto(`${base}/#/movies`);
  await page.waitForSelector('.lm-grid .lm-card');
  assert.ok(await page.locator('.lm-grid .lm-card').count() <= 24, 'browse pages stay paged');
  assert.deepEqual(page.errors, []);
  await page.context().close();
});
