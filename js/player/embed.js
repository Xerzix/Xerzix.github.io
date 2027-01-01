// The embed player: a third-party host's page in an iframe, inside Lumina's own player
// chrome. Nothing here knows which host it is talking to — js/core/embed-providers.js built
// the address and says whether the host runs sandboxed. This class only mounts it, listens
// for the events a host may post, and keeps an estimated position for "Continue Watching"
// when it does not post any.
//
// The player decides what to try next: the next host, then the licensed fallback, then the
// clear message. This class reports every failure with a short reason.

const LOAD_TIMEOUT_MS = 18_000;
export const EMBED_EVENTS = new Set(['timeupdate', 'ended', 'play', 'pause', 'error', 'durationchange']);

export class EmbedController {
  /**
   * @param {object} o
   *   onReady()             the host's page loaded
   *   onTime(time, total)   once a second (estimate or host-reported)
   *   onEvent(name, data)   a message from the host: timeupdate / ended
   *   onFail(reason)        the embed could not start, or the host reported no video
   */
  constructor(o = {}) {
    this.o = o;
    this.frame = null;
    this.timer = null;
    this.clock = null;
    this.origin = null;
    this.dead = false;
    this.playing = false;
    this.loaded = false;
    this.startedAt = 0;
    this.baseTime = 0;
    this.durationS = 0;
    this.onMessage = this.onMessage.bind(this);
    this.tick = this.tick.bind(this);
  }

  /**
   * Mounts one host's player into `container`. `origin` is the host's own origin (from the
   * provider table): only messages from it are trusted. `startAt` is where the estimate starts.
   * `sandbox` is the host's setting from the table: false mounts the frame without the
   * sandbox attribute.
   */
  mount(container, { src, origin, sandbox = true, durationS = 0, startAt = 0 }) {
    this.destroy();
    this.dead = false;
    this.loaded = false;
    this.playing = false;
    this.origin = origin || null;
    this.durationS = Number.isFinite(durationS) && durationS > 0 ? durationS : 0;
    this.baseTime = Number.isFinite(startAt) && startAt > 0 ? startAt : 0;
    const frame = document.createElement('iframe');
    frame.className = 'lm-player__embed-frame';
    frame.src = src;
    frame.title = 'Video player';
    frame.setAttribute('allow', 'autoplay; fullscreen; encrypted-media; picture-in-picture');
    frame.setAttribute('allowfullscreen', '');
    frame.setAttribute('referrerpolicy', 'origin');
    // Scripts and same-origin are needed for any player to work (hosts keep their session in
    // their own storage); the rest is left out so the host cannot navigate the page, open
    // popups the viewer did not ask for, or run plugins.
    //
    // The attribute is optional because not every host runs sandboxed: VidLink checks for it
    // and refuses to play ("Please Disable Sandbox"), so its frame is mounted without one. Where
    // the sandbox is off, the Content-Security-Policy frame-src allowlist (index.html and
    // server/lib/security.js) still limits which origins a frame can come from, and the same
    // allow= attribute is always set so autoplay and full screen keep working.
    if (sandbox !== false) frame.setAttribute('sandbox', 'allow-scripts allow-same-origin allow-forms allow-presentation');
    frame.addEventListener('load', this.onLoad, { once: true });
    frame.addEventListener('error', this.onError);
    this.frame = frame;
    container.append(frame);
    window.addEventListener('message', this.onMessage);
    this.timer = setTimeout(() => { if (!this.loaded && !this.dead) this.fail('no answer in time'); }, LOAD_TIMEOUT_MS);
    this.clock = setInterval(this.tick, 1000);
    return frame;
  }

  onLoad = async () => {
    if (this.dead) return;
    // A frame that failed to load still fires 'load' (it shows the browser's error page), so the
    // load event alone proves nothing. Ask the address directly: a no-cors request resolves as
    // soon as any answer comes back and rejects when the host cannot be reached at all.
    let reachable = true;
    try {
      const res = await fetch(this.frame.src, { mode: 'no-cors', cache: 'no-store', signal: AbortSignal.timeout(8000) });
      reachable = !!res;
    } catch {
      reachable = false;
    }
    if (this.dead) return;
    if (!reachable) { this.fail('could not load'); return; }
    this.loaded = true;
    clearTimeout(this.timer);
    this.timer = null;
    // Most hosts start playing by themselves and do not post a 'play' event, so a loaded
    // player is taken to be playing until the host says otherwise.
    this.playing = true;
    this.startedAt = Date.now();
    this.o.onReady?.();
  };

  onError = () => this.fail('could not load');

  /** A message from the mounted host. Only its origin, and only the events we know. */
  onMessage(e) {
    if (this.dead || !e.origin || (this.origin && e.origin !== this.origin)) return;
    const d = e.data;
    if (!d || typeof d !== 'object') return;
    const name = d.event || d.type;
    if (!EMBED_EVENTS.has(name)) return;
    if (name === 'timeupdate' && Number.isFinite(d.currentTime)) {
      this.baseTime = Math.max(0, d.currentTime);
      this.startedAt = Date.now();
      if (Number.isFinite(d.duration) && d.duration > 0) this.durationS = d.duration;
      this.o.onEvent?.('timeupdate', d);
    } else if (name === 'ended') {
      this.playing = false;
      this.baseTime = this.durationS || this.currentTime();
      this.o.onEvent?.('ended', d);
    } else if (name === 'play') {
      this.playing = true;
      this.startedAt = Date.now();
    } else if (name === 'pause') {
      this.pause();
    } else if (name === 'error') {
      this.fail(String(d.message || 'no video').slice(0, 120));
    }
  }

  tick() {
    if (this.dead || !this.loaded) return;
    this.o.onTime?.(this.currentTime(), this.durationS);
  }

  /** The position, from the host's last report or the estimate since it loaded. */
  currentTime() {
    if (!this.playing) return this.baseTime;
    const t = this.baseTime + (Date.now() - this.startedAt) / 1000;
    return this.durationS ? Math.min(t, this.durationS) : t;
  }

  pause() {
    if (this.playing) {
      this.baseTime = this.currentTime();
      this.playing = false;
      this.startedAt = 0;
    }
  }

  resume() {
    if (this.playing) return;
    this.playing = true;
    this.startedAt = Date.now();
  }

  fail(reason) {
    if (this.dead) return;
    this.o.onFail?.(reason);
  }

  destroy() {
    this.dead = true;
    clearTimeout(this.timer);
    clearInterval(this.clock);
    this.timer = null;
    this.clock = null;
    window.removeEventListener('message', this.onMessage);
    if (this.frame) {
      this.frame.removeEventListener('load', this.onLoad);
      this.frame.removeEventListener('error', this.onError);
      this.frame.remove();
    }
    this.frame = null;
  }
}
