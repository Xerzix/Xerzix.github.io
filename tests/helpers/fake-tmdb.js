// A stand-in for TMDB with tens of thousands of made-up titles, so paging, filters, sorting and
// search can be tested at full size without the network. It keeps TMDB's rules: 20 results a
// page, nothing past page 500, and a credential on every request.
import { readFileSync } from 'node:fs';

export const TOKEN = 'fake-v4-token-for-tests';
export const FILMS = 30_000;
export const SHOWS = 12_000;
const PAGE = 20;
const MOVIE_GENRES = [[28, 'Action'], [12, 'Adventure'], [16, 'Animation'], [35, 'Comedy'], [18, 'Drama'], [14, 'Fantasy'], [27, 'Horror'], [878, 'Science Fiction']].map(([id, name]) => ({ id, name }));
const TV_GENRES = [[10759, 'Action & Adventure'], [16, 'Animation'], [35, 'Comedy'], [18, 'Drama'], [10765, 'Sci-Fi & Fantasy']].map(([id, name]) => ({ id, name }));
const two = (n) => String(n).padStart(2, '0');

/** Real entries of data/library.json, as TMDB would list them (same artwork file, own id). */
export const library = JSON.parse(readFileSync(new URL('../../data/library.json', import.meta.url), 'utf8')).titles;
const file = (url) => url.slice(url.lastIndexOf('/'));

function build(kind, total) {
  const movie = kind === 'movie';
  const genres = movie ? MOVIE_GENRES : TV_GENRES;
  const shape = (id, title, date, extra) => ({
    id, ...(movie ? { title, original_title: title, release_date: date } : { name: title, original_name: title, first_air_date: date }),
    overview: `About ${title}.`, poster_path: `/p-${kind}-${id}.jpg`, backdrop_path: `/b-${kind}-${id}.jpg`, original_language: 'en', ...extra,
  });
  const known = library.filter((t) => (t.type === 'movie') === movie).map((t, i) => shape(t.tmdbId, t.title, t.releaseDate || `${t.year}-03-01`, {
    poster_path: file(t.poster), backdrop_path: file(t.backdrop), popularity: 5000 - i * 7, vote_average: 8.5 - i / 50, vote_count: 9000, genre_ids: [18],
  }));
  const taken = new Set(known.map((t) => t.id));
  const rest = Array.from({ length: total }, (_, i) => shape(i + 1, `${movie ? 'Film' : 'Show'} ${i + 1}`, `${1930 + (i * 7) % 99}-${two(1 + (i % 12))}-${two(1 + (i % 28))}`, {
    popularity: 4990 - i / 10, vote_average: ((i * 13) % 100) / 10, vote_count: (i * 17) % 1000, genre_ids: [genres[i % genres.length].id, genres[Math.floor(i / genres.length) % genres.length].id],
  }));
  return [...known, ...rest.filter((t) => !taken.has(t.id))].slice(0, total);
}
/** US ratings by id: some suit children, some do not, and every fifth title has none. */
const MOVIE_RATINGS = ['G', 'PG', 'R', null, 'PG-13'];
const TV_RATINGS = ['TV-Y', 'TV-PG', 'TV-MA', null, 'TV-14'];
export const ratingOf = (kind, id) => (kind === 'movie' ? MOVIE_RATINGS : TV_RATINGS)[id % 5];
const ORDER = ['NR', 'G', 'PG', 'PG-13', 'R', 'NC-17'];
const data = { movie: build('movie', FILMS), tv: build('tv', SHOWS) };

const sorted = new Map();

export const calls = [];
export const control = { mode: 'ok', noRatings: false }; // ok | down | busy-once

const reply = (status, body, headers = {}) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } });
function paged(list, page) {
  if (page < 1 || page > 500) return reply(400, { status_code: 22, status_message: 'Invalid page: Pages start at 1 and max at 500.' });
  return reply(200, { page, results: list.slice((page - 1) * PAGE, page * PAGE), total_pages: Math.ceil(list.length / PAGE), total_results: list.length });
}

/** Answers a request the way https://api.themoviedb.org/3 would. */
export async function fakeTmdb(target, init = {}) {
  const url = new URL(target);
  const p = url.pathname.replace(/^\/3/, '');
  const q = url.searchParams;
  calls.push(`${p}?${q}`);
  if (control.mode === 'down') return reply(503, {});
  if (control.mode === 'busy-once') {
    control.mode = 'ok';
    return reply(429, {}, { 'Retry-After': '1' });
  }
  if (new Headers(init.headers).get('Authorization') !== `Bearer ${TOKEN}`) return reply(401, { status_code: 7 });
  const page = Number(q.get('page') || 1);
  let m;
  if ((m = /^\/genre\/(movie|tv)\/list$/.exec(p))) return reply(200, { genres: m[1] === 'movie' ? MOVIE_GENRES : TV_GENRES });
  if ((m = /^\/discover\/(movie|tv)$/.exec(p))) {
    const field = m[1] === 'movie' ? 'release_date' : 'first_air_date';
    const param = m[1] === 'movie' ? 'primary_release_date' : 'first_air_date';
    const question = new URLSearchParams([...q].filter(([k]) => k !== 'page')).toString() + m[1];
    if (sorted.has(question)) return paged(sorted.get(question), page);
    let list = data[m[1]].filter((t) => (!q.get('with_genres') || q.get('with_genres').split('|').some((g) => t.genre_ids.includes(Number(g))))
      && (!q.get('certification.lte') || (ORDER.indexOf(ratingOf('movie', t.id) || 'NR') >= ORDER.indexOf(q.get('certification.gte')) && ORDER.indexOf(ratingOf('movie', t.id) || 'NR') <= ORDER.indexOf(q.get('certification.lte'))))
      && (!q.get(`${param}.gte`) || t[field] >= q.get(`${param}.gte`))
      && (!q.get(`${param}.lte`) || t[field] <= q.get(`${param}.lte`))
      && t.vote_count >= Number(q.get('vote_count.gte') || 0));
    const [by, dir] = (q.get('sort_by') || 'popularity.desc').split('.');
    const key = by === param ? field : by;
    const sign = dir === 'asc' ? 1 : -1;
    list = [...list].sort((a, b) => (a[key] < b[key] ? -sign : a[key] > b[key] ? sign : a.id - b.id));
    sorted.set(question, list);
    return paged(list, page);
  }
  if ((m = /^\/search\/(multi|movie|tv)$/.exec(p))) {
    const words = q.get('query').toLowerCase();
    const find = (kind) => data[kind].filter((t) => (t.title || t.name).toLowerCase().includes(words)).map((t) => ({ ...t, media_type: kind }));
    return paged(m[1] === 'multi' ? [...find('movie'), ...find('tv')] : find(m[1]), page);
  }
  if ((m = /^\/tv\/(\d+)\/season\/(\d+)$/.exec(p))) {
    return reply(200, { season_number: Number(m[2]), name: `Season ${m[2]}`, air_date: '2001-01-01', episodes: Array.from({ length: 8 }, (_, i) => ({ episode_number: i + 1, name: `Part ${i + 1} of season ${m[2]}`, overview: 'An episode.', air_date: '2001-01-02', runtime: 45, still_path: null })) });
  }
  if ((m = /^\/(movie|tv)\/(\d+)\/(release_dates|content_ratings)$/.exec(p))) {
    if (control.noRatings) return reply(500, {});
    const code = ratingOf(m[1], Number(m[2]));
    return reply(200, { results: m[1] === 'movie'
      // A film often has a second, unrated release; and other countries rate it differently.
      ? [{ iso_3166_1: 'DE', release_dates: [{ certification: '0' }] }, { iso_3166_1: 'US', release_dates: [{ type: 1, certification: '' }, ...(code ? [{ type: 3, certification: code }, { type: 5, certification: 'NR' }] : [])] }]
      : [{ iso_3166_1: 'GB', rating: 'U' }, ...(code ? [{ iso_3166_1: 'US', rating: code }] : [])] });
  }
  if ((m = /^\/(movie|tv)\/(\d+)$/.exec(p))) {
    const t = data[m[1]].find((x) => x.id === Number(m[2]));
    if (!t) return reply(404, {});
    const names = m[1] === 'movie' ? MOVIE_GENRES : TV_GENRES;
    return reply(200, { ...t, genres: t.genre_ids.map((id) => names.find((g) => g.id === id)), recommendations: { results: data[m[1]].slice(100, 106) },
      ...(m[1] === 'tv' ? { number_of_seasons: 2, number_of_episodes: 16, seasons: [1, 2].map((n) => ({ season_number: n, name: `Season ${n}`, episode_count: 8, air_date: '2001-01-01' })) } : { runtime: 101 }) });
  }
  return reply(404, {});
}

/** The same over HTTP, for tests of the Lumina server. */
export async function startFakeTmdb() {
  const { createServer } = await import('node:http');
  const server = createServer(async (req, res) => {
    const r = await fakeTmdb(`http://tmdb.test${req.url}`, { headers: { Authorization: req.headers.authorization || '' } });
    res.writeHead(r.status, Object.fromEntries(r.headers));
    res.end(await r.text());
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { base: `http://127.0.0.1:${server.address().port}/3`, close: () => new Promise((r) => { server.closeAllConnections(); server.close(r); }) };
}
