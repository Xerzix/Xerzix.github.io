// Static guards for the XSS and CSP rules in docs/ARCHITECTURE.md.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { scan } from '../../scripts/secret-scan.mjs';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
function files(dir, ext) {
  const out = [];
  for (const f of readdirSync(join(ROOT, dir))) {
    const p = join(ROOT, dir, f);
    if (statSync(p).isDirectory()) out.push(...files(join(dir, f), ext));
    else if (f.endsWith(ext)) out.push(join(dir, f));
  }
  return out;
}

// Files allowed to write HTML: the trusted legal-document importer (sanitised) and the
// offline render page used by scripts (not part of the site).
const ALLOW_HTML = new Set(['js/views/legal.js']);

test('no innerHTML / outerHTML / insertAdjacentHTML / document.write in app code', () => {
  const offenders = [];
  for (const f of [...files('js', '.js'), ...files('js', '.mjs')].filter((f) => !f.startsWith('js/vendor/'))) {
    if (ALLOW_HTML.has(f)) continue;
    const src = readFileSync(join(ROOT, f), 'utf8');
    if (/\.(innerHTML|outerHTML)\s*[+]?=|insertAdjacentHTML|document\.write\(/.test(src)) offenders.push(f);
  }
  assert.deepEqual(offenders, []);
});

test('HTML entry points have no inline scripts or inline event handlers (CSP script-src self)', () => {
  for (const f of ['index.html', 'admin.html']) {
    let src;
    try {
      src = readFileSync(join(ROOT, f), 'utf8');
    } catch {
      continue;
    }
    assert.ok(!/<script(?![^>]*\bsrc=)[^>]*>/i.test(src), `${f} has an inline <script>`);
    assert.ok(!/\son[a-z]+=/i.test(src), `${f} has an inline event handler`);
  }
});

test('no third-party API keys or tokens committed to client code', () => {
  for (const f of files('js', '.js').filter((f) => !f.startsWith('js/vendor/'))) {
    const src = readFileSync(join(ROOT, f), 'utf8');
    assert.ok(!/eyJhbGciOi|apikey=|sk-ant-|Bearer [A-Za-z0-9._-]{20,}/.test(src), f);
  }
});

test('no tracked file holds a credential', { skip: !existsSync(join(ROOT, '.git')) }, () => {
  assert.deepEqual(scan(), []);
});

test('files the browser downloads never mention a signing key or an access code setting', () => {
  for (const f of [...files('js', '.js'), 'data/library.json', 'data/playback.json', 'index.html']) {
    assert.doesNotMatch(readFileSync(join(ROOT, f), 'utf8'), /TOKEN_KEY|STREAM_JWK|VIEWER_CODES|SESSION_SECRET/, f);
  }
});

test('index.html sets a content security policy for static hosting', () => {
  const csp = /http-equiv="Content-Security-Policy" content="([^"]+)"/.exec(readFileSync(join(ROOT, 'index.html'), 'utf8'))?.[1] || '';
  for (const rule of ["script-src 'self'", "script-src 'self'", "object-src 'none'", "base-uri 'self'"]) assert.ok(csp.includes(rule), rule);
  // Frames are only for the embed hosts in js/core/embed-providers.js: plain https origins, never 'none' as long as one exists, never a wildcard.
  const frame = (csp.split(';').map((x) => x.trim()).find((x) => x.startsWith('frame-src')) || '').replace('frame-src', '').trim().split(/\s+/).filter(Boolean);
  assert.ok(frame.length >= 1, 'frame-src lists the embed hosts');
  for (const o of frame) assert.match(o, /^https:\/\/[a-z0-9-]+(\.[a-z0-9-]+)+$/i, o);
  assert.ok(!frame.includes("'none'") && !frame.includes('*') && !frame.includes('https:'));
});
