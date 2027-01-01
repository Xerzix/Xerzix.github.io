// Third-party embed players for titles of the full catalogue, and how to reach each one.
// Shared by the browser (js/core/free-sources.js) and by scripts/sync-catalog.mjs, which
// health-checks every host before an entry for it is written. Pure: no DOM, no top-level I/O.
//
// An entry in data/free-sources.json names a host from this table, never an address, so a
// source can only ever lead to a player that is listed here. The order of HOSTS is the order
// the player tries them in: the first entry is the one that answered best when it was checked.
//
// Verified live on 31 December 2026 (docs/EMBED_SOURCES.md records what each one returned).
// Hosts that failed are not listed: see docs/EMBED_SOURCES.md for the ones that were dropped.

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
const DAY = 86_400_000;

/** The id part of a URL path: only digits, so nothing a catalogue number holds can leave the host. */
const num = (n) => (Number.isInteger(n) && n >= 0 ? String(n) : null);

export const HOSTS = {
  vidlink: {
    name: 'VidLink',
    origin: 'https://vidlink.pro',
    // VidLink checks for the sandbox attribute and shows "Please Disable Sandbox" instead of
    // playing. Its frame is mounted without one.
    sandbox: false,
    url: (id, season, episode) => (season === null || season === undefined
      ? `https://vidlink.pro/movie/${num(id)}`
      : `https://vidlink.pro/tv/${num(id)}/${num(season)}/${num(episode)}`),
    // The page is server-rendered with the title in its <title> and the player in it; a
    // title it does not know answers 500.
    ok: (body) => /<title>\s*VidLink\b/i.test(body) && /__next_f/.test(body),
  },
  'vidsrc.me': {
    name: 'VidSrc',
    origin: 'https://vidsrc.me',
    sandbox: true,
    // vidsrc.me redirects to vidsrc.sh, so the player page that actually loads is there.
    origins: ['https://vidsrc.sh'],
    url: (id, season, episode) => (season === null || season === undefined
      ? `https://vidsrc.me/embed/movie?tmdb=${num(id)}`
      : `https://vidsrc.me/embed/tv?tmdb=${num(id)}&season=${num(season)}&episode=${num(episode)}`),
    // The page redirects to vidsrc.sh and holds a player frame filled in by vs_src.php.
    ok: (body) => /id="player_iframe"/.test(body) && /vs_src\.php/.test(body),
  },
  'vidsrc.su': {
    name: 'VidSrc SU',
    origin: 'https://vidsrc.su',
    sandbox: true,
    url: (id, season, episode) => (season === null || season === undefined
      ? `https://vidsrc.su/embed/movie/${num(id)}`
      : `https://vidsrc.su/embed/tv/${num(id)}/${num(season)}/${num(episode)}`),
    // A single-page player: the shell names its player bundle, and the page loads it.
    ok: (body) => /player-vendor/.test(body) && /id="root"/.test(body),
  },
};

/**
 * Whether the player mounts this host's frame with the sandbox attribute. Hosts do unless the
 * table says otherwise: a host that refuses to run sandboxed gets no attribute (see embed.js).
 */
export const sandboxed = (provider) => HOSTS[provider]?.sandbox !== false;

/** Host names in the order the player should try them. */
export const HOST_ORDER = Object.keys(HOSTS);

/** True for a host name this table knows. */
export const isHost = (name) => typeof name === 'string' && Object.prototype.hasOwnProperty.call(HOSTS, name);

/**
 * The player address for one title (or one episode of a series), or null when the arguments
 * do not name a host in the table and a catalogue number.
 */
export function embedUrl(provider, { tmdbId, season = null, episode = null } = {}) {
  if (!isHost(provider) || !Number.isInteger(tmdbId) || tmdbId < 1) return null;
  if ((season === null) !== (episode === null)) return null;
  if (season !== null && (!Number.isInteger(season) || season < 0 || !Number.isInteger(episode) || episode < 1)) return null;
  return HOSTS[provider].url(tmdbId, season, episode);
}

/** The origins the site's Content-Security-Policy must allow in frame-src for the table. */
export const FRAME_ORIGINS = [...new Set([...HOST_ORDER.flatMap((h) => [HOSTS[h].origin, ...(HOSTS[h].origins || [])])]), 'https://vidsrc.sh'];

/**
 * Asks one host whether it serves a player for this title. → { ok, status, ms, reason }
 * A 200 is not enough: the body must carry the host's player marker, so a parked domain or
 * an error page does not pass for a player.
 */
export async function checkHost(provider, { tmdbId = 550, season = null, episode = null } = {}, { fetchImpl = (...a) => fetch(...a), timeoutMs = 15_000, now = Date.now } = {}) {
  const started = now();
  const url = embedUrl(provider, { tmdbId, season, episode });
  if (!url) return { ok: false, status: 0, ms: 0, reason: 'bad arguments' };
  try {
    const res = await fetchImpl(url, { headers: { 'User-Agent': UA, Accept: 'text/html,application/xhtml+xml' }, redirect: 'follow', signal: AbortSignal.timeout(timeoutMs) });
    const body = await res.text();
    const ok = res.status === 200 && HOSTS[provider].ok(body);
    return { ok, status: res.status, ms: now() - started, reason: ok ? null : res.status !== 200 ? `HTTP ${res.status}` : 'no player in the page', url };
  } catch (err) {
    return { ok: false, status: 0, ms: now() - started, reason: err?.name === 'TimeoutError' ? 'timed out' : String(err?.cause?.code || err?.message || 'unreachable'), url };
  }
}

/**
 * Checks every host in the table, each with a film and, where a probe series is given, an
 * episode. One host failing never stops the others. → { [provider]: { ok, checkedAt, probes } }
 */
export async function checkHosts({ movies = [550], episodes = [], now = Date.now, ...opts } = {}) {
  const result = {};
  for (const provider of HOST_ORDER) {
    const probes = [];
    for (const tmdbId of movies.slice(0, 2)) probes.push(await checkHost(provider, { tmdbId }, { ...opts, now }));
    for (const [tmdbId, season, episode] of episodes.slice(0, 1)) probes.push(await checkHost(provider, { tmdbId, season, episode }, { ...opts, now }));
    result[provider] = { ok: probes.length > 0 && probes.every((p) => p.ok), checkedAt: new Date(now()).toISOString(), probes };
  }
  return result;
}

/** Entries older than this are checked again even if nothing else changed. */
export const RECHECK_AFTER_MS = 7 * DAY;
