// E2E harness: a Lumina server on a temp database (server mode) and a plain static file
// server over the repository (Preview mode, like GitHub Pages), plus a Chromium browser.
import { createReadStream, existsSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createServer } from 'node:http';
import { extname, join, normalize } from 'node:path';
import { chromium } from 'playwright';
import { startTestServer } from '../helpers/server.js';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.jpg': 'image/jpeg', '.woff2': 'font/woff2', '.m3u8': 'application/vnd.apple.mpegurl', '.ts': 'video/mp2t', '.vtt': 'text/vtt' };

export async function startStaticServer() {
  const server = createServer((req, res) => {
    // URL paths always start with '/', which path.join would treat as a root on Windows.
    let p = normalize(decodeURIComponent(new URL(req.url, 'http://x').pathname)).replace(/^(\.\.[/\\])+/, '').replace(/^[/\\]+/, '');
    if (p === '' || p.endsWith('/') || p.endsWith('\\')) p += 'index.html';
    const file = join(ROOT, p);
    if (!file.startsWith(ROOT) || !existsSync(file) || statSync(file).isDirectory()) {
      res.writeHead(404, { 'Content-Type': 'text/html' }).end('<h1>404</h1>');
      return;
    }
    res.writeHead(200, { 'Content-Type': TYPES[extname(file)] || 'application/octet-stream' });
    createReadStream(file).pipe(res);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { base: `http://127.0.0.1:${server.address().port}`, close: () => new Promise((r) => server.close(r)) };
}

export async function startBrowser() {
  // CHROME_PATH lets a machine without Playwright's own download use a system Chrome (same engine).
  return chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {});
}

/**
 * New page. options: { skipIntro = true, viewport, reducedMotion, cookies: [{name, value}], base }
 * Collects console errors and page errors in page.errors.
 */
export async function newPage(browser, { base, skipIntro = true, skipWho = true, viewport = { width: 1440, height: 900 }, reducedMotion = 'no-preference', cookies = [] } = {}) {
  const context = await browser.newContext({ viewport, ignoreHTTPSErrors: true, reducedMotion });
  // Only the top document: a cross-origin frame (embed players, error pages) has no access to this origin's storage.
  if (skipIntro) await context.addInitScript(() => { if (window === window.top) localStorage.setItem('lumina.introSeen', '1'); });
  // "Who's watching?" opens each browser session; most tests start past it.
  if (skipWho) await context.addInitScript(() => { if (window === window.top) sessionStorage.setItem('lumina.identityChosen', '1'); });
  if (cookies.length) await context.addCookies(cookies.map((c) => ({ ...c, url: base })));
  // External media/font hosts are unreachable in CI sandboxes; fail them fast.
  await context.route(/^https?:\/\/(?!127\.0\.0\.1)/, (route) => route.abort());
  // The live catalog service is never part of a test; tests/e2e/full-catalog.test.js has its own.
  await context.route('**/data/catalog-service.json', (route) => route.fulfill({ json: { service: null } }));
  const page = await context.newPage();
  page.errors = [];
  page.on('pageerror', (e) => page.errors.push(e.message));
  page.on('console', (m) => {
    if (m.type() === 'error' && !/Failed to load resource|net::ERR_FAILED/.test(m.text())) page.errors.push(m.text());
  });
  return page;
}

/** Server-mode app + helpers from tests/helpers/server.js. */
export async function startApp() {
  return startTestServer();
}

/** Cookie for a user created with t.userClient(). */
export function sessionCookie(client) {
  return { name: 'lumina_sid', value: client.jar.get('lumina_sid') };
}

/**
 * Runs `action` (a click, a submit, a goto) and waits until the router has rendered a NEW view
 * for `pageName` (body[data-page]). Waiting on the hash or on a selector alone races the
 * router: the hash changes before the view renders, and the previous view's markup can still
 * match. Views present before the action are marked stale, so only a fresh render counts.
 */
export async function freshView(page, pageName, action) {
  await page.evaluate(() => {
    for (const v of document.querySelectorAll('#main > .lm-view')) v.dataset.stale = '1';
  });
  await action();
  await page.waitForFunction((name) => {
    const v = document.querySelector('#main > .lm-view');
    return !!v && !v.dataset.stale && document.body.dataset.page === name;
  }, pageName);
}

/** page.goto() that resolves once the router has rendered the destination view. */
export function gotoView(page, url, pageName) {
  return freshView(page, pageName, () => page.goto(url));
}
