// ownTitles(): the titles that are Lumina's own, which a catalogue page redirects to. A synced
// snapshot title is listed under its catalogue id and is not one of them.
import { test } from 'node:test';
import assert from 'node:assert/strict';

test('ownTitles leaves out synced catalogue titles (ids starting with catalog-)', async () => {
  const { api } = await import('../../js/api/client.js');
  const { ownTitles } = await import('../../js/core/full-catalog.js');
  const own = { id: 'interstellar', tmdbId: 157336, title: 'Interstellar', year: 2014, poster: 'https://image.tmdb.org/t/p/w342/own.jpg' };
  const synced = { id: 'catalog-movie-1003596', tmdbId: 1003596, title: 'Avengers: Doomsday', year: 2026, poster: 'https://image.tmdb.org/t/p/w342/av.jpg' };
  const saved = api.catalog;
  api.catalog = { titles: async () => ({ items: [own, synced], total: 2 }) };
  try {
    const { titles, match } = await ownTitles('movie');
    assert.deepEqual(titles.map((t) => t.id), ['interstellar']);
    // The synced title's catalogue item must not match as "Lumina's own": that redirects
    // /catalog/movie/1003596 to /title/catalog-movie-1003596 and straight back again.
    const syncedItem = { id: 1003596, type: 'movie', title: 'Avengers: Doomsday', year: 2026, poster: { src: synced.poster }, backdrop: null };
    assert.equal(match(syncedItem), null);
    // A title of Lumina's own still matches by its TMDB number.
    const ownItem = { id: 157336, type: 'movie', title: 'Interstellar', year: 2014, poster: { src: own.poster }, backdrop: null };
    assert.equal(match(ownItem)?.id, 'interstellar');
  } finally {
    api.catalog = saved;
  }
});
