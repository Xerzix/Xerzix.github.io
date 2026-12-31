// A title of the full catalogue in the shape of Lumina's own titles, so cards, quick view and My
// List treat both alike. Shared by the browser and the server. Pure: no I/O, no DOM.
import { minAgeFor } from './ratings.js';

const ID = /^catalog-(movie|tv)-(\d{1,9})$/;

/** "catalog-movie-603" → { type: 'movie', id: 603 }, or null for one of Lumina's own ids. */
export function parseCatalogId(id) {
  const m = ID.exec(id || '');
  return m ? { type: m[1], id: Number(m[2]) } : null;
}
export const catalogId = (item) => `catalog-${item.type}-${item.id}`;
export const catalogHref = (item) => `#/catalog/${item.type}/${item.id}`;

/** The part of a catalogue item worth keeping with a saved title. */
export function savedItem(item) {
  const { id, type, title, originalTitle = null, overview = '', releaseDate = null, year = null, rating = null, voteCount = 0, genres = [], originalLanguage = null, certification = null, seasonCount = null, runtimeMin = null, poster = null, backdrop = null } = item;
  return { id, type, title, originalTitle, overview: overview.slice(0, 400), releaseDate, year, rating, voteCount, genres, originalLanguage, certification, seasonCount, runtimeMin, poster, backdrop };
}

// The provider's terms allow keeping its data for six months at most.
export const REFRESH_AFTER_MS = 30 * 86_400_000;
export const KEEP_AT_MOST_MS = 175 * 86_400_000;

/**
 * Catalogue item → TitleSummary (docs/API.md). `source` is its verified source, if it has one
 * (js/core/free-sources.js); without one it cannot be played.
 */
export function catalogTitle(item, source = null) {
  return {
    id: catalogId(item),
    href: catalogHref(item),
    item,
    type: item.type === 'tv' ? 'series' : 'movie',
    title: item.title,
    originalTitle: item.originalTitle && item.originalTitle !== item.title ? item.originalTitle : null,
    tagline: null,
    synopsis: item.overview || '',
    year: item.year ?? null,
    releaseDate: item.releaseDate || null,
    runtimeMin: item.runtimeMin ?? null,
    // Lists carry no age rating. Unknown stays unknown: it is shown as nothing, and counts as adult.
    ageRating: item.certification || null,
    ratingSource: 'official',
    minAge: minAgeFor(item.certification),
    genres: item.genres || [],
    tags: [], moods: [], keywords: [], countries: [], directors: [], cast: [], awards: [], palette: [], resolutions: [], audioLanguages: [], subtitleLanguages: [], audioFormats: [],
    originalLanguage: item.originalLanguage || null,
    poster: item.poster?.src || null,
    backdrop: item.backdrop?.src || null,
    posterSrcset: item.poster?.srcset || null,
    backdropSrcset: item.backdrop?.srcset || null,
    quality: null,
    hdr: null,
    hasSubtitles: false,
    seasonCount: item.seasonCount ?? null,
    episodeCount: null,
    // Only of a series with a source: the episodes that play. The page lists the others itself.
    ...(source?.seasons ? { seasons: source.seasons } : {}),
    availability: 'stream',
    playable: !!source,
    hasTrailer: false,
    memberRating: null,
    viewerScore: item.rating ?? null,
  };
}
