// Decides whether a video on Wikimedia Commons is a whole film that may be shown, and on what
// grounds. Wikidata says which film a file belongs to; Commons says why the file is free; the
// catalogue says how long the film is. Pure: no I/O. Used by scripts/free-sources.mjs.
import { publicDomainThrough } from '../../js/core/public-domain.js';
import { LICENCES } from '../../js/core/free-sources.js';

/** Films with a video on Commons and a number in the catalogue. */
export const WIKIDATA_FILMS = `SELECT ?tmdb ?file WHERE { ?film wdt:P10 ?file; wdt:P4947 ?tmdb. }`;
export const wikidataUrl = (query) => `https://query.wikidata.org/sparql?format=json&query=${encodeURIComponent(query)}`;

/** What Commons knows about up to 25 files. Answers come in parts: follow `continue`. */
export const commonsUrl = (names) => `https://commons.wikimedia.org/w/api.php?origin=*&format=json&formatversion=2&action=query&redirects=1&prop=videoinfo|templates&tllimit=max&tlnamespace=10&viprop=url|size|extmetadata|derivatives&viextmetadatafilter=LicenseShortName|Artist&titles=${encodeURIComponent(names.map((n) => `File:${n}`).join('|'))}`;

const NOT_THE_FILM = /trailer|teaser|promo|\bclip\b|excerpt|scene|opening|fragment|making of|interview|commercial|\breel \d|part \d/i;
const NEWER_WORK = /restor|remaster|colou?ri[sz]|\bscore\b|blu-?ray|criterion|muted/i;
/** Credits for something the film was made from, which can still be protected by itself. */
const MADE_FROM = /^(Novel|Book|Theatre Play|Play|Short Story|Author|Characters|Comic Book|Graphic Novel|Musical|Opera|Radio Play)$/i;

const text = (html = '') => html.replace(/<style[\s\S]*?<\/style>/g, '').replace(/<[^>]+>/g, ' ').replace(/&#?\w+;/g, ' ').replace(/\s+/g, ' ').trim();

/** Why Commons says the file is free: 'us-government' | 'not-renewed' | 'licence' | 'other'. */
export function groundsOf(page) {
  const has = (re) => (page.templates || []).some((t) => re.test(t));
  if (has(/^PD-USGov/)) return 'us-government';
  if (has(/^PD-US-not renewed$/)) return 'not-renewed';
  if (/^CC/.test(page.licence || '')) return 'licence';
  return 'other';
}

/** One answer page of the Commons API → the facts used here. */
export function pageFacts(p) {
  const v = p.videoinfo?.[0];
  if (!v) return null;
  const [a, ab, file] = v.url.split('?')[0].split('/commons/')[1].split('/');
  const copies = (v.derivatives || []).map((d) => d.transcodekey || '');
  return {
    file: decodeURIComponent(file),
    dir: `${a}/${ab}`,
    heights: copies.filter((k) => /^\d+p\.vp9\.webm$/.test(k)).map((k) => parseInt(k, 10)).sort((x, y) => x - y),
    mov: copies.includes('360p.mpeg4.mov'),
    seconds: Math.round(v.duration || 0),
    licence: v.extmetadata?.LicenseShortName?.value || null,
    artist: text(v.extmetadata?.Artist?.value).slice(0, 120),
    templates: (p.templates || []).map((t) => t.title.replace(/^Template:/, '')),
  };
}

/**
 * @param page  from pageFacts()
 * @param film  { title, year, releaseDate, runtimeMin, countries, writing: [job names] }
 * → a source for data/free-sources.json, or { refused: reason }. `review` says what a person
 *   still has to look up before it may be used.
 */
export function judgeCommons(page, film, now = Date.now()) {
  if (!page) return { refused: 'not there' };
  const name = page.file.replace(/_/g, ' ');
  if (NOT_THE_FILM.test(name)) return { refused: 'not the whole film' };
  if (NEWER_WORK.test(name)) return { refused: 'newer work in it' };
  if (!page.heights.length) return { refused: 'no copy that plays in a browser' };
  if (!film.runtimeMin || !film.year) return { refused: 'length or year unknown' };
  if (Math.abs(page.seconds / 60 - film.runtimeMin) > Math.max(1.5, film.runtimeMin * 0.08)) return { refused: 'different length' };
  const years = (name.match(/\b(1[89]\d\d|20\d\d)\b/g) || []).map(Number);
  if (years.length && !years.some((y) => Math.abs(y - film.year) <= 1)) return { refused: 'different year' };
  const found = { provider: 'wikimedia-commons', file: page.file, dir: page.dir, heights: page.heights, ...(page.mov ? { mov: true } : {}), seconds: page.seconds };
  // Released in the last December: possibly published the year after.
  if (film.releaseDate <= `${publicDomainThrough(now)}-11-30`) return found;
  const grounds = groundsOf(page);
  if (grounds === 'us-government') return { ...found, basis: 'us-government' };
  if (grounds === 'licence') {
    const licence = page.licence === 'CC0' ? 'CC0 1.0' : page.licence;
    if (!LICENCES[licence] || !page.artist) return { refused: 'licence not usable' };
    return { ...found, licence: { name: licence, credit: `© ${page.artist}`, evidence: `https://commons.wikimedia.org/wiki/File:${encodeURIComponent(page.file)}` }, review: 'does the licence come from the maker?' };
  }
  if (grounds === 'not-renewed') {
    if (film.year > 1963) return { refused: 'renewal does not matter for this year' };
    if (film.countries?.join() !== 'US') return { refused: 'not only American' };
    if (film.writing?.some((job) => MADE_FROM.test(job))) return { refused: 'made from another work' };
    return { ...found, basis: 'not-renewed', review: 'is there really no renewal in the Copyright Office records?' };
  }
  return { refused: 'no grounds that hold in the United States' };
}
