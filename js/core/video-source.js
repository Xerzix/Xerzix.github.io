// What a catalog entry's `videoSource` can be. Shared by the browser, the server and the
// playback service (workers/playback), so all three read an entry the same way. Nothing here
// is secret: signing keys live only in server/services/media/video-hosts.js's callers.
//
//   media/films/mine.mp4            a file in this site
//   https://cdn.example.com/a.m3u8  a public address
//   bunny:<video id>                a video in your Bunny Stream library
//   cloudflare:<video id>           a video in your Cloudflare Stream account

const HOSTED = {
  bunny: /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
  cloudflare: /^[0-9a-f]{32}$/i,
};

/** → { host: 'bunny'|'cloudflare', id } for a hosted video, { host: null, url } otherwise, or null. */
export function parseVideoSource(source) {
  const s = typeof source === 'string' ? source.trim() : '';
  if (!s) return null;
  const m = /^(bunny|cloudflare):(.*)$/i.exec(s);
  if (!m) return { host: null, url: s };
  const host = m[1].toLowerCase();
  const id = m[2].trim().toLowerCase();
  return HOSTED[host].test(id) ? { host, id } : null;
}

export const isHostedSource = (source) => !!parseVideoSource(source)?.host;

/** 'hls' or 'progressive' (a single file). Hosted videos are always HLS. */
export function sourceKind(source) {
  const p = parseVideoSource(source);
  if (p?.host) return 'hls';
  return /\.m3u8(?:$|[?#])/i.test(p?.url || '') ? 'hls' : 'progressive';
}

const HOSTNAME = /^[a-z0-9-]+(\.[a-z0-9-]+)+$/i;

/**
 * The address of a hosted video's HLS playlist. `hosts` holds the public names of your
 * accounts: { bunny: 'vz-….b-cdn.net', cloudflare: 'customer-….cloudflarestream.com' }.
 */
export function playlistUrl({ host, id }, hosts = {}) {
  const name = hosts[host];
  if (!name || !HOSTNAME.test(name)) return null;
  return host === 'bunny' ? `https://${name}/${id}/playlist.m3u8` : `https://${name}/${id}/manifest/video.m3u8`;
}
