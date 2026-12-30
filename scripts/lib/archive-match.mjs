// Decides whether an Internet Archive item really is a certain film, and may be used for it.
// Pure: it reads the Archive's own record of the item (metadata only, never a video file).
//
// An uploader's word is not proof of anything. That a film is free to show comes from its age
// (js/core/public-domain.js), and that the item is the film from its title, year, director and
// length together. Anything that suggests somebody's newer work on top of the old film (a
// restoration, a new score, a disc release) or a stricter licence rules the item out.

const NEWER_WORK = /\b(kino|kinolorber|criterion|eureka|masters of cinema|flicker ?alley|bfi|blu-?ray|blue-?ray|bd-?rip|br-?rip|web-?rip|web-?dl|hdtv|dvd|milestone|cohen|image entertainment|lobster|photoplay|thames|turner|tcm|arte|murnau stiftung|cineteca|restor\w*|remaster\w*|reconstruct\w*|colou?ri[sz]\w*|upscal\w*|enhanced|4k|60 ?fps|ai|re-?score\w*|new score|scored?|score by|music by|musical accompaniment|original music|my own music|composed|composer|soundtrack|orchestra|remix|re-?edit\w*|fan ?edit|abridged|excerpts?|clip|trailer|review|reaction|commentary|compilation|collection|part [2-9ivx]+|reel [2-9]|all rights reserved|copyrighted|rifftrax|mst3k|dubbed|redub\w*)\b|©/i;
const NEWER_WORK_IN_NAME = /music|score|symphon|soundtrack|restor|remaster/i;
const OTHER_SUBTITLES = /subt[ií]t|subs\b|spanish|espa[ñn]ol|castellano|legendad|dublad|sottotitol|\bvost|sous[- ]titr|untertitel|napisy|титр|перевод/i;
const CLOSED = /stream_only|inlibrary|test_collection|tvnews|trailers|podcasts/i;
const VIDEO = /\.(mp4|avi|mkv|mpe?g|mov|ogv|m4v|webm|wmv|divx|vob|ts|flv)$/i;
/** MP4 kinds every browser plays, best first. A plain "MPEG4" file may hold anything. */
const PLAYABLE = { 'h.264 IA': 3, 'h.264': 2, 'h.264 HD': 2, '512Kb MPEG4': 1 };
/** Scans sharper than a DVD are nearly always recent restorations. */
const TALLEST = 576;

const flat = (v) => (v == null ? '' : Array.isArray(v) ? v.join(' ; ') : String(v));
const plain = (v) => flat(v).replace(/<[^>]*>/g, ' ').replace(/&\w+;/g, ' ');
export const normalize = (s) => flat(s).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/&/g, ' and ').replace(/['’`]/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim().replace(/^(the|a|an|der|die|das|le|la|les|il|el) /, '');

/** "1:18:44" or "4723.85" → seconds. */
export function lengthOf(value) {
  if (!value) return null;
  const s = String(value).includes(':') ? String(value).split(':').reduce((a, b) => a * 60 + Number(b), 0) : Number(value);
  return s > 0 ? s : null;
}

/** Old films ran at varying speeds, so a small difference in length is normal. */
export const lengthTolerance = (minutes) => (minutes <= 5 ? 75 : minutes <= 20 ? 150 : Math.max(240, minutes * 60 * 0.12));

/** Names an item's title may stand for: as written, without brackets, years or a part after a dash. */
export function titleKeys(title) {
  const t = flat(title).replace(/\.(mp4|avi|mkv|mpe?g)$/i, '');
  const forms = [t, t.replace(/[([{].*?[)\]}]/g, ' '), t.split(/[([]/)[0], t.replace(/\b(18|19)\d\d\b.*$/, ''), t.split(/ [-–—|:] /)[0], ...(t.match(/\(([^)]*)\)/g) || []).map((x) => x.slice(1, -1))];
  return [...new Set(forms.map(normalize))].filter((x) => x.length > 1 && !/^\d+$/.test(x));
}

/**
 * @param {object} record  https://archive.org/metadata/<item>
 * @param {object} film    { title, year, runtimeMin, directors: [names] }
 * @returns {{ file, seconds, height } | { refused: string }}
 */
export function judge(record, film) {
  const no = (refused) => ({ refused });
  const md = record?.metadata;
  if (!md || record.is_dark || record.nodownload) return no('not there');
  if (md.mediatype !== 'movies' || md['access-restricted-item'] || CLOSED.test(flat(md.collection))) return no('restricted');
  const licence = flat(md.licenseurl);
  if (licence && !/publicdomain/.test(licence)) return no('its licence asks for more');
  const text = [md.title, md.description, md.creator, md.subject, md.identifier, md.credits, md.notes].map(plain).join(' \n ').replace(/_/g, ' ');
  if (NEWER_WORK.test(text) || NEWER_WORK_IN_NAME.test(flat(md.identifier))) return no('may include newer work');
  if (OTHER_SUBTITLES.test(text) && !/english|eng sub/i.test(text)) return no('subtitles in another language');

  const videos = (record.files || []).filter((f) => !f.private && VIDEO.test(f.name));
  const originals = videos.filter((f) => f.source === 'original');
  if (originals.length !== 1) return no('more than one video');
  if (Math.max(0, ...videos.map((f) => Number(f.height) || 0)) > TALLEST) return no('a recent transfer');
  const [file] = videos.filter((f) => /\.(mp4|m4v)$/i.test(f.name) && PLAYABLE[f.format]).sort((a, b) => PLAYABLE[b.format] - PLAYABLE[a.format]);
  if (!file) return no('no MP4');
  const seconds = lengthOf(file.length) || lengthOf(originals[0].length);
  if (!seconds || !film.runtimeMin || Math.abs(seconds - film.runtimeMin * 60) > lengthTolerance(film.runtimeMin)) return no('a different length');
  const years = (flat(md.title).match(/\b(18[89]\d|19\d\d|20[0-2]\d)\b/g) || []).map(Number);
  if (years.some((y) => Math.abs(y - film.year) > 1 && !film.title.includes(y))) return no('a different year');
  const words = ` ${normalize(`${text} ${flat(md.director)}`)} `;
  if (!film.directors.some((d) => { const last = normalize(d).split(' ').at(-1); return last.length > 2 && words.includes(` ${last} `); })) return no('its director is not named');
  return { file: file.name, seconds: Math.round(seconds), height: Number(file.height) || null };
}
