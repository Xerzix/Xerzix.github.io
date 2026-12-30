// Reading the catalog while it downloads.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { LibraryScanner, readLibrary } from '../../js/core/library-stream.js';

const text = readFileSync(new URL('../../data/library.json', import.meta.url), 'utf8');
const tricky = JSON.stringify({ about: 'a "titles" note {', titles: [{ id: 'a', d: 'brace } quote \\" slash \\\\' }, { id: 'b', n: [{ x: { y: 1 } }], j: '将軍 é' }], after: { z: 1 } });

test('any way of cutting the file gives the same titles', () => {
  for (const [source, sizes] of [[text, [1000, 4096, 1e6]], [tricky, [1, 2, 3, 7]]]) {
    for (const size of sizes) {
      const s = new LibraryScanner();
      const out = [];
      for (let i = 0; i < source.length; i += size) out.push(...s.push(source.slice(i, i + size)));
      assert.deepEqual(out, JSON.parse(source).titles, `pieces of ${size}`);
    }
  }
});

test('the first titles are ready before the download ends; everything follows', async () => {
  const bytes = new TextEncoder().encode(text);
  let release;
  const gate = new Promise((r) => { release = r; });
  const body = new ReadableStream({ async start(c) { c.enqueue(bytes.slice(0, 20_000)); await gate; c.enqueue(bytes.slice(20_000)); c.close(); } });
  const { first, all } = readLibrary(new Response(body), 10);
  const early = await first;
  assert.ok(early.titles.length >= 10 && early.titles.length < 49 && !early.complete && early.addedAt);
  release();
  const done = await all;
  assert.deepEqual([done.titles.length, done.complete], [49, true]);
});

test('a small or damaged file is handled', async () => {
  assert.equal((await readLibrary(new Response(text), 150).first).complete, true);
  const bad = readLibrary(new Response('{"nothing": 1}'), 150);
  await assert.rejects(bad.all, /no "titles" list/);
  assert.equal(await bad.first, null);
});
