// The front-page catalog: data/library.json itself, how entries become titles and media, and
// how the front page is composed from them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { AGE_RATINGS } from '../../js/core/ratings.js';
import { composeFrontPage, FRONT_PAGE_ROWS } from '../../js/core/front-page.js';
import { checkLibrary, connectVideo, formatLibrary } from '../../scripts/library.mjs';
import { entryMedia, entryToTitle, imageSrcset, librarySeed, libraryTitles } from '../../js/core/library.js';

const library = JSON.parse(readFileSync(new URL('../../data/library.json', import.meta.url), 'utf8'));
const { titles, media } = libraryTitles(library);
const ORDER = ['selects', 'recent', 'trending-movies', 'popular-tv', 'popular-movies', 'continue', 'recommended'];
const DISCOVERY = ORDER.slice(0, 5);
const rowIds = (home, id) => home.rows.find((r) => r.id === id).items.map((i) => i.title.id);

test('every entry is complete, and no title appears twice', () => {
  const ratings = new Set(AGE_RATINGS.map((r) => r.code));
  const sections = new Set(FRONT_PAGE_ROWS.map((r) => r.id));
  for (const key of ['id', 'title', 'poster', 'backdrop']) {
    assert.equal(new Set(library.titles.map((t) => t[key])).size, library.titles.length, `${key} is unique`);
  }
  for (const t of library.titles) {
    assert.match(t.id, /^[a-z0-9]+(-[a-z0-9]+)*$/);
    assert.ok(['movie', 'series'].includes(t.type), t.id);
    assert.ok(t.poster && t.backdrop, `${t.id} has artwork`);
    assert.ok(t.description.length >= 60 && t.description.length <= 220, `${t.id} description`);
    assert.ok(t.genres.length && t.year > 1900 && ratings.has(t.rating), t.id);
    assert.equal(typeof t.featured, 'boolean');
    assert.equal(typeof t.recentlyAdded, 'boolean');
    for (const s of t.sections) assert.ok(sections.has(s), `${t.id}: unknown section ${s}`);
    if (t.type === 'movie') {
      assert.ok(t.durationMin > 0, t.id);
      assert.ok('videoSource' in t, `${t.id} has a videoSource field`);
      assert.equal(t.year, Number(t.releaseDate.slice(0, 4)), t.id);
    } else {
      assert.deepEqual(t.seasons.map((s) => s.number), t.seasons.map((_, i) => i + 1), t.id);
      assert.ok(t.seasons.every((s) => s.episodeCount > 0), t.id);
    }
  }
});

test('the front page has its rows in order, well filled, without repeats between discovery rows', () => {
  const home = composeFrontPage(titles, {}, library);
  assert.deepEqual(home.rows.map((r) => r.id), ORDER);
  assert.ok(home.featured.length >= 5);
  const shown = DISCOVERY.flatMap((id) => rowIds(home, id));
  assert.equal(new Set(shown).size, shown.length);
  for (const id of DISCOVERY) assert.ok(rowIds(home, id).length >= 8, id);
  assert.ok(home.rows.find((r) => r.id === 'popular-tv').items.every((i) => i.title.type === 'series'));
  assert.ok(home.rows.find((r) => r.id === 'popular-movies').items.every((i) => i.title.type === 'movie'));
});

test('titles without a video are listed but never playable', () => {
  const movie = entryToTitle({ id: 'm', title: 'M', type: 'movie', rating: 'PG', videoSource: null });
  assert.equal(movie.playable, false);
  assert.deepEqual(entryMedia({ id: 'm', type: 'movie', videoSource: '  ' }), []);
  assert.equal(titles.filter((t) => t.playable).length, new Set(media.map((m) => m.titleId)).size);
});

test('filling in a video source makes a movie or a single episode playable', () => {
  const movie = { id: 'm', title: 'M', type: 'movie', rating: 'PG', videoSource: 'media/m.mp4' };
  assert.equal(entryToTitle(movie).playable, true);
  assert.deepEqual(entryMedia(movie).map((m) => [m.kind, m.src, m.episodeId]), [['progressive', 'media/m.mp4', null]]);

  const show = { id: 's', title: 'S', type: 'series', rating: 'TV-14', seasons: [{ number: 1, episodeCount: 3, episodes: [{ number: 2, title: 'Two', videoSource: 'media/s/2.m3u8' }] }] };
  const t = entryToTitle(show);
  assert.equal(t.playable, true);
  assert.deepEqual([t.seasonCount, t.episodeCount], [1, 3]);
  assert.deepEqual(t.seasons[0].episodes.map((e) => [e.id, e.name, e.hasMedia]), [['s-s1e1', 'Episode 1', false], ['s-s1e2', 'Two', true], ['s-s1e3', 'Episode 3', false]]);
  assert.deepEqual(entryMedia(show).map((m) => [m.kind, m.episodeId]), [['hls', 's-s1e2']]);
});

test('CDN artwork gets responsive sizes; your own files are used as they are', () => {
  assert.equal(imageSrcset('https://image.tmdb.org/t/p/w500/a.jpg', 'poster'), 'https://image.tmdb.org/t/p/w185/a.jpg 185w, https://image.tmdb.org/t/p/w342/a.jpg 342w, https://image.tmdb.org/t/p/w500/a.jpg 500w');
  assert.equal(imageSrcset('assets/posters/mine.jpg', 'poster'), null);
  assert.equal(imageSrcset(null, 'poster'), null);
});

test('the viewer’s own progress replaces the starter Continue Watching cards', () => {
  const starter = composeFrontPage(titles, {}, library).rows.find((r) => r.id === 'continue').items;
  assert.ok(starter.length >= 3 && starter.every((i) => i.progress > 0 && i.progress < 1));
  const home = composeFrontPage(titles, { progress: [{ titleId: 'dune', positionS: 600, durationS: 9000, completed: false, updatedAt: '2026-12-30T10:00:00Z' }] }, library);
  assert.deepEqual(rowIds(home, 'continue'), ['dune']);
});

test('recommendations lead with the viewer’s taste and never repeat a title', () => {
  const home = composeFrontPage(titles, { watchlist: [{ titleId: 'the-godfather', addedAt: '2026-12-30T10:00:00Z' }] }, library);
  const ids = rowIds(home, 'recommended');
  assert.equal(new Set(ids).size, ids.length);
  assert.ok(home.rows.find((r) => r.id === 'recommended').items[0].title.genres.some((g) => ['Drama', 'Crime'].includes(g)));
});

test('titles hidden by parental controls stay off the front page; without a library nothing changes', () => {
  const home = composeFrontPage(titles.filter((t) => t.minAge <= 13), {}, library);
  assert.ok([...home.featured, ...home.rows.flatMap((r) => r.items.map((i) => i.title))].every((t) => t.minAge <= 13));
  assert.ok(composeFrontPage(titles, {}, null).rows.some((r) => r.id === 'selects'));
});

test('the database seed carries the same titles, seasons and artwork sizes', () => {
  const seed = librarySeed(library);
  assert.deepEqual(seed.titles.map((t) => t.id), titles.map((t) => t.id));
  const bb = seed.titles.find((t) => t.id === 'breaking-bad');
  assert.equal(bb.seasons.flatMap((s) => s.episodes).length, 62);
  assert.ok(bb.artwork.posterSet.some((x) => x.url === bb.poster));
});

test('the library check passes, and explains mistakes in plain words', () => {
  assert.deepEqual(checkLibrary(library), []);
  const broken = structuredClone(library);
  broken.titles.push(structuredClone(broken.titles[0]));
  broken.titles[1].rating = 'XX';
  broken.titles[2].videoSource = 'bunny:nope';
  const text = checkLibrary(broken).join('\n');
  for (const part of ['interstellar: this id is used twice.', 'the-last-of-us: "rating" must be one of', 'dune-part-two: "videoSource" has a video id that does not look right']) assert.ok(text.includes(part), part);
});

test('connecting a video changes one entry and nothing else in the file', () => {
  const source = 'bunny:1a2b3c4d-0000-4000-8000-1234567890ab';
  const before = formatLibrary(library).split('\n');
  const copy = structuredClone(library);
  connectVideo(copy, 'dune', source);
  assert.deepEqual(formatLibrary(copy).split('\n').filter((l, i) => l !== before[i]), [`      "videoSource": "${source}",`]);
  connectVideo(copy, 'dark', source, { season: 1, episode: 2, title: 'Lies' });
  const { titles: t2 } = libraryTitles(copy);
  assert.deepEqual(t2.filter((t) => t.playable).map((t) => t.id).sort(), ['dark', 'dune']);
  assert.throws(() => connectVideo(copy, 'dark', source), /add --season and --episode/);
  assert.throws(() => connectVideo(copy, 'nope', source), /no title with the id/);
  connectVideo(copy, 'dune', null);
  assert.equal(copy.titles.find((t) => t.id === 'dune').videoSource, null);
});

test('subtitles and skip points reach the player', () => {
  const [m] = entryMedia({ id: 'm', type: 'movie', videoSource: 'media/m.mp4', subtitles: [{ language: 'en', label: 'English', src: 'media/m.vtt' }], skip: { introStart: 5, introEnd: 60, creditsStart: 5000 } });
  assert.deepEqual(m.subtitleTracks, [{ lang: 'en', label: 'English', kind: 'subtitles', src: 'media/m.vtt' }]);
  assert.deepEqual([m.introStart, m.introEnd, m.creditsStart], [5, 60, 5000]);
});
