# Free films

Some films in the full catalog have a Play button. They are old enough to be in the public domain in the United States, or their makers released them under an open licence, and they stream straight from the Internet Archive. Lumina stores no film and downloads none, and none of this costs anything.

```
TMDB (through the catalog service)     what a film is: title, poster, year, genres
data/free-sources.json                 where it plays: an Internet Archive item and file
viewer's browser ──plays──▶ archive.org
```

The two never mix. A title without an entry in `data/free-sources.json` has no Play button, and its watch address says there is no video yet.

## What gets in

Each entry names a TMDB number, an Internet Archive item and an MP4 file in it. It must pass one of two rules, checked again by the site every time it reads the file:

- **By age.** Released no later than 1930. US copyright lasts through the 95th year after publication, so this year moves up by one every 1 January.
- **By licence.** CC BY or CC0, with the maker's credit and a link to the page where the maker says so.

"It is on the Archive" is never a reason. The Archive says itself that it does not vouch for the rights in what people upload.

The item must then be the right film: same title, same year give or take one, about the same length, and its description names the director. An item is refused when it mentions a restoration, a new score, a disc release, colour added later or a licence that asks for more, when it is sharper than a DVD, when it holds more than one video, or when access is restricted. The rules are in `scripts/lib/archive-match.mjs`.

## What the checks cannot tell you

- **Other countries.** The age rule is United States law. Many countries count from the death of the film's makers instead, so some of these films are still protected elsewhere. Every film page says so.
- **Unnamed additions.** If an uploader put newer music or title cards on a film and did not mention it, the checks cannot see that. Remove a film by deleting its line.
- **The Archive's terms.** Its Terms of Use (dated 31 December 2014, read on 30 December 2026) grant access "for scholarship and research purposes only". Its help pages also explain how to link to and embed its videos on other websites. Those two do not fit together neatly for a site like Lumina. If you want certainty, ask info@archive.org.

This is a summary, not legal advice.

## When a film disappears

Before a film plays, Lumina asks the Archive whether the item is still there. If it is gone, the player says "No longer available". It does not look for the film anywhere else.

```bash
npm run sources:check                # is every film still there?
npm run sources:check -- --remove    # take the missing ones out of the file
```

## Adding films

```bash
npm run sources:find                 # films of the newest free year that are not listed yet
npm run sources:find -- 1925         # … from 1925 up to that year
npm run sources:find -- 1925 --write # … and add them
```

On 1 January 2027 films from 1931 become free, and `npm run sources:find` starts looking for those by itself. Look through what it finds before you publish it. Both commands read descriptions only and wait between requests.

By hand, copy a line in `data/free-sources.json`. A film with a licence also needs:

```json
"licence": { "name": "CC BY 4.0", "credit": "© Maker", "evidence": "https://maker.example/licence" }
```

`npm test` refuses an entry that breaks a rule.

## Left out on purpose

- **TV series.** No episode in the full catalog has a source. Broadcast television is too recent for the age rule, and proving that a later programme was never registered or renewed takes a search of US copyright records for each episode.
- **Films from 1931 on that are said to be in the public domain.** The usual lists give missing renewals or notices as the reason, and some of those films contain music or stories that are still protected. Each one needs its own proof first.
- **The Lumina server.** Free films work on static hosting, which is what https://xerzix.github.io uses. The server version shows the same catalog without them.
