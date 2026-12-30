// Lumina playback service: a small Cloudflare Worker for sites on static hosting, which cannot
// keep a secret. The player asks it for a title; it checks who is asking, looks the title up in
// the site's own data/library.json, and answers with a signed address that expires.
//
// It fails closed. Without VIEWER_CODES it refuses everyone, unless PUBLIC_PLAYBACK is "true",
// and it only ever signs videos that are listed in the catalog.
// Set-up, variables and secrets: docs/VIDEO_HOSTING.md.
import { episodeSource } from '../../js/core/library.js';
import { isHostedSource } from '../../js/core/video-source.js';
import { VideoHostError, hostSettings, signHostedSource } from '../../server/services/media/video-hosts.js';

const MIN_CODE_LENGTH = 12;
const enc = new TextEncoder();

const refuse = (status, code, message) => ({ status, body: { error: { code, message } } });

async function sha256(text) {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(text)));
}

/** Compares digests over their full length, so timing says nothing about a near miss. */
async function matchesAny(given, codes) {
  const g = await sha256(given);
  let ok = false;
  for (const c of codes) {
    const d = await sha256(c);
    let diff = 0;
    for (let i = 0; i < d.length; i++) diff |= d[i] ^ g[i];
    if (diff === 0) ok = true;
  }
  return ok;
}

/** The code travels percent-encoded, because headers only carry plain ASCII safely. */
function readCode(header) {
  const m = /^Bearer (\S{1,600})$/.exec(header || '');
  try {
    return m ? decodeURIComponent(m[1]) : null;
  } catch {
    return null;
  }
}

async function answer(request, env) {
  const codes = (env.VIEWER_CODES || '').split(',').map((c) => c.trim()).filter((c) => c.length >= MIN_CODE_LENGTH);
  const open = env.PUBLIC_PLAYBACK === 'true';
  if (!open && !codes.length) return refuse(503, 'PLAYBACK_NOT_CONFIGURED', 'Playback is not set up yet.');

  if (env.LIMITER) {
    const { success } = await env.LIMITER.limit({ key: request.headers.get('CF-Connecting-IP') || 'unknown' });
    if (!success) return refuse(429, 'RATE_LIMITED', 'Too many attempts. Wait a minute and try again.');
  }
  if (!open) {
    const given = readCode(request.headers.get('Authorization'));
    if (!given) return refuse(401, 'ACCESS_CODE_REQUIRED', 'An access code is needed to watch.');
    if (!(await matchesAny(given, codes))) return refuse(401, 'ACCESS_CODE_INVALID', 'That access code is not valid.');
  }

  const { titleId, episodeId = null } = await request.json().catch(() => ({}));
  if (typeof titleId !== 'string' || (episodeId !== null && typeof episodeId !== 'string')) return refuse(400, 'BAD_REQUEST', 'A title is needed.');

  const res = await fetch(new URL('data/library.json', `${env.SITE_URL.replace(/\/+$/, '')}/`), { cf: { cacheTtl: 300, cacheEverything: true } });
  if (!res.ok) return refuse(502, 'CATALOG_UNAVAILABLE', 'The catalog could not be read.');
  const entry = ((await res.json()).titles || []).find((t) => t.id === titleId);
  const source = entry && (entry.type === 'series' ? episodeSource(entry, episodeId) : entry.videoSource);
  if (!isHostedSource(source)) return refuse(404, 'MEDIA_UNAVAILABLE', 'No playable video is available for this title yet.');
  return { status: 200, body: await signHostedSource(source, hostSettings(env)) };
}

export default {
  async fetch(request, env) {
    const origin = request.headers.get('Origin');
    const allowed = (env.ALLOWED_ORIGINS || new URL(env.SITE_URL).origin).split(',').map((o) => o.trim());
    const headers = { 'Cache-Control': 'no-store', 'Content-Type': 'application/json', 'X-Content-Type-Options': 'nosniff', Vary: 'Origin' };
    const reply = ({ status, body }) => new Response(body ? JSON.stringify(body) : null, { status, headers });
    if (!origin || !allowed.includes(origin)) return reply(refuse(403, 'ORIGIN_NOT_ALLOWED', 'This site may not use this service.'));
    headers['Access-Control-Allow-Origin'] = origin;
    if (request.method === 'OPTIONS') {
      Object.assign(headers, { 'Access-Control-Allow-Methods': 'POST', 'Access-Control-Allow-Headers': 'Authorization, Content-Type', 'Access-Control-Max-Age': '86400' });
      return reply({ status: 204 });
    }
    if (request.method !== 'POST' || new URL(request.url).pathname !== '/playback') return reply(refuse(404, 'NOT_FOUND', 'Nothing here.'));
    try {
      return reply(await answer(request, env));
    } catch (err) {
      if (err instanceof VideoHostError) return reply(refuse(503, err.code, 'Playback is not set up yet.'));
      console.error('playback failed', err?.name);
      return reply(refuse(500, 'INTERNAL', 'Something went wrong. Please try again.'));
    }
  },
};
