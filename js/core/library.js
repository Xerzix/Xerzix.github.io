// The front-page catalog (data/library.json): one hand-editable entry per title. This module
// turns an entry into the shapes the rest of Lumina uses. Shared by the browser (static
// hosting) and the server (database seed). docs/CATALOG.md explains the file for editors.
import { minAgeFor } from './ratings.js';
import { parseVideoSource, sourceKind } from './video-source.js';

const DAY = 86_400_000;
const IMAGE_CDN = 'https://image.tmdb.org/t/p/';
const WIDTHS = { poster: ['w185', 'w342', 'w500'], backdrop: ['w300', 'w780', 'w1280'] };

/** Responsive copies of a CDN image, or null for any other address (it is then used as it is). */
export function imageSrcset(url, kind) {
  if (typeof url !== 'string' || !url.startsWith(IMAGE_CDN)) return null;
  const file = url.slice(url.lastIndexOf('/'));
  return WIDTHS[kind].map((w) => `${IMAGE_CDN}${w}${file} ${w.slice(1)}w`).join(', ');
}

const hasVideo = (src) => parseVideoSource(src) !== null;

/** A media record for a connected video, or null while the entry has none. */
function mediaRecord(item, { titleId, episodeId = null }) {
  const src = item?.videoSource;
  if (!hasVideo(src)) return null;
  const skip = item.skip || {};
  return {
    id: `med_${episodeId || titleId}`, titleId, episodeId, role: 'main', kind: sourceKind(src), src: src.trim(),
    fallbacks: [], variants: [], resolutions: [], verified: false, audioTracks: [], audioFormats: [],
    subtitleTracks: (item.subtitles || []).map((s) => ({ lang: s.language, label: s.label || s.language, kind: 'subtitles', src: s.src })),
    hdr: null, durationS: null, introStart: skip.introStart ?? null, introEnd: skip.introEnd ?? null, creditsStart: skip.creditsStart ?? null,
  };
}

const listedEpisodes = (entry) => (entry.seasons || []).flatMap((s) => (s.episodes || []).map((e) => ({ ...e, id: `${entry.id}-s${s.number}e${e.number}` })));

/** The `videoSource` of one episode of a series entry ("breaking-bad-s1e1"), or null. */
export function episodeSource(entry, episodeId) {
  return listedEpisodes(entry).find((e) => e.id === episodeId)?.videoSource || null;
}

const episodeTotal = (season) => Math.max(season.episodeCount || 0, ...(season.episodes || []).map((e) => e.number));

/** Every season with its full list of episodes; details given in the file win over "Episode n". */
function buildSeasons(entry) {
  return (entry.seasons || []).map((s) => {
    const given = new Map((s.episodes || []).map((e) => [e.number, e]));
    return {
      number: s.number,
      name: s.name || `Season ${s.number}`,
      synopsis: s.description || '',
      year: s.year || null,
      episodes: Array.from({ length: episodeTotal(s) }, (_, i) => {
        const e = given.get(i + 1) || {};
        return {
          id: `${entry.id}-s${s.number}e${i + 1}`,
          seasonNumber: s.number,
          number: i + 1,
          name: e.title || `Episode ${i + 1}`,
          synopsis: e.description || '',
          runtimeMin: e.durationMin ?? null,
          still: e.image || null,
          airDate: null,
          details: e,
        };
      }),
    };
  });
}

/** The playable media of an entry: [] until a video source is filled in. */
export function entryMedia(entry) {
  if (entry.type === 'series') {
    return listedEpisodes(entry).map((e) => mediaRecord(e, { titleId: entry.id, episodeId: e.id })).filter(Boolean);
  }
  return [mediaRecord(entry, { titleId: entry.id })].filter(Boolean);
}

function credits(entry) {
  return {
    directors: entry.directors || [],
    cast: (entry.cast || []).map((name) => ({ name })),
    crew: (entry.creators || []).map((name) => ({ name, job: 'Creator' })),
  };
}

/** Entry → the title object the interface renders (the shape of GET /api/titles/:id). */
export function entryToTitle(entry, { rank = 1000, addedAt = null } = {}) {
  const series = entry.type === 'series';
  // A large catalog has tens of thousands of episodes, and only title pages look at them, so
  // the list is built when it is first read.
  let seasons = series ? null : [];
  const posterSrcset = imageSrcset(entry.poster, 'poster');
  const backdropSrcset = imageSrcset(entry.backdrop, 'backdrop');
  const added = entry.recentlyAdded ? addedAt : null;
  const plan = series ? entry.seasons || [] : [];
  return {
    id: entry.id,
    type: series ? 'series' : 'movie',
    title: entry.title,
    tmdbId: entry.tmdbId ?? null,
    originalTitle: null,
    tagline: entry.tagline || null,
    synopsis: entry.description || '',
    year: entry.year ?? null,
    releaseDate: entry.releaseDate || null,
    runtimeMin: entry.durationMin ?? null,
    ageRating: entry.rating || 'NR',
    ratingSource: 'official',
    minAge: minAgeFor(entry.rating || 'NR'),
    genres: entry.genres || [],
    tags: [],
    moods: [],
    keywords: [],
    countries: [],
    originalLanguage: entry.language || null,
    directors: entry.directors || [],
    cast: entry.cast || [],
    awards: [],
    poster: entry.poster || null,
    backdrop: entry.backdrop || null,
    ...(posterSrcset ? { posterSrcset } : {}),
    ...(backdropSrcset ? { backdropSrcset } : {}),
    palette: entry.palette || [],
    resolutions: [],
    quality: null,
    hdr: null,
    audioLanguages: [],
    subtitleLanguages: [],
    hasSubtitles: false,
    audioFormats: [],
    seasonCount: series ? plan.length : null,
    episodeCount: series ? plan.reduce((n, s) => n + episodeTotal(s), 0) : null,
    availability: 'stream',
    playable: entryMedia(entry).length > 0,
    artworkSource: null,
    hasTrailer: false,
    memberRating: null,
    featured: !!entry.featured,
    editorialRank: rank,
    status: 'published',
    addedAt: added,
    publishedAt: added,
    credits: credits(entry),
    license: {},
    artworkCredit: null,
    trailerMediaId: null,
    creator: null,
    get seasons() {
      seasons ??= buildSeasons(entry).map((s) => ({ ...s, episodes: s.episodes.map(({ details, ...e }) => ({ ...e, hasMedia: hasVideo(details.videoSource) })) }));
      return seasons;
    },
  };
}

// Library titles sort ahead of the seed catalog (whose ranks start at 5), in file order.
const rankOf = (i) => Math.floor(i / 10);

/** The whole file → { titles, media } for the static backend. */
export function libraryTitles(library) {
  const entries = library?.titles || [];
  return {
    titles: entries.map((e, i) => entryToTitle(e, { rank: rankOf(i), addedAt: library.addedAt || null })),
    media: entries.flatMap(entryMedia),
  };
}

/** The whole file → the seed format of server/seed/seed.js. */
export function librarySeed(library) {
  // Older arrivals need some date in the database: far enough back not to count as recent.
  const recent = library.addedAt || new Date().toISOString();
  const earlier = new Date(Date.parse(recent) - 120 * DAY).toISOString();
  const media = (item) => {
    const m = mediaRecord(item, { titleId: '' });
    return m && { kind: m.kind, source: m.src, subtitleTracks: m.subtitleTracks, introStart: m.introStart, introEnd: m.introEnd, creditsStart: m.creditsStart };
  };
  return {
    titles: (library.titles || []).map((e, i) => ({
      id: e.id,
      type: e.type === 'series' ? 'series' : 'movie',
      title: e.title,
      tagline: e.tagline || null,
      synopsis: e.description || '',
      year: e.year ?? null,
      releaseDate: e.releaseDate || null,
      runtimeMin: e.durationMin ?? null,
      ageRating: e.rating || 'NR',
      ratingSource: 'official',
      genres: e.genres || [],
      originalLanguage: e.language || null,
      credits: credits(e),
      poster: e.poster || null,
      backdrop: e.backdrop || null,
      palette: e.palette || [],
      featured: !!e.featured,
      editorialRank: rankOf(i),
      addedAt: e.recentlyAdded ? recent : earlier,
      artwork: {
        ...(imageSrcset(e.poster, 'poster') ? { posterSet: sizeSet(e.poster, 'poster') } : {}),
        ...(imageSrcset(e.backdrop, 'backdrop') ? { backdropSet: sizeSet(e.backdrop, 'backdrop') } : {}),
      },
      media: e.type === 'series' ? null : media(e),
      seasons: e.type === 'series'
        ? buildSeasons(e).map((s) => ({ ...s, episodes: s.episodes.map(({ details, ...ep }) => ({ ...ep, media: media(details) })) }))
        : [],
    })),
  };
}

function sizeSet(url, kind) {
  const file = url.slice(url.lastIndexOf('/'));
  return WIDTHS[kind].map((w) => ({ url: `${IMAGE_CDN}${w}${file}`, w: Number(w.slice(1)) }));
}
