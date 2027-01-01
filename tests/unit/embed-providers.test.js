// The embed provider table and embed entries of data/free-sources.json.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { checkHost, embedUrl, FRAME_ORIGINS, HOSTS, HOST_ORDER, isHost, sandboxed } from '../../js/core/embed-providers.js';
import { embedMedia, embedOf, embedReports, episodesOf, mediaOf, readEmbeds, sourceOf, sourceProblem } from '../../js/core/free-sources.js';
import { format } from '../../scripts/free-sources.mjs';

const entry = (o = {}) => ({ tmdbId: 550, type: 'movie', provider: 'vidlink', checkedAt: '2026-12-31T00:00:00Z', title: 'Fight Club', year: 1999, ...o });

test('VidLink runs without the sandbox attribute; the other hosts are sandboxed', () => {
  // VidLink refuses to play in a sandboxed frame ("Please Disable Sandbox"), so its entry is
  // the one with sandbox: false. A host that does not say defaults to sandboxed.
  assert.equal(HOSTS.vidlink.sandbox, false);
  assert.equal(sandboxed('vidlink'), false);
  for (const host of HOST_ORDER.filter((h) => h !== 'vidlink')) {
    assert.notEqual(HOSTS[host].sandbox, false, host);
    assert.equal(sandboxed(host), true, host);
  }
  // Unlisted hosts are not trusted to run unsandboxed.
  assert.equal(sandboxed('unknown.host'), true);
  assert.equal(sandboxed('constructor'), true);
});

test('every host builds an address only on its own origin, from numbers alone', () => {
  assert.ok(HOST_ORDER.length >= 1);
  for (const host of HOST_ORDER) {
    assert.ok(isHost(host));
    const movie = embedUrl(host, { tmdbId: 550 });
    const episode = embedUrl(host, { tmdbId: 1396, season: 1, episode: 2 });
    assert.match(movie, /^https:\/\//);
    assert.equal(new URL(movie).origin, HOSTS[host].origin);
    assert.equal(new URL(episode).origin, HOSTS[host].origin);
    assert.ok(movie.includes('550') && episode.includes('1396') && episode.includes('2'));
  }
  for (const bad of [{ tmdbId: 0 }, { tmdbId: '550' }, { tmdbId: 550, season: 1 }, { tmdbId: 550, season: -1, episode: 1 }, { tmdbId: 550, season: 1, episode: 0 }]) {
    assert.equal(embedUrl('vidlink', bad), null, JSON.stringify(bad));
  }
  assert.equal(embedUrl('evil.example', { tmdbId: 550 }), null);
  assert.equal(embedUrl('constructor', { tmdbId: 550 }), null);
});

test('the site CSP allows every host that can be framed', () => {
  const html = readFileSync(new URL('../../index.html', import.meta.url), 'utf8');
  const policy = /http-equiv="Content-Security-Policy" content="([^"]+)"/.exec(html)?.[1] || '';
  const frame = policy.split(';').map((x) => x.trim()).find((x) => x.startsWith('frame-src')) || '';
  assert.ok(!frame.includes("'none'"), 'frame-src must not be none once embed players exist');
  for (const origin of FRAME_ORIGINS) assert.ok(frame.includes(origin), origin);
});

test('a health check needs both a 200 and the host’s player marker', async () => {
  const reply = (status, body) => async () => ({ status, text: async () => body });
  assert.equal((await checkHost('vidlink', { tmdbId: 550 }, { fetchImpl: reply(200, '<title>VidLink</title>__next_f') })).ok, true);
  assert.equal((await checkHost('vidlink', { tmdbId: 550 }, { fetchImpl: reply(200, '<title>Domain for sale</title>') })).ok, false);
  assert.equal((await checkHost('vidlink', { tmdbId: 550 }, { fetchImpl: reply(500, '<title>VidLink</title>__next_f') })).ok, false);
  assert.equal((await checkHost('vidlink', { tmdbId: 550 }, { fetchImpl: async () => { throw new Error('offline'); } })).ok, false);
  assert.equal((await checkHost('nope', { tmdbId: 550 }, { fetchImpl: reply(200, '') })).ok, false);
});

test('an embed entry is accepted on the host table alone, and existing rules are unchanged', () => {
  const embed = (o) => ({ ...entry(o), basis: 'embed' });
  assert.equal(sourceProblem(embed()), null);
  assert.equal(sourceProblem(embed({ type: 'tv', season: 1, episode: 1 })), null);
  assert.match(sourceProblem(embed({ provider: 'vidsrc.cc' })), /embed host/);
  assert.match(sourceProblem(embed({ provider: 'https://evil.example' })), /embed host/);
  assert.match(sourceProblem(embed({ season: 1, episode: 0 })), /embed/);
  // A licensed entry still needs its proof, and a film still needs its file.
  assert.match(sourceProblem({ tmdbId: 1, title: 'X', year: 2020, provider: 'internet-archive', item: 'item-x', file: 'x.mp4', seconds: 10 }), /public domain/);
  assert.match(sourceProblem({ tmdbId: 1, title: 'X', year: 2020, provider: 'internet-archive', item: 'item-x', file: 'x.mp4', seconds: 10, licence: { name: 'CC BY 4.0', credit: 'c' } }), /licence/);
});

test('embeds are grouped per title in host-table order, and a licensed film wins over them', () => {
  const data = {
    embeds: [entry({ provider: 'vidsrc.su' }), entry({ provider: 'vidlink' }), entry({ provider: 'vidsrc.me' }), entry({ provider: 'vidsrc.me', tmdbId: 1396, type: 'tv', title: 'Breaking Bad', year: 2008, season: 1, episode: 1 }), entry({ provider: 'vidsrc.cc' })],
  };
  const embeds = readEmbeds(data);
  assert.deepEqual(embeds.get(550).providers, ['vidlink', 'vidsrc.me', 'vidsrc.su']);
  assert.equal(embeds.has(1396), true);
  const media = mediaOf(embeds.get(550));
  assert.equal(media.kind, 'embed');
  assert.deepEqual(media.players.map((p) => p.provider), ['vidlink', 'vidsrc.me', 'vidsrc.su']);
  assert.match(media.players[0].src, /^https:\/\/vidlink\.pro\/movie\/550$/);
  const ep = embedMedia(embeds.get(1396), 2, 3);
  assert.equal(ep.episodeId, 's2e3');
  assert.match(ep.players[0].src, /^https:\/\/vidsrc\.me\/embed\/tv\?tmdb=1396&season=2&episode=3$/);
});

test('embed reports are kept per title and episode', () => {
  const store = new Map();
  globalThis.localStorage = { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) };
  embedReports.report('catalog-movie-1', null, 'vidlink');
  embedReports.report('catalog-movie-1', null, 'vidlink');
  assert.equal(embedReports.broken('catalog-movie-1', null).vidlink.count, 2);
  assert.deepEqual(embedReports.broken('catalog-movie-1', 's1e1'), {});
  embedReports.clear('catalog-movie-1');
  assert.deepEqual(embedReports.broken('catalog-movie-1'), {});
  delete globalThis.localStorage;
});

test('data/free-sources.json with embeds still reads and formats', () => {
  const data = JSON.parse(readFileSync(new URL('../../data/free-sources.json', import.meta.url), 'utf8'));
  if (data.embeds) {
    assert.equal(format(data), readFileSync(new URL('../../data/free-sources.json', import.meta.url), 'utf8').replace(/\r\n/g, '\n'), 'one entry per line');
    for (const e of data.embeds) assert.equal(sourceProblem({ ...e, basis: 'embed' }), null);
  }
  assert.equal(episodesOf({ providers: ['vidlink'] }).length, 0, 'an embed-only series has no listed videos to trip over');
});
