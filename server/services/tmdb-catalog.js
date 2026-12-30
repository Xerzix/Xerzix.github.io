// Live TMDB catalogue for visitors, on the server. The credential (TMDB_API_KEY or
// TMDB_API_TOKEN) never reaches the browser, which only receives mapped JSON and public image
// URLs. The lists, mappers and cache are shared with static hosting: js/core/tmdb-catalog.js.
import { TmdbCatalog as SharedCatalog } from '../../js/core/tmdb-catalog.js';
import { isConfigured, tmdbGet } from './admin/tmdb.js';

export * from '../../js/core/tmdb-catalog.js';

export class TmdbCatalog extends SharedCatalog {
  constructor(config, { fetchImpl = (...a) => fetch(...a) } = {}) {
    super({ request: (path, params) => tmdbGet(config, path, params, fetchImpl) });
    this.config = config;
  }

  configured() {
    return isConfigured(this.config);
  }

  get imageBase() {
    return this.config.tmdb.imageBase || this.base;
  }
}
