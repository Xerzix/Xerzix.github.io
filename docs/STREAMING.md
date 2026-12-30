# Streaming architecture and what production 4K needs

To put your own films online with an external host, start with `docs/VIDEO_HOSTING.md`. This page covers Lumina's own pipeline and what 4K takes.

## What is implemented in this repository

| Stage | Implementation | Where |
|---|---|---|
| Ingest | Resumable, chunked uploads. Type is checked by magic bytes, then a SHA-256 is taken, the file is probed and optionally malware-scanned. Files are stored outside the web root. | `server/routes/uploads.js`, `server/services/uploads.js` |
| Probe | `ffprobe` when configured, otherwise a pure-JS MP4/MOV parser | `server/services/media/probe.js` |
| Transcode | ffmpeg produces an HLS ladder: H.264 High + AAC, aligned 2 s GOPs, 4 s segments, VOD playlists, one audio group. **Rungs never exceed the source height**, so a 1080p master can never be labelled 4K. | `server/services/media/transcoder.js`, `worker.js` |
| Job queue | SQLite-backed `transcode_jobs` table. The worker runs in-process (`TRANSCODE_IN_PROCESS`) or on its own (`npm run worker`). | `server/services/media/queue.js` |
| Verification | Resolutions and tracks come from the produced or remote master playlist. Admins can re-verify any media; `npm run media:verify` does the same for the seed catalog. | `server/services/admin/media-verify.js`, `scripts/verify-media.mjs` |
| Delivery | Public media (`media/…`) is served as static files with Range support. Private media is served through HMAC-signed, expiring, directory-scoped URLs (`/media/private/<dir>/…?exp&sig`). Manifests are rewritten so every segment carries the grant. | `server/services/storage.js`, `server/app.js` |
| Playback | hls.js (vendored) with MSE, native HLS on Safari/iOS, and progressive files with manual variants. ABR is on. The quality menu lists only renditions present in the stream. The player adds subtitles, audio tracks, resume, skip intro/credits, next episode, PiP, fullscreen and telemetry. | `js/player/` |
| Telemetry | Per-session startup time, rebuffering, bitrate, maximum height, dropped frames and errors are recorded. These *measured* statistics are shown separately from members' *reported* quality issues. | `server/routes/playback.js` |

The Lumina Originals in `media/originals/` show the whole pipeline end to end. `npm run media:sample` renders them frame by frame from the garden scene and encodes a master. It then builds the ladder and writes the renditions it actually produced back into the catalog. Hanami is rendered at a true 3840×2160, so it is the only title with a 2160p rung. The Blender Foundation films stream from their public hosts, and they show no resolution badge until `npm run media:verify` has read their manifests.

## Why "4K" is more than a button

A 4K option is shown only when a 2160p rendition exists and was verified. The master playlist written by the transcoder is the source of truth for this.

## Production requirements for 4K streaming

### 1. Source and encoding
- **Mezzanine masters:** ProRes 422 HQ, DNxHR HQX, or high-bitrate H.264/HEVC, at the delivery resolution or higher. The pipeline never upscales, so a 1080p master stays 1080p.
- **Codecs:**
  - H.264 is universal, but 2160p needs level 5.1 and roughly 12–20 Mbps for live-action.
  - HEVC (H.265) and AV1 cut 4K bitrates by 30–50%. HEVC is required for HDR10 on Apple devices; AV1 is increasingly supported on TVs and Chrome.
  - A typical production ladder has an H.264 set for compatibility plus an HEVC and/or AV1 set for 4K/HDR, selected per device using `CODECS` in the master playlist.
- **Ladder** (per-title encoding tunes these rates):

  | Rung | Bitrate range |
  |---|---|
  | 2160p | 12–16 Mbps (HEVC/AV1 ~8–12) |
  | 1440p | 8 Mbps |
  | 1080p | 5–6 Mbps |
  | 720p | 3 Mbps |
  | 480p | 1.2 Mbps |
  | 360p | 0.6 Mbps |

- **HDR:** HDR10 or Dolby Vision needs 10-bit HEVC or AV1, color metadata passed through, and device capability detection. The `hdr` field exists on media but isn't produced by the bundled transcoder.
- **Audio:** AAC stereo is implemented. 5.1/Atmos needs E-AC-3 renditions in extra `EXT-X-MEDIA` audio groups. Dubbed languages are additional audio renditions and are listed only when they have actually been supplied.
- **Capacity:** software-encoding one feature film to a full 4K multi-codec ladder takes hours of CPU time. Production uses a managed transcoder (AWS Elemental MediaConvert, Google Transcoder API, Mux, Bitmovin, Cloudflare Stream) or a GPU/fleet worker pool. Only `server/services/media/worker.js` needs replacing for this; the database contract stays the same.

### 2. Storage
- Masters, renditions and uploads belong in object storage (S3, GCS, R2 or Azure Blob), not on the app server's disk. `server/services/storage.js` is the single seam: keep `storagePath`/`signedUrl` semantics and switch the implementation to presigned object-store URLs or CDN tokens.
- **Size estimate** (varies with content complexity), for 2 hours at 2160p/12 Mbps plus the lower rungs (~25 Mbps summed):
  - **2 h × 3600 s × 25 Mbit/s ÷ 8 ≈ 22.5 GB per title** for a single-codec ladder.
  - Add the master (often 100 GB or more) and any HEVC/AV1 duplicates.
- **Lifecycle policies:**
  - Move masters to archive storage after encoding.
  - Delete abandoned uploads (this repo already expires incomplete uploads after 72 h).
  - Keep only the renditions devices actually request.

### 3. Delivery (CDN)
- Put a CDN in front of the segments and manifests. Segments are immutable, so cache them for a long time; cache VOD playlists for a moderate time.
- **Bandwidth is the dominant running cost.** A viewer who watches 2 hours at 2160p/12 Mbps pulls about **10.8 GB**.
  - Monthly egress ≈ viewers × hours × average bitrate.
  - Example: 10,000 viewers × 10 h/month × 8 Mbps average ≈ 360 TB/month.
  - Multiply by your CDN's per-GB rate for the actual cost.
  - Capping resolution by plan or by device, as Data Saver already does, is the main cost lever.
- Access control: use signed URLs or signed cookies with short lifetimes, scoped to a title directory (the pattern implemented here), plus token authentication at the CDN edge.
- **DRM:** studio-licensed 4K content generally requires Widevine L1, PlayReady SL3000 or FairPlay with hardware-backed decryption. This needs a DRM licence service (a multi-DRM vendor), CENC/CBCS packaging, and EME in the player (hls.js supports EME/FairPlay configuration). DRM is **not implemented here**. Openly licensed and creator-owned content does not need it.

### 4. Monitoring and targets
Targets are for representative devices at the 75th percentile. Measure them with the player telemetry this repo records, aggregated per title and device class:

| Metric | Target |
|---|---|
| Time to first frame | < 2 s on broadband, < 4 s on 4G |
| Rebuffering ratio | < 0.5 % of watch time |
| Playback failure rate | < 0.5 % of sessions |
| Average delivered bitrate | Tracked per device class. Watch for ABR stuck at low rungs. |
| Home page (Lighthouse, mid-range mobile) | LCP < 2.5 s, CLS < 0.1, INP < 200 ms |

The streaming rows are targets only: they need the production telemetry from real viewers and
real devices. The Chromium used for this repository's tests cannot decode H.264 through MSE, so
time to first frame and rebuffering could not be measured here.

#### Measured page-load baseline (lab, not field data)
`npm run perf:baseline` (`scripts/perf-baseline.mjs`) loads the home page and a title page in
Playwright's Chromium against a seeded local server. It reads LCP, CLS, FCP and one click's
event-to-paint time (the interaction INP is built from) with `PerformanceObserver`, and counts
the bytes transferred. The browser cache is disabled and each figure is the median of 5 runs.
The phone profile uses Lighthouse's mobile throttling: 4× CPU slowdown, 150 ms RTT, 1.6 Mbps
down and 750 kbps up.

Recorded 2026-10-09 on a 4-core Intel Xeon @ 2.10 GHz Linux container (Node 22.22, headless
Chromium from Playwright 1.56.1). This is an emulated phone, not a real device.

| Page | Conditions | LCP | CLS | FCP | Click → next paint | Transferred |
|---|---|---|---|---|---|---|
| Home | Desktop 1440×900, no throttling | 1472 ms | 0 | 432 ms | 152 ms | 912 KB |
| Title | Desktop 1440×900, no throttling | 592 ms | 0 | 428 ms | 216 ms | 813 KB |
| Home | Phone 390×844, throttled | **6132 ms** | 0 | 3536 ms | 256 ms | 912 KB |
| Title | Phone 390×844, throttled | **5924 ms** | 0 | 3464 ms | 136 ms | 813 KB |
| Home | Desktop, reduced motion | 500 ms | 0 | 300 ms | 80 ms | 912 KB |
| Home | Phone, throttled, reduced motion | 5944 ms | 0 | 3436 ms | 168 ms | 912 KB |

What this shows:
- **CLS meets the target (0) everywhere.**
- **Desktop LCP meets the target.** With motion on, the garden and petal animations push the
  home page's LCP from about 0.5 s to about 1.5 s.
- **Phone LCP does not meet the 2.5 s target** (about 6 s). The cause is transfer size, not
  script time. About 900 KB loads before the first render, including about 290 KB of CSS
  across 13 stylesheets, about 145 KB of web fonts (six files) and the SVG artwork. Node
  serves all of it **uncompressed**. At 1.6 Mbps that alone takes about 4.5 s.
- **Clicks meet the INP target on desktop.** One phone click (opening the menu drawer under 4× CPU
  slowdown) came in at about 250 ms, just over the 200 ms target.

#### After the load-time work (2026-10-11)
Same script and machine class, median of 5 runs. The home page is now measured past
"Who's watching?", which opens first once per browser session.

| Page | Conditions | LCP | CLS | FCP | Click → next paint |
|---|---|---|---|---|---|
| Home | Desktop 1440×900, no throttling | 1504 ms | 0 | 496 ms | 176 ms |
| Title | Desktop 1440×900, no throttling | 656 ms | 0 | 432 ms | 192 ms |
| Home | Phone 390×844, throttled | **4124 ms** | 0 | 2136 ms | 296 ms |
| Title | Phone 390×844, throttled | **3876 ms** | 0 | 2120 ms | 128 ms |
| Home | Phone, throttled, reduced motion | 4000 ms | 0 | 2080 ms | 176 ms |

What changed:
1. **Compression.** `server/lib/static.js` sends CSS, JS, JSON, SVG and HTML with Brotli or gzip
   (cached per file version, per-encoding ETag, `Vary: Accept-Encoding`), and API JSON of 2 KB
   or more is compressed too. The 14 stylesheets the app loads went from about 300 KB to about 57 KB on the wire.
2. **Fonts.** Inter is one variable file per subset (48 KB) instead of four static weights
   (about 98 KB). First paint now needs at most three font files.
3. **No module waterfall.** `index.html` preloads the static import graph of the app shell and
   the home view (`npm run preload:sync`; a unit test fails if it goes stale). Before, the
   browser found modules one import level at a time, a round trip each.
4. **Fewer serial requests.** The session request runs alongside the health check and starts
   before the garden is set up. Only the first hero backdrop loads with the page.

Phone LCP fell by about 2 s on both pages but is still above the 2.5 s target. The LCP element on
the home page is the hero backdrop. At the phone's 3× pixel density it picks the 1920 px copy
(about 100 KB), and it cannot start until the app has booted and `/api/home` has answered.
Remaining options, in order of effect:
1. Add a 1280 px backdrop copy so high-density phones stop downloading the 1920 px one.
2. Inline the first hero's data in `index.html` (or server-render the hero) so its backdrop can
   start downloading before the app boots.
3. Split CSS by route. A first attempt that deferred `player.css` changed how the player's
   controls behaved in the browser tests, so it was left out; it needs a closer look.

Then measure again on real mid-range Android and iOS devices.

### 5. Artwork delivery
Seed artwork is SVG and scales to any size. When `FFMPEG_PATH` is set, a staff-uploaded poster
or backdrop (PNG, JPEG or WebP, up to 15 MB) also gets 360, 720 and 1280 px wide copies
(`server/services/media/artwork.js`). Copies are never wider than the original. JPEG originals
give JPEG copies; PNG and WebP originals give PNG copies, so transparency is kept. Title
summaries carry `posterSrcset` / `backdropSrcset`, and cards, the hero and the title page emit
`srcset` and `sizes`, so a phone downloads the 360 or 720 px copy instead of the original.
Without ffmpeg, only the original is served. In production, a CDN image-resizing service
(with WebP/AVIF negotiation) can replace these copies.

## Checklist to go from this repository to production 4K
1. Object storage plus CDN, with `server/services/storage.js` switched to presigned or edge-token URLs.
2. A managed or GPU transcoding service behind `server/services/media/worker.js`, with HEVC/AV1 and HDR ladders.
3. DRM (only if licensed content requires it).
4. Multi-instance deployment:
   - PostgreSQL instead of SQLite (the SQL is portable).
   - Redis for rate limiting and watch-party pub/sub.
   - Workers scaled separately from the web tier.
5. Real device QA matrix: Smart TVs, Safari/iOS, Android, Chromecast and AirPlay.
6. Cost dashboards from CDN logs, cross-checked against the player telemetry estimates in the admin dashboard.
