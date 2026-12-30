// Parental controls for the full catalogue. TMDB's lists say nothing about age, so for a kids or
// maturity-limited profile every title is checked against its official US rating (MPA or TV
// Parental Guidelines) before it leaves the server. It fails closed: a title without a rating
// Lumina knows, or whose rating cannot be read, is treated as adult and held back.
import { AGE_RATINGS } from '../../js/core/ratings.js';
import { limiter } from '../../js/core/limiter.js';
import { HttpError } from '../lib/errors.js';

const DAY = 86_400_000;
const REMEMBER = 20_000;
const ADULT = 18;
const AT_ONCE = 4;
const KNOWN = new Map(AGE_RATINGS.filter((r) => r.code !== 'NR').map((r) => [r.code, r]));
/** TMDB genres 10762 Kids, 10751 Family and 16 Animation: where suitable series are found soonest. */
const YOUNG_TV = '10762|10751|16';

/** The highest age a profile may see, or null for no limit. */
export function ageLimit(profile) {
  if (!profile) return null;
  return profile.max_age ?? (profile.is_kids ? 7 : null);
}

/** The strictest US rating in a release_dates or content_ratings answer, or null. */
export function strictestRating(type, data) {
  const us = (data?.results || []).find((r) => r.iso_3166_1 === 'US');
  const codes = type === 'movie' ? (us?.release_dates || []).map((d) => d.certification) : [us?.rating];
  const known = codes.map((c) => KNOWN.get((c || '').trim())).filter(Boolean);
  return known.sort((a, b) => b.minAge - a.minAge)[0]?.code || null;
}

export class CatalogGuard {
  constructor(tmdb) {
    this.tmdb = tmdb;
    this.known = new Map();
    this.run = limiter(AT_ONCE);
  }

  /** The official rating of one title (null when there is none). Remembered for a day. */
  async rating(type, id) {
    const key = `${type}:${id}`;
    const hit = this.known.get(key);
    if (hit && hit.until > Date.now()) return hit.code;
    const code = strictestRating(type, await this.run(() => this.tmdb.request(`/${type}/${id}/${type === 'movie' ? 'release_dates' : 'content_ratings'}`, {})));
    this.known.set(key, { code, until: Date.now() + DAY });
    if (this.known.size > REMEMBER) this.known.delete(this.known.keys().next().value);
    return code;
  }

  async minAge(type, id) {
    return KNOWN.get(await this.rating(type, id))?.minAge ?? ADULT;
  }

  /** Keeps the titles this profile may see, each with its rating. */
  async items(profile, items) {
    const limit = ageLimit(profile);
    if (limit === null) return items;
    const checked = await Promise.all(items.map(async (item) => {
      try {
        const code = await this.rating(item.type, item.id);
        return code && KNOWN.get(code).minAge <= limit ? { ...item, certification: code } : null;
      } catch (err) {
        if (err?.code === 'TMDB_BUSY') throw err; // better to try again than to lose titles silently
        return null;
      }
    }));
    return checked.filter(Boolean);
  }

  async page(profile, page) {
    if (ageLimit(profile) === null) return page;
    return { ...page, items: await this.items(profile, page.items), filtered: true };
  }

  async assertAllowed(profile, type, id) {
    const limit = ageLimit(profile);
    if (limit === null) return;
    if (await this.minAge(type, id) > limit) throw new HttpError(403, 'PROFILE_RESTRICTED', 'This title is outside the maturity setting for this profile.');
  }

  /** Extra /discover parameters that make TMDB leave out most of what would be held back anyway. */
  narrow(profile, type) {
    const limit = ageLimit(profile);
    if (limit === null) return {};
    if (type === 'tv') return limit <= 8 ? { with_genres: YOUNG_TV } : {};
    const top = AGE_RATINGS.filter((r) => r.system === 'movie' && r.minAge <= limit).sort((a, b) => b.minAge - a.minAge)[0];
    return { certification_country: 'US', 'certification.gte': 'G', 'certification.lte': top.code };
  }
}
