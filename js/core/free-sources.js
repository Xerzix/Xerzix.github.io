// Films of the full catalogue that Lumina can really play: the verified sources listed in
// data/free-sources.json. That file is the only place a source comes from. It names an item and a
// file at a provider, never an address, so an entry cannot lead anywhere but to that provider.
// What a film is (title, poster, genres) comes from the catalogue; where it plays, from here.
// How entries are found and checked: docs/FREE_SOURCES.md.
import { ApiError } from '../api/client.js';
import { publicDomainThrough } from './public-domain.js';

const ITEM = /^[A-Za-z0-9][A-Za-z0-9._-]{1,120}$/;
const FILE = /^[^/\\\0][^\\\0]*\.(mp4|m4v)$/i;
const OPEN_LICENCES = new Set(['CC BY 4.0', 'CC BY 3.0', 'CC0 1.0']);

export const PROVIDERS = {
  'internet-archive': {
    name: 'Internet Archive',
    page: (s) => `https://archive.org/details/${encodeURIComponent(s.item)}`,
    // The address the Archive gives out for use on other sites. It leads to whichever of its
    // servers has the file today, so the servers themselves are never named here.
    video: (s) => `https://archive.org/download/${encodeURIComponent(s.item)}/${s.file.split('/').map(encodeURIComponent).join('/')}`,
    record: (s) => `https://archive.org/metadata/${encodeURIComponent(s.item)}`,
  },
};

/** Why an entry may not be used, or null when it may. */
export function sourceProblem(s, now = Date.now()) {
  if (!Number.isInteger(s?.tmdbId) || s.tmdbId < 1) return 'no catalogue number';
  if (!s.title || !Number.isInteger(s.year)) return 'no title or year';
  if (!PROVIDERS[s.provider || 'internet-archive']) return 'unknown provider';
  if (!ITEM.test(s.item || '')) return 'not an Internet Archive item';
  if (!FILE.test(s.file || '') || s.file.split('/').some((part) => part === '..' || !part)) return 'not an MP4 file';
  if (!(s.seconds > 0)) return 'no length';
  if (s.licence) return OPEN_LICENCES.has(s.licence.name) && /^https:\/\//.test(s.licence.evidence || '') && s.licence.credit ? null : 'licence without proof';
  return s.year <= publicDomainThrough(now) ? null : 'not in the public domain by age';
}

/** The file's contents → Map of catalogue number → source. Entries with a problem are left out. */
export function readSources(data, now = Date.now()) {
  const map = new Map();
  for (const s of data?.movies || []) if (!sourceProblem(s, now)) map.set(s.tmdbId, { provider: 'internet-archive', checkedAt: data.checkedAt || null, ...s });
  return map;
}

export const videoAddress = (s) => PROVIDERS[s.provider].video(s);
export const providerPage = (s) => PROVIDERS[s.provider].page(s);
export const providerName = (s) => PROVIDERS[s.provider].name;

/** One plain sentence on why the film may be shown. */
export function rightsNote(s, now = Date.now()) {
  if (s.licence) return `${s.licence.credit}, licensed under ${s.licence.name}.`;
  return `Released in ${s.year}. Films published before ${publicDomainThrough(now) + 1} are in the public domain in the United States; other countries have their own rules.`;
}

/** The source as the player's media record (the same shape as js/core/library.js makes). */
export const mediaOf = (s) => ({
  id: `free-${s.tmdbId}`, titleId: `catalog-movie-${s.tmdbId}`, episodeId: null, role: 'main', kind: 'progressive', src: videoAddress(s),
  fallbacks: [], variants: [], resolutions: s.height ? [s.height] : [], verified: true, audioTracks: [], audioFormats: [], subtitleTracks: [],
  hdr: null, durationS: s.seconds, introStart: null, introEnd: null, creditsStart: null,
});

// ── In the browser ──
let loaded = new Map();
let loading = null;

/** Reads the list once. Without it nothing is playable: a source is never assumed. */
export function loadSources() {
  loading ??= fetch('data/free-sources.json', { cache: 'no-cache' })
    .then((res) => (res.ok ? res.json() : null))
    .then((data) => { loaded = readSources(data); })
    .catch((err) => {
      loading = null; // offline just now: look again next time
      console.warn('Could not read data/free-sources.json', err);
    });
  return loading;
}

/** The verified source of a catalogue item, once loadSources() has finished; otherwise null. */
export const sourceOf = (item) => (item?.type === 'movie' ? loaded.get(Number(item.id)) || null : null);
export const allSources = () => [...loaded.values()];

/** The Archive's own record says whether a source is still there. → 'ok' | 'gone' | 'unknown' */
export function stillThere(record, source) {
  if (!record || typeof record !== 'object') return 'unknown';
  if (record.is_dark || !record.metadata || !Array.isArray(record.files) || record.metadata['access-restricted-item']) return 'gone';
  const file = record.files.find((f) => f.name === source.file);
  return file && !file.private ? 'ok' : 'gone';
}

/**
 * Asks the provider about a source just before it plays. A film that has been taken down stops
 * here with a clear message; Lumina does not go looking for it anywhere else.
 */
export async function confirmSource(source, { fetchImpl = (...a) => fetch(...a) } = {}) {
  let state = 'unknown';
  try {
    const res = await fetchImpl(PROVIDERS[source.provider].record(source), { signal: AbortSignal.timeout(8000) });
    if (res.ok) state = stillThere(await res.json(), source);
  } catch {
    /* No answer proves nothing: the player tries the film and reports what happens. */
  }
  if (state === 'gone') throw new ApiError(410, 'SOURCE_REMOVED', `The ${providerName(source)} no longer offers this film.`);
  return state;
}
