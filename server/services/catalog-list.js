// My List for titles of the full catalogue. The details come from the catalogue itself, never
// from the browser, and the age limit is applied when a title is added and every time it is read.
import { catalogTitle, KEEP_AT_MOST_MS, parseCatalogId, REFRESH_AFTER_MS, savedItem } from '../../js/core/catalog-title.js';
import { now, parseJson, toJson } from '../db/index.js';
import { HttpError, notFound } from '../lib/errors.js';
import { ageLimit } from './catalog-guard.js';

const MAX_SAVED = 1000;

export class CatalogList {
  constructor(db, tmdb, guard) {
    Object.assign(this, { db, tmdb, guard });
  }

  rows(profile) {
    const limit = ageLimit(profile);
    return this.db.all('SELECT * FROM catalog_watchlist WHERE profile_id = ? ORDER BY sort_order, added_at DESC', profile.id)
      .filter((r) => limit === null || r.min_age <= limit);
  }

  async read({ type, id }) {
    const [details, code] = await Promise.all([this.tmdb.details({ type, id }), this.guard.rating(type, id).catch(() => null)]);
    return { item: savedItem({ ...details, certification: code }), minAge: catalogTitle({ ...details, certification: code }).minAge };
  }

  async add(profile, titleId) {
    const ref = parseCatalogId(titleId);
    if (!ref) throw notFound('That title is not in the Lumina catalog.');
    if (!this.tmdb.configured()) throw new HttpError(503, 'TMDB_NOT_CONFIGURED', 'The full catalog is not set up on this server.');
    await this.guard.assertAllowed(profile, ref.type, ref.id);
    if (this.db.get('SELECT COUNT(*) AS n FROM catalog_watchlist WHERE profile_id = ?', profile.id).n >= MAX_SAVED) throw new HttpError(409, 'LIST_FULL', `My List holds up to ${MAX_SAVED} of these titles.`);
    const { item, minAge } = await this.read(ref);
    const first = this.db.get('SELECT MIN(m) AS m FROM (SELECT MIN(sort_order) AS m FROM watchlist WHERE profile_id = ? UNION ALL SELECT MIN(sort_order) FROM catalog_watchlist WHERE profile_id = ?)', profile.id, profile.id)?.m ?? 0;
    const ts = now();
    this.db.run('INSERT OR IGNORE INTO catalog_watchlist (profile_id, title_id, item, min_age, added_at, refreshed_at, sort_order) VALUES (?, ?, ?, ?, ?, ?, ?)', profile.id, titleId, toJson(item), minAge, ts, ts, first - 1);
  }

  /** The saved titles, refreshed when due. One that is too old and cannot be refreshed waits. */
  async items(profile) {
    const out = await Promise.all(this.rows(profile).map(async (r) => {
      let item = parseJson(r.item, null);
      const age = Date.now() - Date.parse(r.refreshed_at);
      if (!item || age > REFRESH_AFTER_MS) {
        try {
          const fresh = await this.read(parseCatalogId(r.title_id));
          this.db.run('UPDATE catalog_watchlist SET item = ?, min_age = ?, refreshed_at = ? WHERE profile_id = ? AND title_id = ?', toJson(fresh.item), fresh.minAge, now(), profile.id, r.title_id);
          const limit = ageLimit(profile);
          if (limit !== null && fresh.minAge > limit) return null;
          item = fresh.item;
        } catch {
          if (!item || age > KEEP_AT_MOST_MS) {
            if (item) this.db.run(`UPDATE catalog_watchlist SET item = 'null' WHERE profile_id = ? AND title_id = ?`, profile.id, r.title_id);
            return null;
          }
        }
      }
      return { titleId: r.title_id, addedAt: r.added_at, sortOrder: r.sort_order, title: catalogTitle(item) };
    }));
    return out.filter(Boolean);
  }

  remove(profileId, titleId) {
    this.db.run('DELETE FROM catalog_watchlist WHERE profile_id = ? AND title_id = ?', profileId, titleId);
  }

  reorder(profileId, titleIds) {
    this.db.tx(() => titleIds.forEach((id, i) => {
      if (parseCatalogId(id)) this.db.run('UPDATE catalog_watchlist SET sort_order = ? WHERE profile_id = ? AND title_id = ?', i, profileId, id);
    }));
  }
}
