# Hosting your videos

GitHub Pages serves the website. It cannot hold films (100 MB per file) and it cannot keep a secret, so protected video needs two more pieces:

```
data/library.json      "videoSource": "bunny:<video id>"      public, no address, no key
        │
        ▼
Lumina player ──asks──▶ playback service (workers/playback)   holds the signing key, checks who is asking
        │                       │
        │◀── signed address ────┘   expires, only for catalog videos
        ▼
video host (Bunny Stream or Cloudflare Stream)                refuses requests without a valid signature
```

If you run the Lumina server (`npm start` on a host of your own) it signs the addresses itself, and you do not need the service.

## Which host

Prices were read from each provider's public price page on 30 December 2026. Check them again before you sign up. The example is 100 two-hour films (12,000 minutes, about 700 GB with all quality levels) and 500 hours watched a month (about 900 GB).

| | Storage | Delivery | Example per month | You also need |
|---|---|---|---|---|
| **Bunny Stream** (recommended) | from $0.01/GB | from $0.005/GB | **about $12–34** | nothing: converting to all quality levels is free |
| Cloudflare Stream | $5 per 1,000 minutes | $1 per 1,000 minutes watched | about $90 | nothing: converting is free |
| Amazon S3 + CloudFront | $0.023/GB | first 1 TB free, then $0.085/GB | about $16 | converting every film yourself (or paying for MediaConvert), signed cookies on your own domain |
| Cloudflare R2 | $0.0185/GB | free | about $13 | converting every film yourself, and a service that streams the files |

Bunny's range is there because delivery depends on the region and tier: $0.005/GB is its lowest rate, and its own calculator example works out at about $0.03/GB on the standard tier. The minimum is $1 a month and there is a 14-day trial without a card.

**Why Bunny Stream:** you drag a film into the dashboard and it makes the quality levels, it is the cheapest option that does the converting for you, and its signed addresses cover a whole video folder, which is what this player needs on every browser.

**When to choose differently:**
- *Cloudflare Stream:* you want one bill with the playback service and predictable per-minute prices. It is supported here too (`cloudflare:<video id>`).
- *S3 + CloudFront:* you already run on AWS. Not wired up: the signing code has a clear place for it (`server/services/media/video-hosts.js`).
- *R2:* a large library that is watched a lot, and you are comfortable with ffmpeg.

## Set-up with Bunny Stream (about 20 minutes)

You do these steps: they need your accounts, and the keys should only pass through your hands.

1. **Create a video library** at bunny.net → Stream. Upload a film. Copy its **video id**.
2. **Require signatures.** In the library's API page open its Pull Zone → Security → Token Authentication, switch it on, and copy the key. Until you do this, anyone with a video id can watch.
3. **Deploy the playback service.** You need a free Cloudflare account and Node.js. In `workers/playback/wrangler.toml` set `BUNNY_HOSTNAME` to your library's host name (`vz-….b-cdn.net`). Then, in a terminal in `workers/playback`:
   ```bash
   npx wrangler login
   npx wrangler secret put BUNNY_TOKEN_KEY      # paste the key from step 2
   npx wrangler secret put VIEWER_CODES         # one or more access codes, separated by commas
   npx wrangler deploy                          # prints the service's address
   ```
   Codes must have at least 12 characters. Shorter ones are ignored.
4. **Tell the site.** Put the printed address in `data/playback.json`:
   ```json
   "service": "https://lumina-playback.<you>.workers.dev"
   ```
5. **Connect the film:**
   ```bash
   npm run video:connect -- interstellar bunny:<video id>
   npm run video:connect -- breaking-bad bunny:<video id> --season 1 --episode 1 --title "Pilot"
   ```
   Or edit `data/library.json` by hand (`docs/CATALOG.md`). `npm run library:check` finds mistakes.
6. **Publish** the changed files. The title now has a Play button.

For Cloudflare Stream set `CLOUDFLARE_STREAM_HOSTNAME` in `wrangler.toml`, create a signing key with its API, and store `CLOUDFLARE_STREAM_KEY_ID` and `CLOUDFLARE_STREAM_JWK` as secrets. Switch on "require signed URLs" for each video.

With the Lumina server, put the same names in `.env` instead.

## What this protects, and what it does not

- The signing key never reaches the browser, `library.json` or git.
- The service refuses everyone until `VIEWER_CODES` is set. `PUBLIC_PLAYBACK = "true"` opens it to every visitor, on purpose only.
- It signs only videos listed in your catalog, and only for your site's address. The address check stops other websites, not a determined person with a script; the access code is what keeps people out.
- An address works for `PLAYBACK_URL_MINUTES` (4 hours). The player renews it during a long pause without losing its place.
- Anyone with a code can share it. To shut someone out, change the codes (`wrangler secret put VIEWER_CODES`).
- This is not DRM. A viewer who may watch a film can also record it.

**Rights.** Owning a disc or a download lets you watch a film. It does not let you show it to other people, and an access code does not change that. Hosts remove such videos and can close the account. Connect films you made, films you have licensed, or openly licensed and public-domain ones.

## Not tested against a live account

The signing follows the hosts' published documentation and is tested here against a stand-in that checks every signature. It has not run against a real Bunny or Cloudflare account yet. If Bunny answers 403 on the first film, check in this order: the host name, the key (from the Pull Zone, not the library's API key), and the zone's allowed-domains list.
