// Signed, expiring playback addresses for videos kept at an external video host. Used by the
// Lumina server and by the playback service for static hosting (workers/playback), so it only
// uses Web Crypto and has no Node imports. Keys arrive as arguments and are never logged or
// returned: a browser only ever receives the finished address.
import { parseVideoSource, playlistUrl } from '../../../js/core/video-source.js';

const enc = new TextEncoder();
const base64url = (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

export class VideoHostError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

/**
 * Bunny CDN token authentication (advanced, HMAC-SHA256). The token covers the video's whole
 * directory and sits in the path, so the playlist's relative segment addresses carry it too.
 * https://docs.bunny.net/cdn/security/token-authentication/advanced
 */
export async function signBunny(id, { hostname, tokenKey }, expires) {
  const directory = `/${id}/`;
  const key = await crypto.subtle.importKey('raw', enc.encode(tokenKey), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const mac = await crypto.subtle.sign('HMAC', key, enc.encode(`${directory}${expires}token_path=${directory}`));
  return `https://${hostname}/bcdn_token=HS256-${base64url(mac)}&expires=${expires}&token_path=${encodeURIComponent(directory)}${directory}playlist.m3u8`;
}

/** Cloudflare accepts tokens that live for at most a day. */
const CLOUDFLARE_MAX_S = 24 * 3600 - 60;

/**
 * Cloudflare Stream signed token (RS256 JWT) in place of the video id. `jwk` is the value the
 * signing-key API returns: a JSON Web Key, base64-encoded.
 * https://developers.cloudflare.com/stream/viewing-videos/securing-your-stream/
 */
export async function signCloudflare(id, { hostname, keyId, jwk }, expires, now = Math.floor(Date.now() / 1000)) {
  const exp = Math.min(expires, now + CLOUDFLARE_MAX_S);
  const json = (o) => base64url(enc.encode(JSON.stringify(o)));
  const body = `${json({ alg: 'RS256', kid: keyId })}.${json({ sub: id, kid: keyId, exp })}`;
  const algorithm = { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' };
  const key = await crypto.subtle.importKey('jwk', JSON.parse(atob(jwk)), algorithm, false, ['sign']);
  const sig = await crypto.subtle.sign(algorithm, key, enc.encode(body));
  return { src: `https://${hostname}/${body}.${base64url(sig)}/manifest/video.m3u8`, expires: exp };
}

/** Host settings from environment variables (the same names on the server and the service). */
export function hostSettings(env = {}) {
  return {
    bunny: { hostname: env.BUNNY_HOSTNAME || '', tokenKey: env.BUNNY_TOKEN_KEY || '' },
    cloudflare: { hostname: env.CLOUDFLARE_STREAM_HOSTNAME || '', keyId: env.CLOUDFLARE_STREAM_KEY_ID || '', jwk: env.CLOUDFLARE_STREAM_JWK || '' },
    minutes: Math.min(Math.max(Number(env.PLAYBACK_URL_MINUTES) || 240, 5), 1440),
  };
}

/**
 * A `bunny:` or `cloudflare:` source → { src, kind: 'hls', expiresAt (unix seconds) }.
 * Refuses to answer with an unsigned address: a missing key is an error, not a public video.
 */
export async function signHostedSource(source, settings, now = Math.floor(Date.now() / 1000)) {
  const ref = parseVideoSource(source);
  if (!ref?.host) throw new VideoHostError('NOT_HOSTED', 'This title has no video at a video host.');
  const s = settings[ref.host];
  const ready = ref.host === 'bunny' ? s.hostname && s.tokenKey : s.hostname && s.keyId && s.jwk;
  if (!ready || !playlistUrl(ref, { [ref.host]: s.hostname })) throw new VideoHostError('PLAYBACK_NOT_CONFIGURED', `The ${ref.host} video host is not set up.`);
  const expires = now + settings.minutes * 60;
  if (ref.host === 'bunny') return { src: await signBunny(ref.id, s, expires), kind: 'hls', expiresAt: expires };
  const signed = await signCloudflare(ref.id, s, expires, now);
  return { src: signed.src, kind: 'hls', expiresAt: signed.expires };
}
