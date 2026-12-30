// Static hosting only: turns a `bunny:` or `cloudflare:` source into an address the player can
// open. With a playback service set in data/playback.json the service signs it (the site holds
// no key); without one, the video must be public and only the host's name is needed.
import { ApiError } from './client.js';
import { parseVideoSource, playlistUrl } from '../core/video-source.js';
import { store } from '../core/storage.js';

const CODE_KEY = 'playback.code';
export const accessCode = {
  get: () => store.get(CODE_KEY, ''),
  set: (code) => store.set(CODE_KEY, code),
  clear: () => store.remove(CODE_KEY),
};

let settings = null;
/** data/playback.json: { service: string|null, hosts: { bunny, cloudflare } }. Public values only. */
async function playbackSettings() {
  settings ??= fetch('data/playback.json', { cache: 'no-cache' }).then((r) => (r.ok ? r.json() : {})).catch(() => {
    settings = null;
    return {};
  });
  return settings;
}

/** Extra media fields for a hosted source ({ src, kind, expiresAt }), or {} for any other. */
export async function hostedPlayback(media, { titleId, episodeId }) {
  const ref = parseVideoSource(media.src);
  if (!ref?.host) return {};
  const { service, hosts } = await playbackSettings();
  if (!service) {
    const src = playlistUrl(ref, hosts);
    if (!src) throw new ApiError(503, 'PLAYBACK_NOT_CONFIGURED', 'This title is still being set up.');
    return { src, kind: 'hls' };
  }
  const code = accessCode.get();
  let res;
  try {
    res = await fetch(`${service.replace(/\/+$/, '')}/playback`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(code ? { Authorization: `Bearer ${encodeURIComponent(code)}` } : {}) },
      body: JSON.stringify({ titleId, episodeId }),
    });
  } catch {
    throw new ApiError(0, 'NETWORK', 'We could not reach Lumina. Check your connection and try again.');
  }
  const data = await res.json().catch(() => null);
  if (!res.ok || !data?.src) {
    if (data?.error?.code === 'ACCESS_CODE_INVALID') accessCode.clear();
    throw new ApiError(res.status, data?.error?.code || 'HTTP_ERROR', data?.error?.message || 'Playback could not start.');
  }
  return { src: data.src, kind: data.kind || 'hls', expiresAt: data.expiresAt || null };
}
