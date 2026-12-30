// The grid of the full catalogue: loads as the visitor scrolls, with "Load more" for keyboards
// and as the fallback, a box to go to a page, and errors that keep what is already shown.
// The titles come from a feed (js/core/catalog-feed.js), which joins and de-duplicates them.
import { h, announce, newUid } from '../core/dom.js';
import { icon } from './icons.js';
import { artImg } from './artwork.js';
import { titleCard } from './card.js';
import { button, emptyState, errorState, loading } from './components.js';

/** Scrolling pauses after this many pages in a row, so the footer can be reached. */
const PAGES_PER_STRETCH = 10;
const SIZES = '(max-width: 640px) 40vw, 260px';
const count = (n) => n.toLocaleString('en-US');

export const catalogHref = (item) => `#/catalog/${item.type}/${item.id}`;

/** Viewers' score out of 10, e.g. "7.8", or null while nobody has voted. */
export function scoreBadge(item) {
  if (item?.rating == null) return null;
  const text = item.rating.toFixed(1);
  return h('span', { class: 'lm-tmdb-score', title: `Rated ${text} out of 10`, 'aria-label': `Rated ${text} out of 10` }, icon('star', { size: 13 }), h('span', null, text));
}

/** A card for a catalogue title that is not one of Lumina's own. */
export function catalogCard(item) {
  const kind = item.type === 'tv' ? 'Series' : 'Movie';
  const facts = [item.year, item.genres?.length ? item.genres.slice(0, 2).join(', ') : kind].filter(Boolean);
  return h('article', { class: 'lm-card lm-tmdb-card', 'data-variant': 'poster', 'data-catalog': `${item.type}:${item.id}` },
    h('a', { class: 'lm-card__link', href: catalogHref(item), 'aria-label': [item.title, item.year, kind.toLowerCase(), item.rating != null ? `rated ${item.rating.toFixed(1)} out of 10` : null].filter(Boolean).join(', ') },
      h('div', { class: 'lm-card__art' },
        artImg({ src: item.poster?.src, srcset: item.poster?.srcset, sizes: SIZES, title: item.title, kind: 'poster' }),
        h('div', { class: 'lm-card__badges' }, scoreBadge(item)))),
    h('div', { class: 'lm-card__caption' },
      h('span', { class: 'lm-card__title' }, item.title),
      h('span', { class: 'lm-card__sub' }, facts.join(' · '))));
}

const card = (entry) => h('li', null, entry.own ? titleCard(entry.own) : catalogCard(entry.item));

const problem = (err) => (['TMDB_BUSY', 'RATE_LIMITED'].includes(err?.code)
  ? 'Lumina is busy right now.'
  : 'We couldn’t load more titles.');

/**
 * @param {object} o { feed, signal, noun: [one, many], empty(), onLoaded(feed), onPage(page) }
 * With `onPage`, a "Go to page" box appears. A feed that already has titles is drawn at once,
 * which is how Back returns to the same place.
 */
export function feedGrid({ feed, signal, noun = ['title', 'titles'], empty, onLoaded, onPage }) {
  const el = h('div', { class: 'lm-disc-results' });
  const grid = h('ul', { class: 'lm-grid lm-feed', role: 'list', id: newUid('feed') });
  const status = h('p', { class: 'lm-disc-count', role: 'status' });
  const more = button('Load more', { variant: 'glass', icon: 'chevronDown' });
  const sentinel = h('div', { class: 'lm-tmdb-sentinel', 'aria-hidden': 'true' });
  const footer = h('div', { class: 'lm-disc-more' }, status, more);
  let drawn = 0;
  let busy = false;
  let held = false; // no automatic loading until "Load more" is chosen
  let stretch = 0;

  const draw = () => {
    const nodes = feed.items.slice(drawn).map(card);
    drawn = feed.items.length;
    grid.append(...nodes);
    return nodes;
  };

  function describe() {
    const own = feed.items.filter((e) => e.own).length;
    if (feed.done) {
      const whole = feed.firstPage === 1 && feed.totalResults <= feed.reachable;
      status.textContent = whole ? `Showing all ${count(drawn)} ${drawn === 1 ? noun[0] : noun[1]}` : `That’s the end of this list · page ${count(feed.page)} of ${count(feed.totalPages)}`;
    }
    else if (feed.filtered) status.textContent = `Showing ${count(drawn)} ${drawn === 1 ? noun[0] : noun[1]} so far`;
    else status.textContent = `Showing ${count(drawn)} of ${count(Math.max(feed.reachable, own))} ${noun[1]}${feed.page > 0 && feed.totalPages > 1 ? ` · page ${count(feed.page)} of ${count(feed.totalPages)}` : ''}`;
    more.hidden = feed.done;
    pager.hidden = !onPage || feed.totalPages < 2;
    pager.max(feed.totalPages);
  }

  const pager = (() => {
    const id = newUid('page');
    const input = h('input', { class: 'lm-input lm-feed-page__input', id, type: 'number', min: 1, inputmode: 'numeric', required: true });
    const form = h('form', { class: 'lm-feed-page', hidden: true, novalidate: true }, h('label', { for: id }, 'Go to page'), input, button('Go', { variant: 'ghost', size: 'sm', type: 'submit' }));
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      const n = Math.min(Math.max(parseInt(input.value, 10) || 1, 1), Number(input.max) || 1);
      onPage?.(n);
    });
    form.max = (n) => { input.max = String(n); };
    return form;
  })();
  footer.append(pager);

  async function load({ focus = false } = {}) {
    if (busy || feed.done || signal?.aborted) return;
    busy = true;
    more.disabled = true;
    more.classList.add('is-busy');
    if (!grid.isConnected && !drawn) el.setAttribute('aria-busy', 'true');
    let failed = null;
    try {
      await feed.next();
    } catch (err) {
      failed = err;
    }
    busy = false;
    more.disabled = false;
    more.classList.remove('is-busy');
    el.removeAttribute('aria-busy');
    if (signal?.aborted) return;
    const nodes = draw();
    if (failed) {
      // Loading waits for the visitor now, so an outage is not hammered.
      held = true;
      if (!drawn) {
        el.replaceChildren(errorState({ message: `${problem(failed)} Please try again.` }, { retry: () => { held = false; begin(); } }));
        return;
      }
      status.textContent = `${problem(failed)} Choose “Load more” to try again.`;
      more.hidden = false;
      announce(status.textContent);
      if (!grid.isConnected) mount();
      return;
    }
    if (!drawn && feed.done) {
      el.replaceChildren(empty ? empty() : emptyState({ title: `No ${noun[1]} found` }));
      announce(`No ${noun[1]} found`);
      return;
    }
    if (!grid.isConnected) mount();
    describe();
    onLoaded?.(feed);
    if (focus) nodes[0]?.querySelector('.lm-card__link')?.focus();
    announce(status.textContent);
    stretch += 1;
    if (stretch >= PAGES_PER_STRETCH || !nodes.length) held = true;
    // A tall window may still have room: the observer only reports changes, so ask again.
    watch();
  }

  const io = new IntersectionObserver((entries) => {
    if (!held && entries.some((e) => e.isIntersecting)) load();
  }, { rootMargin: '900px 0px' });
  const watch = () => {
    io.unobserve(sentinel);
    if (!feed.done && !held && !signal?.aborted) io.observe(sentinel);
  };
  signal?.addEventListener('abort', () => io.disconnect(), { once: true });
  more.addEventListener('click', () => {
    held = false;
    stretch = 0;
    load({ focus: true });
  });

  const mount = () => el.replaceChildren(grid, sentinel, footer);

  function begin() {
    if (feed.items.length) {
      draw();
      mount();
      describe();
      onLoaded?.(feed);
      watch();
      return;
    }
    el.replaceChildren(loading(`Loading ${noun[1]}…`));
    // Lumina's own titles do not wait for the network.
    if (feed.lead().length) {
      draw();
      status.textContent = `Loading more ${noun[1]}…`;
      mount();
    }
    load();
  }
  begin();
  return { el };
}
