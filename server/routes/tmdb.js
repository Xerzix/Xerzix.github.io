// Live TMDB catalogue (/api/tmdb/*): public, read-only, rate-limited. The server holds the TMDB
// credential and answers with mapped JSON; see services/tmdb-catalog.js.
import { HttpError } from '../lib/errors.js';
import { rateLimit } from '../lib/security.js';
import { CatalogGuard } from '../services/catalog-guard.js';
import { v } from '../lib/validate.js';
import { BROWSE_LISTS, BROWSE_SORTS, MAX_PAGE, TMDB_ATTRIBUTION, TmdbCatalog } from '../services/tmdb-catalog.js';

const type = v.enum(['movie', 'tv']);
const page = v.int().min(1).max(MAX_PAGE).default(1);
const listSchema = v.object({ page });
const trendingSchema = v.object({ type: v.enum(['all', 'movie', 'tv']).default('all'), window: v.enum(['day', 'week']).default('week'), page });
const discoverSchema = v.object({ genre: v.int().min(1).max(1_000_000), sort: v.enum(['popular', 'rating', 'newest']).default('popular'), page });
const year = v.int().min(1870).max(2200).optional();
const browseSchema = v.object({ list: v.enum(BROWSE_LISTS).default('popular'), genre: v.int().min(1).max(1_000_000).optional(), sort: v.enum(BROWSE_SORTS).default('popular'), from: year, to: year, page });
const searchSchema = v.object({ q: v.string().min(1).max(100), type: v.enum(['multi', 'movie', 'tv']).default('multi'), page });
const pathSchema = v.object({ type, id: v.int().min(1).max(100_000_000).optional() });
const seasonSchema = v.object({ id: v.int().min(1).max(100_000_000), number: v.int().min(0).max(10_000) });

/** Query strings carry extra keys (cache busters and the like); only the schema's keys are read. */
function pick(schema, source) {
  const out = {};
  for (const k of Object.keys(schema.shape)) if (source[k] !== undefined && source[k] !== '') out[k] = source[k];
  return v.parse(schema, out);
}

export default function register(app, { services, config }) {
  services.tmdb ??= new TmdbCatalog(config);
  const tmdb = services.tmdb;
  // Kids and maturity-limited profiles only ever receive titles whose official rating allows it.
  const guard = (services.catalogGuard ??= new CatalogGuard(tmdb));
  const limit = rateLimit('tmdb', { max: 240, windowMs: 60_000 });

  // Every data endpoint answers 503 TMDB_NOT_CONFIGURED until a credential is set, so the
  // interface can say so plainly instead of showing an empty catalogue.
  const requireConfigured = () => {
    if (!tmdb.configured()) {
      throw new HttpError(503, 'TMDB_NOT_CONFIGURED', 'The TMDB catalogue is not set up on this server yet. An administrator needs to set TMDB_API_KEY (or TMDB_API_TOKEN).');
    }
  };
  // What a signed-in viewer gets depends on the profile, so it is never kept by the browser.
  const cached = (ctx, seconds) => {
    ctx.setHeader('Vary', 'Cookie');
    ctx.setHeader('Cache-Control', ctx.session ? 'private, no-store' : `public, max-age=${seconds}`);
  };

  app.get('/api/tmdb/status', () => ({ configured: tmdb.configured(), attribution: TMDB_ATTRIBUTION }));

  app.get('/api/tmdb/genres', limit, requireConfigured, async (ctx) => {
    cached(ctx, 3600);
    return tmdb.genres();
  });

  app.get('/api/tmdb/trending', limit, requireConfigured, async (ctx) => {
    cached(ctx, 300);
    return guard.page(ctx.profile, await tmdb.trending(pick(trendingSchema, ctx.query)));
  });

  app.get('/api/tmdb/search', limit, requireConfigured, async (ctx) => {
    cached(ctx, 120);
    return guard.page(ctx.profile, await tmdb.search(pick(searchSchema, ctx.query)));
  });

  app.get('/api/tmdb/:type/popular', limit, requireConfigured, async (ctx) => {
    const { type: t } = v.parse(pathSchema, { type: ctx.params.type });
    cached(ctx, 300);
    return guard.page(ctx.profile, await tmdb.popular({ type: t, ...pick(listSchema, ctx.query) }));
  });

  app.get('/api/tmdb/:type/top-rated', limit, requireConfigured, async (ctx) => {
    const { type: t } = v.parse(pathSchema, { type: ctx.params.type });
    cached(ctx, 300);
    return guard.page(ctx.profile, await tmdb.topRated({ type: t, ...pick(listSchema, ctx.query) }));
  });

  app.get('/api/tmdb/:type/discover', limit, requireConfigured, async (ctx) => {
    const { type: t } = v.parse(pathSchema, { type: ctx.params.type });
    cached(ctx, 300);
    return guard.page(ctx.profile, await tmdb.discover({ type: t, ...pick(discoverSchema, ctx.query) }));
  });

  app.get('/api/tmdb/:type/browse', limit, requireConfigured, async (ctx) => {
    const { type: t } = v.parse(pathSchema, { type: ctx.params.type });
    cached(ctx, 300);
    return guard.page(ctx.profile, await tmdb.browse({ type: t, ...pick(browseSchema, ctx.query) }, guard.narrow(ctx.profile, t)));
  });

  app.get('/api/tmdb/tv/:id/season/:number', limit, requireConfigured, async (ctx) => {
    const p = v.parse(seasonSchema, { id: ctx.params.id, number: ctx.params.number });
    cached(ctx, 900);
    await guard.assertAllowed(ctx.profile, 'tv', p.id);
    return tmdb.season(p);
  });

  app.get('/api/tmdb/:type/:id', limit, requireConfigured, async (ctx) => {
    if (!/^\d+$/.test(ctx.params.id)) throw new HttpError(404, 'NOT_FOUND', 'Unknown API endpoint.');
    const p = v.parse(pathSchema, { type: ctx.params.type, id: ctx.params.id });
    cached(ctx, 900);
    await guard.assertAllowed(ctx.profile, p.type, p.id);
    const details = await tmdb.details(p);
    return { ...details, recommendations: await guard.items(ctx.profile, details.recommendations) };
  });
}
