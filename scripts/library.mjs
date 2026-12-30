// Keeps data/library.json in good order.
//
//   npm run library:check
//   npm run video:connect -- <title id> <video source>
//   npm run video:connect -- <title id> <video source> --season 1 --episode 2 [--title "Pilot"]
//   npm run video:connect -- <title id> none            take the video off again
//
// A video source is bunny:<video id>, cloudflare:<video id>, an https address, or a path in
// this site. See docs/CATALOG.md and docs/VIDEO_HOSTING.md.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { AGE_RATINGS } from '../js/core/ratings.js';
import { FRONT_PAGE_ROWS } from '../js/core/front-page.js';
import { parseVideoSource } from '../js/core/video-source.js';

const ROOT = new URL('../', import.meta.url);
const FILE = new URL('data/library.json', ROOT);
const PLAYBACK = new URL('data/playback.json', ROOT);
const RATINGS = new Set(AGE_RATINGS.map((r) => r.code));
const SECTIONS = new Set(FRONT_PAGE_ROWS.map((r) => r.id));

/** Problems a person can fix, in plain words. An empty list means the file is good. */
export function checkLibrary(library) {
  const problems = [];
  const ids = new Set();
  const names = new Set();
  if (!Array.isArray(library?.titles)) return ['The file needs a "titles" list.'];
  library.titles.forEach((t, i) => {
    const where = t?.id || `entry ${i + 1}`;
    const say = (text) => problems.push(`${where}: ${text}`);
    if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(t.id || '')) say('"id" must be lowercase words joined by hyphens.');
    if (ids.has(t.id)) say('this id is used twice.');
    ids.add(t.id);
    const name = `${t.type}|${t.title}|${t.year}`;
    if (names.has(name)) say('this title is listed twice.');
    names.add(name);
    for (const key of ['title', 'poster', 'backdrop', 'description']) if (!t[key]) say(`"${key}" is missing.`);
    if (!['movie', 'series'].includes(t.type)) say('"type" must be "movie" or "series".');
    if ('tmdbId' in t) {
      if (!Number.isInteger(t.tmdbId) || t.tmdbId < 1) say('"tmdbId" must be a whole number (or leave it out).');
      const number = `${t.type}:${t.tmdbId}`;
      if (names.has(number)) say('this "tmdbId" is used twice.');
      names.add(number);
    }
    if (!(t.year > 1880 && t.year < 2200)) say('"year" is missing.');
    if (!t.genres?.length) say('"genres" is empty.');
    if (!RATINGS.has(t.rating)) say(`"rating" must be one of ${[...RATINGS].join(', ')}.`);
    for (const key of ['featured', 'recentlyAdded']) if (typeof t[key] !== 'boolean') say(`"${key}" must be true or false.`);
    for (const s of t.sections || []) if (!SECTIONS.has(s)) say(`"${s}" is not a section.`);
    const source = (v, label) => { if (v && !parseVideoSource(v)) say(`${label} has a video id that does not look right: ${v}`); };
    if (t.type === 'series') {
      if (t.videoSource) say('a series has its videos inside "episodes", not in "videoSource".');
      if (!t.seasons?.length) say('"seasons" is missing.');
      for (const s of t.seasons || []) for (const e of s.episodes || []) {
        if (!(e.number >= 1)) say(`season ${s.number} has an episode without a "number".`);
        source(e.videoSource, `season ${s.number}, episode ${e.number}`);
      }
    } else {
      if (!('videoSource' in t)) say('"videoSource" is missing (use null until there is a video).');
      if (!(t.durationMin > 0)) say('"durationMin" is missing.');
      source(t.videoSource, '"videoSource"');
    }
  });
  return problems;
}

const inline = (v) => (Array.isArray(v) ? `[${v.map(inline).join(', ')}]`
  : v && typeof v === 'object' ? `{ ${Object.entries(v).map(([k, x]) => `${JSON.stringify(k)}: ${inline(x)}`).join(', ')} }`
    : JSON.stringify(v));

/** Writes the file the way it is laid out by hand: one field per line, one season per line. */
export function formatLibrary({ titles, ...top }) {
  const field = ([k, v]) => {
    const rows = Array.isArray(v) && v.length && typeof v[0] === 'object';
    return `      ${JSON.stringify(k)}: ${rows ? `[\n${v.map((x) => `        ${inline(x)}`).join(',\n')}\n      ]` : inline(v)}`;
  };
  const entries = titles.map((t) => `    {\n${Object.entries(t).map(field).join(',\n')}\n    }`);
  return `{\n${Object.entries(top).map(([k, v]) => `  ${JSON.stringify(k)}: ${inline(v)},\n`).join('')}  "titles": [\n${entries.join(',\n')}\n  ]\n}\n`;
}

/** Sets (or, with null, removes) the video of a movie or one episode. Changes `library`. */
export function connectVideo(library, id, source, { season, episode, title } = {}) {
  const entry = library.titles.find((t) => t.id === id);
  if (!entry) throw new Error(`There is no title with the id "${id}".`);
  if (source !== null && !parseVideoSource(source)) throw new Error(`"${source}" is not a video source.`);
  if (entry.type !== 'series') {
    entry.videoSource = source;
    return `${entry.title}`;
  }
  const s = entry.seasons.find((x) => x.number === season);
  if (!s || !(episode >= 1)) throw new Error(`${entry.title} is a series: add --season and --episode (seasons: ${entry.seasons.map((x) => x.number).join(', ')}).`);
  s.episodes ||= [];
  let e = s.episodes.find((x) => x.number === episode);
  if (!e) s.episodes.push((e = { number: episode }));
  if (title) e.title = title;
  e.videoSource = source;
  s.episodes.sort((a, b) => a.number - b.number);
  s.episodeCount = Math.max(s.episodeCount || 0, episode);
  return `${entry.title}, season ${season}, episode ${episode}`;
}

function main([command, ...args]) {
  const library = JSON.parse(readFileSync(FILE, 'utf8'));
  if (command === 'connect') {
    const words = [];
    const options = {};
    for (let i = 0; i < args.length; i++) {
      if (args[i].startsWith('--')) options[args[i].slice(2)] = args[++i];
      else words.push(args[i]);
    }
    const [id, source] = words;
    if (!id || !source) throw new Error('Usage: npm run video:connect -- <title id> <video source> [--season n --episode n --title "…"]');
    const done = connectVideo(library, id, source === 'none' ? null : source, { season: Number(options.season), episode: Number(options.episode), title: options.title });
    const problems = checkLibrary(library);
    if (problems.length) throw new Error(problems.join('\n'));
    writeFileSync(FILE, formatLibrary(library));
    console.log(`${source === 'none' ? 'Removed the video from' : 'Connected'} ${done}.`);
    const ref = parseVideoSource(source);
    const playback = existsSync(PLAYBACK) ? JSON.parse(readFileSync(PLAYBACK, 'utf8')) : {};
    if (ref?.host && !playback.service && !playback.hosts?.[ref.host]) console.log('It will not play on GitHub Pages yet: data/playback.json has no playback service. See docs/VIDEO_HOSTING.md.');
    return;
  }
  const problems = checkLibrary(library);
  if (problems.length) throw new Error(`${problems.length} to fix in data/library.json:\n- ${problems.join('\n- ')}`);
  const videos = library.titles.reduce((n, t) => n + (t.videoSource ? 1 : 0) + (t.seasons || []).flatMap((s) => s.episodes || []).filter((e) => e.videoSource).length, 0);
  console.log(`data/library.json is good: ${library.titles.length} titles, ${videos} connected video${videos === 1 ? '' : 's'}.`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    main(process.argv.slice(2));
  } catch (err) {
    console.error(err.message);
    process.exitCode = 1;
  }
}
