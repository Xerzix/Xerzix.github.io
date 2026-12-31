// Looks after data/free-sources.json, the films and episodes of the full catalogue that Lumina can play.
//
//   npm run sources:check              asks each provider whether every video is still there
//   npm run sources:check -- --remove  … and takes the ones that are gone out of the file
//   npm run sources:find               looks for films that are old enough and not in the file yet
//   npm run sources:find -- --write    … and adds the ones it finds (look through them first)
//   npm run sources:commons            the same on Wikimedia Commons, for films of every year
//
// All of them read descriptions only. No video file is ever downloaded, here or anywhere else.
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { episodeProblem, PROVIDERS, showProblem, sourceProblem, stillThere } from '../js/core/free-sources.js';
import { publicDomainThrough } from '../js/core/public-domain.js';
import { judge, normalize, titleKeys } from './lib/archive-match.mjs';
import { commonsUrl, judgeCommons, pageFacts, WIKIDATA_FILMS, wikidataUrl } from './lib/commons-match.mjs';

const FILE = fileURLToPath(new URL('../data/free-sources.json', import.meta.url));
const read = (name) => JSON.parse(readFileSync(new URL(`../data/${name}`, import.meta.url), 'utf8'));
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
const today = () => new Date().toISOString().slice(0, 10);

const lines = (list, pad) => list.map((m) => `${pad}${JSON.stringify(m)}`).join(',\n');

/** One film, and one video of a series, per line, so a change shows up as one line. */
export function format({ movies, shows = [], embeds, embedsCheckedAt, ...head }) {
  const show = ({ videos, ...s }) => `    ${JSON.stringify(s).slice(0, -1)},"videos":[\n${lines(videos, '      ')}\n    ]}`;
  // The embed list (written by scripts/sync-catalog.mjs) follows shows; without one the file is as it was.
  const embedBlock = embeds === undefined ? '' : `,\n  "embeds": [\n${lines(embeds, '    ')}\n  ]`;
  const checked = embeds === undefined || !embedsCheckedAt ? '' : `,\n  "embedsCheckedAt": ${JSON.stringify(embedsCheckedAt)}`;
  return `${JSON.stringify(head, null, 2).replace(/\n}$/, '')},\n  "movies": [\n${lines(movies, '    ')}\n  ],\n  "shows": [\n${shows.map(show).join(',\n')}\n  ]${embedBlock}${checked}\n}\n`;
}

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

/** Films, and every video of every series, as one list to ask about. */
export const everyVideo = ({ movies, shows = [] }) => [
  ...movies.map((entry) => ({ entry, source: { provider: 'internet-archive', ...entry }, name: `${entry.title} (${entry.year})`, problem: sourceProblem(entry) })),
  ...shows.flatMap((s) => s.videos.map((entry) => ({ entry, source: { provider: s.provider, ...entry }, name: `${s.title}, season ${entry.season} episode ${entry.episodes[0].number}`, problem: showProblem(s) || episodeProblem({ provider: s.provider, ...entry }) }))),
];

/** → { ok, gone, unknown }, each a list from everyVideo(). */
export async function check(data, { get = getJson, wait = 500 } = {}) {
  const result = { ok: [], gone: [], unknown: [] };
  for (const v of everyVideo(data)) {
    const record = await get(PROVIDERS[v.source.provider].record(v.source)).catch(() => null);
    result[v.problem ? 'gone' : stillThere(record, v.source)].push(v);
    await pause(wait);
  }
  return result;
}

/** The list without the given entries; a series without videos goes too. */
export const without = (data, lost) => ({
  ...data,
  movies: data.movies.filter((m) => !lost.has(m)),
  shows: (data.shows || []).map((s) => ({ ...s, videos: s.videos.filter((v) => !lost.has(v)) })).filter((s) => s.videos.length),
});

/** Films with a whole, free video on Wikimedia Commons that are not in `have`. */
export async function findOnCommons({ service, origin, have, get = getJson, wait = 300, limit = Infinity }) {
  const { results } = await get(wikidataUrl(WIKIDATA_FILMS), { 'User-Agent': 'Lumina source finder (https://xerzix.github.io)' });
  const files = new Map();
  for (const { tmdb, file } of results.bindings) if (!have.has(Number(tmdb.value))) files.set(decodeURIComponent(file.value.split('/').pop()).replace(/_/g, ' '), Number(tmdb.value));
  const names = [...files.keys()].slice(0, limit);
  const found = new Map();
  for (let i = 0; i < names.length; i += 25) {
    const pages = new Map();
    for (let more = ''; more !== null;) {
      const answer = await get(commonsUrl(names.slice(i, i + 25)) + more);
      for (const p of answer.query?.pages || []) {
        const known = pages.get(p.title) || { title: p.title, templates: [] };
        pages.set(p.title, { ...known, videoinfo: p.videoinfo || known.videoinfo, templates: [...known.templates, ...(p.templates || [])] });
      }
      more = answer.continue ? `&${new URLSearchParams(answer.continue)}` : null;
    }
    for (const p of pages.values()) {
      const id = files.get(p.title.replace(/^File:/, ''));
      if (!id || !p.videoinfo) continue;
      const d = await get(`${service}/movie/${id}?append_to_response=credits`, { Origin: origin });
      await pause(wait);
      if (!d) continue;
      const year = Number((d.release_date || '').slice(0, 4));
      const film = { title: d.title, year, releaseDate: d.release_date, runtimeMin: d.runtime, countries: (d.production_countries || []).map((c) => c.iso_3166_1), writing: (d.credits?.crew || []).filter((c) => c.department === 'Writing').map((c) => c.job) };
      const { refused, review, ...source } = judgeCommons(pageFacts(p), film);
      if (refused || d.adult) continue;
      const best = found.get(id);
      if (!best || source.heights.at(-1) > best.entry.heights.at(-1)) found.set(id, { entry: { tmdbId: id, title: d.title, year, ...source }, review });
    }
  }
  return [...found.values()];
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
    const { ok, gone, unknown } = await check(data);
    for (const v of gone) console.log(`gone      ${v.name}`);
    for (const v of unknown) console.log(`no answer ${v.name}`);
    console.log(`${ok.length} of ${everyVideo(data).length} videos are there, ${gone.length} are gone, ${unknown.length} gave no answer.`);
    if (flags.includes('--remove')) writeFileSync(FILE, format({ ...without(data, new Set(gone.map((v) => v.entry))), checkedAt: today() }));
    else if (gone.length) process.exitCode = 1;
    return;
  }
  if (command === 'commons') {
    const { service } = read('catalog-service.json');
    console.log('Looking on Wikimedia Commons…');
    const found = await findOnCommons({ service, origin: 'https://xerzix.github.io', have: new Set(data.movies.map((m) => m.tmdbId)) });
    for (const { entry, review } of found) console.log(`${entry.title} (${entry.year})  ${PROVIDERS['wikimedia-commons'].page(entry)}${review ? `\n    look up first: ${review}` : ''}`);
    const sure = found.filter((f) => !f.review).map((f) => f.entry);
    console.log(`${found.length} found, ${found.length - sure.length} of them need a look first.${flags.includes('--write') ? '' : ' Nothing was saved: add --write to keep the others.'}`);
    if (flags.includes('--write')) writeFileSync(FILE, format({ ...data, checkedAt: today(), movies: [...data.movies, ...sure] }));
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
  console.log('Usage: node scripts/free-sources.mjs check [--remove] | find [first year] [--write] | commons [--write]');
  process.exitCode = 1;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main(process.argv.slice(2));
