// The free films: which entries may be used, how an Archive item is judged, and the real list.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { confirmSource, mediaOf, providerPage, readSources, rightsNote, sourceProblem, stillThere, videoAddress } from '../../js/core/free-sources.js';
import { publicDomainThrough } from '../../js/core/public-domain.js';
import { catalogTitle } from '../../js/core/catalog-title.js';
import { judge, lengthOf, titleKeys } from '../../scripts/lib/archive-match.mjs';
import { check, find, format } from '../../scripts/free-sources.mjs';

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
  const seen = await check([film, { ...film, item: 'Gone' }, { ...film, item: 'Quiet' }], { wait: 0, get: async (url) => { asked.push(url); if (url.endsWith('Quiet')) throw new Error('down'); return archive[url]; } });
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

test('data/free-sources.json: every entry may be used, once, and is not one of Lumina’s own titles', () => {
  const data = read('free-sources.json');
  assert.ok(data.movies.length > 100);
  assert.match(data.checkedAt, /^\d{4}-\d\d-\d\d$/);
  const own = new Set(read('library.json').titles.filter((t) => t.type === 'movie').map((t) => t.tmdbId));
  for (const m of data.movies) {
    assert.equal(sourceProblem(m), null, `${m.title}: ${sourceProblem(m)}`);
    assert.ok(!own.has(m.tmdbId), m.title);
    assert.ok(m.licence || m.year <= 1930, m.title);
  }
  for (const key of ['tmdbId', 'item']) assert.equal(new Set(data.movies.map((m) => m[key])).size, data.movies.length, key);
  assert.equal(format(data), readFileSync(new URL('../../data/free-sources.json', import.meta.url), 'utf8'), 'one film per line');
});
