// The free films: which entries may be used, how an Archive item is judged, and the real list.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { confirmSource, episodesOf, mediaOf, providerPage, readShows, readSources, rightsNote, showProblem, sourceProblem, stillThere, videoAddress } from '../../js/core/free-sources.js';
import { publicDomainThrough } from '../../js/core/public-domain.js';
import { catalogTitle } from '../../js/core/catalog-title.js';
import { judge, lengthOf, titleKeys } from '../../scripts/lib/archive-match.mjs';
import { check, everyVideo, find, findOnCommons, format, without } from '../../scripts/free-sources.mjs';
import { judgeCommons, pageFacts } from '../../scripts/lib/commons-match.mjs';

const read = (name) => JSON.parse(readFileSync(new URL(`../../data/${name}`, import.meta.url), 'utf8'));
const IN_2026 = Date.parse('2026-12-30');
const film = { tmdbId: 961, title: 'The General', year: 1926, item: 'The_General', file: 'The General #1.mp4', seconds: 4724, height: 480 };
const licence = { name: 'CC BY 4.0', credit: '© Someone', evidence: 'https://example.org/licence' };

test('a film is free by age 95 years after the year it came out, and not a day sooner', () => {
  assert.equal(publicDomainThrough(IN_2026), 1930);
  assert.equal(publicDomainThrough(Date.parse('2027-01-01T00:00:00Z')), 1931);
  assert.equal(sourceProblem({ ...film, year: 1930 }, IN_2026), null);
  assert.match(sourceProblem({ ...film, year: 1931 }, IN_2026), /public domain/);
  assert.equal(sourceProblem({ ...film, year: 1931 }, Date.parse('2027-01-02')), null);
});

test('a newer film needs a named open licence, a credit and a page that proves it', () => {
  const modern = { ...film, year: 2020 };
  assert.equal(sourceProblem({ ...modern, licence }, IN_2026), null);
  for (const bad of [{ ...licence, name: 'CC BY-NC-ND 4.0' }, { ...licence, evidence: undefined }, { ...licence, credit: '' }]) assert.match(sourceProblem({ ...modern, licence: bad }, IN_2026), /licence/);
});

test('an entry can only lead to the provider, whatever it says', () => {
  assert.equal(videoAddress({ provider: 'internet-archive', ...film }), 'https://archive.org/download/The_General/The%20General%20%231.mp4');
  assert.equal(providerPage({ provider: 'internet-archive', ...film }), 'https://archive.org/details/The_General');
  for (const patch of [{ item: '../evil' }, { item: 'https://evil.test/x' }, { file: '//evil.test/a.mp4' }, { file: '../../a.mp4' }, { file: 'a/../../b.mp4' }, { file: 'movie.m3u8' }, { provider: 'somewhere-else' }, { seconds: 0 }, { tmdbId: '961' }]) {
    assert.ok(sourceProblem({ ...film, ...patch }, IN_2026), JSON.stringify(patch));
    assert.equal(readSources({ movies: [{ ...film, ...patch }] }, IN_2026).size, 0);
  }
});

test('a catalogue film is playable with a verified source and only then', () => {
  const item = { id: 961, type: 'movie', title: 'The General', genres: [] };
  assert.equal(catalogTitle(item).playable, false);
  const source = readSources({ checkedAt: '2026-12-30', movies: [film] }, IN_2026).get(961);
  assert.equal(catalogTitle(item, source).playable, true);
  const media = mediaOf(source);
  assert.equal(media.kind, 'progressive');
  assert.deepEqual(media.fallbacks, [], 'there is never a second provider to fall back to');
  assert.match(rightsNote(source, IN_2026), /Released in 1926.*before 1931.*United States/);
});

test('a source is asked about before it plays; a removed one never plays', async () => {
  const source = { provider: 'internet-archive', ...film };
  const there = { metadata: { identifier: 'The_General' }, files: [{ name: film.file }] };
  assert.equal(stillThere(there, source), 'ok');
  for (const record of [{}, { ...there, is_dark: true }, { ...there, files: [] }, { ...there, files: [{ name: film.file, private: 'true' }] }, { ...there, metadata: { 'access-restricted-item': 'true' } }]) assert.equal(stillThere(record, source), 'gone');
  const asked = [];
  const reply = (body, ok = true) => async (url) => { asked.push(url); return { ok, json: async () => body }; };
  assert.equal(await confirmSource(source, { fetchImpl: reply(there) }), 'ok');
  await assert.rejects(confirmSource(source, { fetchImpl: reply({}) }), { code: 'SOURCE_REMOVED' });
  assert.equal(await confirmSource(source, { fetchImpl: reply(null, false) }), 'unknown');
  assert.equal(await confirmSource(source, { fetchImpl: async () => { throw new TypeError('offline'); } }), 'unknown');
  assert.deepEqual([...new Set(asked)], ['https://archive.org/metadata/The_General']);
});

const record = (md = {}, files) => ({
  metadata: { identifier: 'silent-cops', title: 'Cops (1922)', mediatype: 'movies', collection: ['silent_films'], creator: 'Buster Keaton', ...md },
  files: files || [{ name: 'cops.avi', source: 'original', format: 'Cinepack', length: '18:10', height: '480' }, { name: 'cops.mp4', source: 'derivative', format: 'h.264', length: '1090.2', height: '480' }],
});
const cops = { title: 'Cops', year: 1922, runtimeMin: 18, directors: ['Edward F. Cline', 'Buster Keaton'] };

test('an Archive item counts when title, year, director and length all agree', () => {
  assert.deepEqual(judge(record(), cops), { file: 'cops.mp4', seconds: 1090, height: 480 });
  const refused = (md, files, f = cops) => judge(record(md, files), f).refused;
  assert.match(refused({ licenseurl: 'http://creativecommons.org/licenses/by-nc-nd/3.0/' }), /licence/);
  assert.equal(refused({ licenseurl: 'http://creativecommons.org/publicdomain/mark/1.0/' }), undefined);
  assert.match(refused({ description: 'New score by a living <b>composer</b>' }), /newer work/);
  assert.match(refused({ description: 'From the Kino Blu-ray' }), /newer work/);
  assert.match(refused({ identifier: 'cops-1922-synced-music' }), /newer work/);
  assert.match(refused({ description: 'con subtítulos' }), /subtitles/);
  assert.match(refused({ title: 'Cops (1922, 2010 version)' }), /year/);
  assert.match(refused({ title: 'Cops (1929)' }), /year/);
  assert.match(refused({ creator: 'Someone Else' }), /director/);
  assert.match(refused({ 'access-restricted-item': 'true' }), /restricted/);
  assert.match(refused({}, null, { ...cops, runtimeMin: 60 }), /length/);
  assert.match(refused({}, [{ name: 'a.avi', source: 'original' }, { name: 'b.avi', source: 'original' }]), /more than one/);
  assert.match(refused({}, [{ name: 'cops.mp4', source: 'original', format: 'h.264', length: '1090', height: '1080' }]), /recent transfer/);
  assert.match(refused({}, [{ name: 'cops.mp4', source: 'original', format: 'MPEG4', length: '1090', height: '480' }]), /MP4/);
  assert.equal(judge({}, cops).refused, 'not there');
  assert.equal(lengthOf('1:18:44'), 4724);
  assert.ok(titleKeys('Das Kabinett (The Cabinet) 1920').includes('cabinet'));
});

test('sources:check and sources:find read descriptions only', async () => {
  const asked = [];
  const archive = { 'https://archive.org/metadata/The_General': { metadata: {}, files: [{ name: film.file }] }, 'https://archive.org/metadata/Gone': {} };
  const seen = await check({ movies: [film, { ...film, item: 'Gone' }, { ...film, item: 'Quiet' }] }, { wait: 0, get: async (url) => { asked.push(url); if (url.endsWith('Quiet')) throw new Error('down'); return archive[url]; } });
  assert.deepEqual([seen.ok.length, seen.gone.length, seen.unknown.length], [1, 1, 1]);
  const found = await find({
    service: 'https://catalog.test', origin: 'https://site.test', have: new Set([1]), from: 1922, to: 1922, wait: 0,
    get: async (url, headers) => {
      asked.push(url);
      if (url.startsWith('https://catalog.test')) assert.equal(headers.Origin, 'https://site.test');
      if (url.includes('/discover/')) return { total_pages: 1, results: [{ id: 1, title: 'Known', original_title: 'Known', release_date: '1922-01-01' }, { id: 2, title: 'Cops', original_title: 'Cops', release_date: '1922-02-01' }] };
      if (url.includes('/movie/2')) return { runtime: 18, credits: { crew: [{ job: 'Director', name: 'Buster Keaton' }] } };
      if (url.includes('advancedsearch')) return { response: { docs: [{ identifier: 'other', title: 'Cops and Robbers' }, { identifier: 'silent-cops', title: 'Cops (1922)' }] } };
      return record();
    },
  });
  assert.deepEqual(found, [{ tmdbId: 2, title: 'Cops', year: 1922, item: 'silent-cops', file: 'cops.mp4', seconds: 1090, height: 480 }]);
  assert.ok(asked.every((u) => !u.includes('/download/')), 'no video address is ever fetched');
});

const commons = { provider: 'wikimedia-commons', file: 'It\'s_a_film.webm', dir: 'd/de', heights: [240, 480, 1080], mov: true, seconds: 1300 };
const series = { tmdbId: 7, title: 'Show', year: 2007, provider: 'wikimedia-commons', licence, videos: [
  { season: 2, episodes: [{ number: 1, name: 'C' }], ...commons },
  { season: 1, episodes: [{ number: 3, name: 'A' }, { number: 4, name: 'B', at: 600 }], ...commons },
] };

test('Commons: addresses are built from the file’s name, with smaller copies and one for older browsers', () => {
  const m = mediaOf({ ...film, ...commons, year: 1920 });
  const base = 'https://upload.wikimedia.org/wikipedia/commons/transcoded/d/de/It%27s_a_film.webm/It%27s_a_film.webm.';
  assert.equal(m.src, `${base}480p.vp9.webm`);
  assert.deepEqual(m.variants.map((v) => v.src), [240, 480, 1080].map((n) => `${base}${n}p.vp9.webm`));
  assert.deepEqual(m.fallbacks.map((f) => f.src), [`${base}360p.mpeg4.mov`]);
  const whole = { ...film, ...commons, year: 1920, heights: undefined, original: 720 };
  assert.equal(sourceProblem(whole, IN_2026), null);
  assert.equal(mediaOf(whole).src, 'https://upload.wikimedia.org/wikipedia/commons/d/de/It%27s_a_film.webm');
  assert.ok(sourceProblem({ ...whole, file: 'old.ogv' }, IN_2026), 'browsers no longer play the older kind');
  assert.match(mediaOf({ ...film, ...commons, heights: [240, 1080] }).src, /1080p/);
  for (const patch of [{ file: 'a/b.webm' }, { file: 'x.exe' }, { dir: 'd/ee' }, { dir: '../..' }, { heights: [] }, { heights: ['480'] }]) assert.ok(sourceProblem({ ...film, ...commons, year: 1920, ...patch }, IN_2026), JSON.stringify(patch));
});

test('a later film needs grounds: made by the government, or never renewed', () => {
  const later = { ...film, ...commons, year: 1950 };
  assert.ok(sourceProblem(later, IN_2026));
  assert.equal(sourceProblem({ ...later, basis: 'not-renewed' }, IN_2026), null);
  assert.ok(sourceProblem({ ...later, basis: 'not-renewed', year: 1964 }, IN_2026), 'renewal became automatic');
  assert.equal(sourceProblem({ ...later, basis: 'us-government', year: 1975 }, IN_2026), null);
  assert.ok(sourceProblem({ ...later, basis: 'someone said so' }, IN_2026));
  assert.match(rightsNote({ ...later, basis: 'not-renewed' }, IN_2026), /No renewal/);
});

test('a series: videos in order, both episodes of a file, and nothing invented', () => {
  const s = readShows({ shows: [series] }, IN_2026).get(7);
  assert.deepEqual(episodesOf(s).map((e) => [e.id, e.at || 0]), [['s1e3', 0], ['s1e4', 600], ['s2e1', 0]]);
  assert.deepEqual(s.seasons.map((x) => x.episodes.map((e) => e.name)), [['A / B'], ['C']]);
  assert.equal(mediaOf(s, s.videos[0]).episodeId, 's1e3');
  assert.ok(showProblem({ ...series, licence: undefined }, IN_2026));
  const broken = [{ season: 1, episodes: [], ...commons }, { season: 1, episodes: [{ number: 1, name: 'A' }, { number: 2, name: 'B', at: 9999 }], ...commons }, { season: 1, episodes: [{ number: 1, name: 'A' }], ...commons, dir: 'x' }];
  assert.equal(readShows({ shows: [{ ...series, videos: broken }] }, IN_2026).size, 0);
});

const page = (over = {}, templates = ['PD-US-not renewed']) => pageFacts({ title: 'File:Film (1950).webm', templates: templates.map((t) => ({ title: `Template:${t}` })), videoinfo: [{ url: 'https://upload.wikimedia.org/wikipedia/commons/d/de/Film_(1950).webm?utm=1', duration: 4200, derivatives: [{ transcodekey: '480p.vp9.webm' }, { transcodekey: '360p.mpeg4.mov' }], extmetadata: { LicenseShortName: { value: 'Public domain' }, Artist: { value: '<b>Someone</b>' } }, ...over }] });

test('a Commons file counts when it is the whole film and its grounds hold', () => {
  const f = { title: 'Film', year: 1950, releaseDate: '1950-03-01', runtimeMin: 70, countries: ['US'], writing: ['Screenplay'] };
  const ok = judgeCommons(page(), f, IN_2026);
  assert.equal(ok.basis, 'not-renewed');
  assert.ok(ok.review, 'a person checks the renewal records');
  assert.equal(ok.dir, 'd/de');
  const no = (p, patch = {}) => judgeCommons(p, { ...f, ...patch }, IN_2026).refused;
  assert.match(no(page({ duration: 150 })), /length/);
  assert.match(no(page(), { writing: ['Novel'] }), /another work/);
  assert.match(no(page(), { countries: ['US', 'GB'] }), /American/);
  assert.match(no(page(), { year: 1956, releaseDate: '1956-01-01' }), /year/);
  assert.match(no(page({}, ['PD-Russia'])), /grounds/);
  assert.match(no(page({ derivatives: [] })), /browser/);
  assert.match(no(page({ url: 'https://upload.wikimedia.org/wikipedia/commons/d/de/Film_trailer.webm' })), /whole film/);
  assert.equal(judgeCommons(page({}, ['PD-USGov-Military-Army']), f, IN_2026).basis, 'us-government');
  assert.match(no(page({ extmetadata: { LicenseShortName: { value: 'CC BY-NC 4.0' }, Artist: { value: 'A' } } }, [])), /licence/);
});

test('the finder and the checker read descriptions only', async () => {
  const asked = [];
  const found = await findOnCommons({
    service: 'https://catalog.test', origin: 'https://site.test', have: new Set([1]), wait: 0,
    get: async (url) => {
      asked.push(url);
      if (url.includes('wikidata')) return { results: { bindings: [1, 2].map((id) => ({ tmdb: { value: String(id) }, file: { value: `http://commons.wikimedia.org/wiki/Special:FilePath/Film${id === 2 ? '%20(1925)' : ''}.webm` } })) } };
      if (url.includes('commons.wikimedia')) return { query: { pages: [{ title: 'File:Film (1925).webm', templates: [], videoinfo: [{ url: 'https://upload.wikimedia.org/wikipedia/commons/d/de/Film_(1925).webm', duration: 600, derivatives: [{ transcodekey: '240p.vp9.webm' }] }] }] } };
      return { title: 'Film', release_date: '1925-05-05', runtime: 10, credits: { crew: [] } };
    },
  });
  assert.deepEqual(found.map((f) => [f.entry.tmdbId, f.entry.file, f.review]), [[2, 'Film_(1925).webm', undefined]]);
  assert.ok(asked.every((u) => !u.startsWith('https://upload.')));
  const data = { movies: [film], shows: [series] };
  assert.equal(everyVideo(data).length, 3);
  const { ok, gone } = await check(data, { wait: 0, get: async (url) => (url.includes('archive.org') ? {} : { query: { pages: [{ imageinfo: [{}] }] } }) });
  assert.deepEqual([ok.length, gone.map((v) => v.entry)], [2, [film]]);
  assert.deepEqual(without(data, new Set([film, ...series.videos])), { movies: [], shows: [] });
});

test('data/free-sources.json: every entry may be used, once, and is not one of Lumina’s own titles', () => {
  const data = read('free-sources.json');
  assert.ok(data.movies.length > 100 && data.shows.length > 5);
  assert.match(data.checkedAt, /^\d{4}-\d\d-\d\d$/);
  const own = (type) => new Set(read('library.json').titles.filter((t) => t.type === type).map((t) => t.tmdbId));
  for (const v of everyVideo(data)) assert.equal(v.problem, null, `${v.name}: ${v.problem}`);
  for (const m of data.movies) {
    assert.ok(!own('movie').has(m.tmdbId), m.title);
    assert.ok(m.licence || m.basis || m.year <= 1930, m.title);
  }
  for (const s of data.shows) assert.ok(!own('series').has(s.tmdbId), s.title);
  for (const list of [data.movies.map((m) => m.tmdbId), data.shows.map((s) => s.tmdbId), data.movies.map((m) => m.item || m.file), data.shows.flatMap((s) => s.videos.map((v) => v.file)), data.shows.flatMap((s) => s.videos.flatMap((v) => v.episodes.map((e) => `${s.tmdbId}|${v.season}|${e.number}`)))]) assert.equal(new Set(list).size, list.length);
  assert.equal(format(data), readFileSync(new URL('../../data/free-sources.json', import.meta.url), 'utf8'), 'one entry per line');
});
