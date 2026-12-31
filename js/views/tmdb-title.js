// A TMDB title page (/explore/title/:type/:id): backdrop, poster, overview, release date, TMDB
// rating, cast, details and recommendations, in the same cinematic layout as Lumina's own title
// pages. TMDB titles are for discovery only, so there is no Play button; "Find on Lumina" looks
// the title up in Lumina's own catalogue.
//
// The same page also serves /catalog/:type/:id, where the Movies, TV Shows and Search pages lead.
// There it speaks as Lumina only: the credit the data provider asks for is in About & Credits. A
// title with a verified source (js/core/free-sources.js) also has a Play button there, and says
// where it plays from; in a series, each episode that has one can be chosen.
import { h, announce, newUid } from '../core/dom.js';
import { api } from '../api/client.js';
import { countryName, date, languageName, plural, runtime } from '../core/format.js';
import { icon } from '../ui/icons.js';
import { artImg } from '../ui/artwork.js';
import { emptyState, errorState, linkButton, loading, sectionHead } from '../ui/components.js';
import { carousel } from '../ui/carousel.js';
import { catalogTitle } from '../core/catalog-title.js';
import { listButton, playHref, scoreBadge } from '../ui/card.js';
import { episodesOf, hostName, LICENCES, providerName, providerPage, rightsNote, sourceOf } from '../core/free-sources.js';
import { catalogCard } from '../ui/feed-grid.js';
import { hasFullCatalog, ownTitles } from '../core/full-catalog.js';
import { ratingBadge, releaseDate, tmdbCredit, tmdbError, tmdbRow, typeLabel } from '../ui/tmdb.js';
import { library, refreshLibrary, session } from '../core/session.js';

const enc = encodeURIComponent;

const externalLink = (label, href) => h('a', { class: 'lm-link', href, target: '_blank', rel: 'noopener noreferrer' }, label);

function playButton(title) {
  const p = library.progressFor(title.id);
  const resume = p && !p.completed && p.positionS >= 15;
  // A series goes on where the viewer is in it.
  const label = p && title.type === 'series' ? 'Continue' : resume ? 'Resume' : p?.completed ? 'Play again' : 'Play';
  return linkButton(label, playHref(title), { variant: 'primary', icon: 'play' });
}

/** "Ready to watch, free, …", with how much of a series that is. */
function readyNote(t, source) {
  if (source.basis === 'embed') {
    const host = hostName(source.providers?.[0]);
    return t.type !== 'tv' ? `Ready to watch through ${host}, a third-party player.` : `Every episode is available through ${host}, a third-party player.`;
  }
  const from = `free, from ${source.provider === 'internet-archive' ? 'the ' : ''}${providerName(source)}.`;
  if (t.type !== 'tv') return `Ready to watch, ${from}`;
  const n = episodesOf(source).length;
  return n >= (t.episodeCount || Infinity) ? `Every episode is ready to watch, ${from}` : `${plural(n, 'episode')} ready to watch, ${from}`;
}

function hero(t, { ours, source }) {
  const title = ours ? catalogTitle(t, source) : null;
  const facts = h('div', { class: 'lm-meta' },
    t.year ? h('span', null, String(t.year)) : null,
    t.certification ? h('span', { class: 'lm-badge lm-badge--solid', title: 'US certification' }, t.certification) : null,
    t.type === 'movie' && t.runtimeMin ? h('span', null, runtime(t.runtimeMin)) : null,
    t.type === 'tv' && t.seasonCount ? h('span', null, plural(t.seasonCount, 'season')) : null,
    ours ? scoreBadge(title) : ratingBadge(t, { long: true }));
  return h('section', { class: 'lm-detail__hero' },
    h('div', { class: 'lm-detail__backdrop', 'aria-hidden': 'true' },
      t.backdrop ? artImg({ src: t.backdrop.src, srcset: t.backdrop.srcset, sizes: '100vw', kind: 'backdrop', loading: 'eager', fetchpriority: 'high' }) : null),
    h('div', { class: 'lm-detail__shade', 'aria-hidden': 'true' }),
    h('div', { class: 'lm-container lm-detail__hero-inner' },
      h('div', { class: 'lm-detail__poster' },
        artImg({ src: t.poster?.src, srcset: t.poster?.srcset, sizes: '(max-width: 640px) 40vw, 300px', alt: `${t.title} poster`, title: t.title, kind: 'poster', loading: 'eager' }),
        ours
          ? h('a', { class: 'lm-detail__artcredit', href: '#/settings/about' }, 'Artwork credits')
          : h('a', { class: 'lm-detail__artcredit', href: t.tmdbUrl, target: '_blank', rel: 'noopener noreferrer' }, 'Artwork: TMDB')),
      h('div', { class: 'lm-detail__intro' },
        h('p', { class: 'lm-eyebrow lm-detail__eyebrow' }, ours ? (t.type === 'tv' ? 'Series' : 'Film') : `${typeLabel(t.type)} · from TMDB`),
        h('h1', { class: 'lm-detail__title' }, t.title),
        t.originalTitle && t.originalTitle !== t.title ? h('p', { class: 'lm-detail__original', lang: t.originalLanguage || undefined }, t.originalTitle) : null,
        t.tagline ? h('p', { class: 'lm-detail__tagline' }, t.tagline) : null,
        facts,
        t.genreIds?.length
          ? h('div', { class: 'lm-detail__genres' }, ...t.genreIds.map((g) => h('a', { class: 'lm-tag lm-detail__genre', href: ours ? `#/${t.type === 'tv' ? 'tv' : 'movies'}?genre=${enc(g.name)}` : `#/explore/genre/${t.type}/${g.id}` }, g.name)))
          : null,
        h('p', { class: 'lm-detail__synopsis' }, t.overview || (ours ? 'No description yet.' : 'TMDB has no overview for this title yet.')),
        h('p', { class: 'lm-detail__notice', role: 'note' }, icon(source ? 'play' : 'info', { size: 16 }), h('span', null, source ? readyNote(t, source) : ours ? 'Coming soon: this title does not have a video on Lumina yet.' : 'Listed from The Movie Database for discovery. Search Lumina to see whether it is available to stream.')),
        h('div', { class: 'lm-detail__actions' },
          source ? playButton(title) : null,
          ours ? listButton(title, { size: undefined, variant: source ? 'glass' : 'primary', label: true }) : null,
          ours ? linkButton(t.type === 'tv' ? 'More TV shows' : 'More movies', t.type === 'tv' ? '#/tv' : '#/movies', { variant: 'glass', icon: t.type === 'tv' ? 'tv' : 'film' }) : linkButton('Find on Lumina', `#/search?q=${enc(t.title)}`, { variant: 'primary', icon: 'search' }),
          ours ? null : h('a', { class: 'lm-btn lm-btn--glass', href: t.tmdbUrl, target: '_blank', rel: 'noopener noreferrer' }, h('span', null, 'View on TMDB'), icon('external', { size: 14 })),
          t.homepage ? h('a', { class: 'lm-btn lm-btn--ghost', href: t.homepage, target: '_blank', rel: 'noopener noreferrer' }, h('span', null, 'Official site'), icon('external', { size: 14 })) : null))));
}

function castSection(t) {
  if (!t.cast?.length) return null;
  const headingId = newUid('cast');
  return h('section', { class: 'lm-detail__section lm-container lm-tmdb-cast', 'aria-labelledby': headingId },
    sectionHead('Cast', { id: headingId }),
    h('ul', { class: 'lm-tmdb-cast__list', role: 'list' },
      ...t.cast.map((c) => h('li', { class: 'lm-tmdb-person' },
        h('div', { class: 'lm-tmdb-person__photo' },
          c.profile ? h('img', { src: c.profile.src, alt: '', loading: 'lazy', decoding: 'async', onError: (e) => e.currentTarget.remove() }) : null,
          h('span', { class: 'lm-tmdb-person__initials', 'aria-hidden': 'true' }, c.name.split(/\s+/).map((p) => p[0]).slice(0, 2).join(''))),
        h('span', { class: 'lm-tmdb-person__name' }, c.name),
        c.character ? h('span', { class: 'lm-tmdb-person__role' }, c.character) : null))));
}

/** Seasons under their show; each season's episodes load when it is chosen. */
function episodesSection(t, { signal }, source) {
  if (!t.seasons?.length) return null;
  const headingId = newUid('eps');
  const id = newUid('season');
  const list = h('ol', { class: 'lm-episodes', role: 'list' });
  const body = h('div', null, list);
  const meta = h('p', { class: 'lm-muted lm-small lm-episodes__season-meta' });
  const title = catalogTitle(t, source);
  const embed = source?.basis === 'embed';
  const ready = new Map((source && !embed ? episodesOf(source) : []).map((e) => [e.id, e]));
  const last = source ? library.progressFor(title.id)?.episodeId : null;
  const wantedSeason = (ready.get(last) || ready.values().next().value)?.season ?? 1;
  let current = (t.seasons.find((s) => s.number === wantedSeason) || t.seasons[0]).number;

  async function show() {
    const wanted = current;
    const s = t.seasons.find((x) => x.number === wanted);
    meta.textContent = [s.name !== `Season ${s.number}` ? s.name : null, s.year, plural(s.episodeCount, 'episode')].filter(Boolean).join(' · ');
    body.replaceChildren(loading('Loading episodes…'));
    try {
      const { episodes } = await api.tmdb.season(t.id, wanted, { signal });
      if (wanted !== current || signal.aborted) return;
      list.replaceChildren(...episodes.map((e) => {
        const plays = embed ? { id: `s${wanted}e${e.number}` } : ready.get(`s${wanted}e${e.number}`);
        const about = [
          h('div', { class: 'lm-episode__still' },
            artImg({ src: e.still || t.backdrop?.src, srcset: e.still ? null : t.backdrop?.srcset, sizes: '(max-width: 640px) 40vw, 240px', title: t.title, kind: e.still ? 'still' : 'backdrop' }),
            plays ? h('span', { class: 'lm-episode__play', 'aria-hidden': 'true' }, icon('play')) : null),
          h('div', { class: 'lm-episode__text' },
            h('div', { class: 'lm-episode__top' }, h('h3', { class: 'lm-episode__name' }, `${e.number}. ${e.name}`)),
            h('p', { class: 'lm-episode__meta' }, [e.runtimeMin ? runtime(e.runtimeMin) : null, e.airDate ? date(`${e.airDate}T12:00:00`) : null, !embed && ready.size && !plays ? 'No video yet' : null].filter(Boolean).join(' · ')),
            e.overview ? h('p', { class: 'lm-episode__synopsis' }, e.overview) : null)];
        return h('li', { class: 'lm-episode' }, plays
          ? h('a', { class: 'lm-episode__link', href: playHref(title, plays.id), 'aria-label': `Play episode ${e.number}, ${e.name}` }, ...about)
          : h('div', { class: 'lm-episode__link is-unavailable' }, ...about));
      }));
      body.replaceChildren(episodes.length ? list : h('p', { class: 'lm-muted' }, 'No episodes have been announced for this season.'));
    } catch (err) {
      if (wanted !== current || signal.aborted || err?.name === 'AbortError') return;
      body.replaceChildren(errorState({ message: 'We couldn’t load these episodes.' }, { retry: show }));
    }
  }
  const label = (s) => (s.name === `Season ${s.number}` || s.number === 0 ? s.name : `Season ${s.number}: ${s.name}`);
  const select = h('select', { class: 'lm-select lm-select--compact', id }, ...t.seasons.map((s) => h('option', { value: String(s.number), selected: s.number === current }, label(s))));
  select.addEventListener('change', () => {
    current = Number(select.value);
    show();
    announce(`Showing ${select.selectedOptions[0].textContent}`);
  });
  show();
  return h('section', { class: 'lm-detail__section lm-container', 'aria-labelledby': headingId },
    h('div', { class: 'lm-detail__section-head' },
      sectionHead('Episodes', { id: headingId, subtitle: t.seasonCount ? plural(t.seasonCount, 'season') : undefined }),
      h('div', { class: 'lm-disc-sort' }, h('label', { class: 'visually-hidden', for: id }, 'Season'), select)),
    meta,
    body);
}

function detailsSection(t, { ours, source }) {
  const headingId = newUid('details');
  const rows = [];
  const add = (term, ...value) => {
    const v = value.flat().filter((x) => x !== null && x !== undefined && x !== '');
    if (v.length) rows.push(h('div', { class: 'lm-facts__row' }, h('dt', null, term), h('dd', null, ...v)));
  };
  if (t.directors?.length) add(t.type === 'movie' && t.directors.length > 1 ? 'Directors' : t.directorLabel, t.directors.join(', '));
  if (t.writers?.length) add('Writers', t.writers.join(', '));
  add(t.type === 'tv' ? 'First aired' : 'Release date', releaseDate(t.releaseDate) || (t.year ? String(t.year) : 'Not yet announced'));
  add(ours ? 'Viewer rating' : 'TMDB rating', t.rating != null ? `${t.rating.toFixed(1)} / 10` : 'Not yet rated', t.voteCount ? h('span', { class: 'lm-muted' }, ` · ${plural(t.voteCount, 'vote')}`) : null);
  if (t.type === 'tv') {
    add('Episodes', t.seasonCount ? `${plural(t.seasonCount, 'season')}, ${plural(t.episodeCount || 0, 'episode')}` : null);
    add('Runtime', t.runtimeMin ? `About ${runtime(t.runtimeMin)} per episode` : null);
  } else {
    add('Runtime', t.runtimeMin ? runtime(t.runtimeMin) : null);
  }
  add('Certification', t.certification ? h('span', { class: 'lm-badge lm-badge--solid' }, t.certification) : null, t.certification ? h('span', { class: 'lm-facts__note' }, ours ? 'US rating' : 'US rating reported by TMDB') : null);
  add('Status', t.status);
  add('Original language', t.originalLanguage ? languageName(t.originalLanguage) : null);
  if (t.countries?.length) add(t.countries.length > 1 ? 'Countries' : 'Country', t.countries.map((c) => countryName(c)).join(', '));
  if (t.spokenLanguages?.length) add('Spoken languages', t.spokenLanguages.join(', '));
  if (source && source.basis === 'embed') {
    add('Video', `Plays through ${hostName(source.providers?.[0])} (third-party embed player). Lumina keeps no copy.`);
    add('Rights', rightsNote(source));
  } else if (source) {
    const file = source.videos ? source.videos[0] : source;
    add('Video', `Plays from ${file.provider === 'internet-archive' ? 'the ' : ''}`, externalLink(providerName(file), providerPage(file)), '. Lumina keeps no copy.');
    add('Rights', rightsNote(source), source.licence ? [' ', externalLink('Licence', LICENCES[source.licence.name]), ' · ', externalLink('Released by', source.licence.evidence)] : null);
  }
  return h('section', { class: 'lm-detail__section lm-container', 'aria-labelledby': headingId },
    sectionHead('Details', { id: headingId }),
    h('dl', { class: 'lm-facts' }, ...rows));
}

/** The clear, unbranded version of tmdbError() for /catalog pages. */
function catalogError(err, { retry } = {}) {
  if (err?.code === 'NOT_FOUND' || err?.status === 404 || err?.code === 'SERVER_REQUIRED') {
    return emptyState({ title: 'Title not found', message: 'There is no title at this address. It may have been removed.', actions: [linkButton('Browse movies', '#/movies', { variant: 'primary' }), linkButton('Search', '#/search', { variant: 'ghost' })] });
  }
  if (err?.code === 'PROFILE_RESTRICTED') {
    return emptyState({ title: 'Not available on this profile', message: 'This title is outside the maturity setting for this profile, or has no rating we can check.', actions: [linkButton('Keep browsing', '#/', { variant: 'primary' })] });
  }
  return errorState({ message: 'We couldn’t load this title just now. Please try again.' }, { retry });
}

export default async function render(ctx) {
  const { type, id } = ctx.params;
  const ours = ctx.path.startsWith('/catalog/');
  const problem = ours ? catalogError : tmdbError;
  const wrap = (node) => h('div', { class: 'lm-page lm-container' }, h('h1', { class: 'visually-hidden' }, 'Title'), node);
  if (ours ? !(await hasFullCatalog()) : !session.isServer) return ours ? wrap(problem({ code: 'NOT_FOUND' })) : tmdbError({ code: 'SERVER_REQUIRED' });
  if (!['movie', 'tv'].includes(type) || !/^\d+$/.test(id)) return wrap(problem({ code: 'NOT_FOUND' }));
  let t;
  let own = null;
  try {
    [t, own] = await Promise.all([api.tmdb.details(type, id, { signal: ctx.signal }), ours ? ownTitles(type === 'tv' ? 'series' : 'movie') : null]);
  } catch (err) {
    if (err?.name === 'AbortError') throw err;
    return wrap(problem(err, { retry: () => ctx.navigate(ctx.raw, { replace: true }) }));
  }
  // A title that is also Lumina's own has its page there, with its video.
  const mine = own?.match(t);
  if (mine) {
    ctx.navigate(`/title/${enc(mine.id)}`, { replace: true });
    return wrap(loading());
  }
  ctx.setTitle(t.title);
  const source = ours ? sourceOf(t) : null;
  if (source) await refreshLibrary(); // coming from the player, the place in the title is new
  const page = h('article', { class: 'lm-detail lm-tmdb-detail', 'data-type': t.type === 'tv' ? 'series' : 'movie' }, hero(t, { ours, source }));
  const episodes = ours && t.type === 'tv' ? episodesSection(t, ctx, source) : null;
  if (episodes) page.append(episodes);
  const cast = castSection(t);
  if (cast) page.append(cast);
  page.append(detailsSection(t, { ours, source }));
  if (t.recommendations?.length) {
    page.append(h('div', { class: 'lm-detail__similar' }, ours
      ? carousel({ id: 'more-like-this', title: 'More like this', items: t.recommendations, render: catalogCard })
      : tmdbRow({ id: 'tmdb-recommended', title: 'More like this', subtitle: 'Recommended by TMDB members', items: t.recommendations })));
  }
  if (!ours) page.append(h('div', { class: 'lm-container' }, tmdbCredit({ compact: true })));
  return page;
}
