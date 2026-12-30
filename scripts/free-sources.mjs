// Looks after data/free-sources.json, the films of the full catalogue that Lumina can play.
//
//   npm run sources:check              asks the Internet Archive whether every film is still there
//   npm run sources:check -- --remove  … and takes the ones that are gone out of the file
//   npm run sources:find               looks for films that are old enough and not in the file yet
//   npm run sources:find -- --write    … and adds the ones it finds (look through them first)
//
// Both read descriptions only. No video file is ever downloaded, here or anywhere else.
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { PROVIDERS, sourceProblem, stillThere } from '../js/core/free-sources.js';
import { publicDomainThrough } from '../js/core/public-domain.js';
import { judge, normalize, titleKeys } from './lib/archive-match.mjs';

const FILE = fileURLToPath(new URL('../data/free-sources.json', import.meta.url));
const read = (name) => JSON.parse(readFileSync(new URL(`../data/${name}`, import.meta.url), 'utf8'));
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
const today = () => new Date().toISOString().slice(0, 10);

/** One film per line, so a change shows up as one line. */
export const format = (data) => `${JSON.stringify({ ...data, movies: undefined }, null, 2).replace(/\n}$/, '')},\n  "movies": [\n${data.movies.map((m) => `    ${JSON.stringify(m)}`).join(',\n')}\n  ]\n}\n`;

async function getJson(url, headers = {}) {
  for (let attempt = 1; ; attempt++) {
    try {
      const res = await fetch(url, { headers, signal: AbortSignal.timeout(30_000) });
      if (res.ok) return await res.json();
      if (res.status === 404) return null;
      throw new Error(`HTTP ${res.status}`);
    } catch (err) {
      if (attempt === 4) throw err;
      await pause(4000 * attempt);
    }
  }
}

/** → { ok, gone, unknown }, each a list of entries. */
export async function check(movies, { get = getJson, wait = 500 } = {}) {
  const result = { ok: [], gone: [], unknown: [] };
  for (const m of movies) {
    const source = { provider: 'internet-archive', ...m };
    const record = await get(PROVIDERS[source.provider].record(source)).catch(() => null);
    result[sourceProblem(source) ? 'gone' : stillThere(record, source)].push(m);
    await pause(wait);
  }
  return result;
}

/**
 * Films released from `from` to `to` that have a usable item and are not in `have`. The last
 * December is left out: a film first shown then may have been published the year after.
 */
export async function find({ service, origin, have, from, to, get = getJson, wait = 400 }) {
  const ask = (path) => get(`${service}${path}`, { Origin: origin });
  const found = [];
  for (let page = 1, pages = 1; page <= pages && page <= 500; page++) {
    const list = await ask(`/discover/movie?page=${page}&sort_by=popularity.desc&vote_count.gte=4&primary_release_date.gte=${from}-01-01&primary_release_date.lte=${to}-11-30`);
    pages = list.total_pages;
    for (const f of list.results) {
      if (have.has(f.id)) continue;
      const year = Number(f.release_date.slice(0, 4));
      const names = [...new Set([f.title, f.original_title])];
      const wanted = new Set(names.map(normalize));
      const q = `mediatype:movies AND year:[${year - 1} TO ${year + 1}] AND title:(${names.map((n) => `"${n.replace(/["\\]/g, ' ')}"`).join(' OR ')})`;
      const { response } = await get(`https://archive.org/advancedsearch.php?q=${encodeURIComponent(q)}&fl[]=identifier&fl[]=title&sort[]=downloads+desc&rows=8&output=json`);
      const items = response.docs.filter((d) => titleKeys(d.title).some((k) => wanted.has(k)));
      if (items.length) {
        const d = await ask(`/movie/${f.id}?append_to_response=credits`);
        const film = { title: f.title, year, runtimeMin: d.runtime, directors: d.credits.crew.filter((c) => c.job === 'Director').map((c) => c.name) };
        for (const { identifier } of items) {
          const verdict = judge(await get(`https://archive.org/metadata/${encodeURIComponent(identifier)}`), film);
          if (verdict.refused) continue;
          found.push({ tmdbId: f.id, title: f.title, year, item: identifier, ...verdict });
          break;
        }
      }
      await pause(wait);
    }
  }
  return found;
}

async function main([command, ...flags]) {
  const data = read('free-sources.json');
  if (command === 'check') {
    const { ok, gone, unknown } = await check(data.movies);
    for (const m of gone) console.log(`gone      ${m.title} (${m.year})  ${m.item}`);
    for (const m of unknown) console.log(`no answer ${m.title} (${m.year})  ${m.item}`);
    console.log(`${ok.length} of ${data.movies.length} films are there, ${gone.length} are gone, ${unknown.length} gave no answer.`);
    if (flags.includes('--remove')) {
      const lost = new Set(gone);
      writeFileSync(FILE, format({ ...data, checkedAt: today(), movies: data.movies.filter((m) => !lost.has(m)) }));
    } else if (gone.length) process.exitCode = 1;
    return;
  }
  if (command === 'find') {
    const { service } = read('catalog-service.json');
    const to = publicDomainThrough();
    const from = Number(flags.find((f) => /^\d{4}$/.test(f))) || to;
    console.log(`Looking for films from ${from}${from === to ? '' : `–${to}`}…`);
    const found = await find({ service, origin: 'https://xerzix.github.io', have: new Set(data.movies.map((m) => m.tmdbId)), from, to });
    for (const m of found) console.log(`${m.title} (${m.year})  https://archive.org/details/${m.item}`);
    console.log(`${found.length} found.${flags.includes('--write') ? '' : ' Nothing was saved: add --write to keep them.'}`);
    if (flags.includes('--write')) writeFileSync(FILE, format({ ...data, checkedAt: today(), movies: [...data.movies, ...found] }));
    return;
  }
  console.log('Usage: node scripts/free-sources.mjs check [--remove] | find [first year] [--write]');
  process.exitCode = 1;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main(process.argv.slice(2));
