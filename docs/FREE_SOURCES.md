# Free films and episodes

Some films and TV episodes in the full catalog have a Play button. They are free to show for a reason that can be checked, and they stream straight from the Internet Archive or Wikimedia Commons into Lumina's own player. Lumina stores no video and downloads none, and none of this costs anything.

```
TMDB (through the catalog service)     what a title is: name, poster, year, genres, episodes
data/free-sources.json                 where it plays: a file at a provider
viewer's browser ──plays──▶ archive.org or upload.wikimedia.org
```

The two never mix. A title without an entry in `data/free-sources.json` has no Play button, and its watch address says there is no video yet.

Newer films and series that no one has released openly can still play through third-party embed players, listed in the same file under `"embeds"`: `docs/EMBED_SOURCES.md`. Those entries make no claim about rights and are checked by the sync workflow every six hours.

## What gets in

Each entry names a TMDB number and a file at a provider, never an address. It must pass one of these rules, checked again by the site every time it reads the file:

| Grounds | In the file | How it was established |
|---|---|---|
| **Age** | nothing extra | Released no later than 1930. US copyright lasts through the 95th year after publication, so this year moves up by one every 1 January. |
| **Open licence** | `licence` | CC BY, CC BY-SA or CC0, with the maker's credit and a link to where the maker says so. |
| **US government work** | `"basis": "us-government"` | Made by the US government, whose works have no US copyright. Commons names the agency. |
| **Never renewed** | `"basis": "not-renewed"` | American works of 1931–1963 lost their copyright unless it was renewed in the 28th year. |

"It is on the Archive" and "Commons says it is free" are never reasons by themselves.

**How renewals were looked up** (31 December 2026). For works of 1950–1963: the Copyright Office's [public records](https://publicrecords.copyright.gov/), which hold every renewal since 1978. For works of 1931–1949: the text of the Catalog of Copyright Entries, motion pictures, 1958–1977, all twenty volumes. Eight films known to be renewed were searched for as a control, and all eight were found. The search also turned up renewals for films that Commons lists as free, such as *Bride of the Monster*; those are not here. Films credited to a novel, play or story, and musicals, were left out, because what they were made from can still be protected.

**TV episodes** come from four places:

- **Nelvana** published full episodes of *Wayside*, *Sidekick*, *Flying Rhino Junior High*, *Braceface*, *Grossology* and *The Day My Butt Went Psycho* on its own YouTube channel, Keep It Weird, under CC BY. The licence line on YouTube was read for every episode on 31 December 2026, and each `evidence` link leads there.
- **Jason Scott** released *BBS: The Documentary* under CC BY-SA.
- **Calvin and the Colonel** (1961) and **Colonel Bleep** (1957) were never renewed.

The file must also be the right one. An Archive item needs the same title, year, length and director. A Commons file is tied to its film by Wikidata and must match in length and year. An episode is matched by the names in the file's description, and a file that holds two short episodes says where the second one starts (`at`, in seconds).

**Every file was then played** in a browser: loaded, started, moved to the middle and played on. Files that did not manage that, or turned out shorter than the listing said, were taken out.

## What the checks cannot tell you

- **Other countries.** Age, renewal and government authorship are rules of United States law. Some of these films are still protected elsewhere. Every page says so.
- **Unnamed additions.** If an uploader put newer music or title cards on a film and did not mention it, the checks cannot see that. Remove a film by deleting its line.
- **Renewals under another name.** A film renewed under a different title would not be found.
- **The Archive's terms.** Its Terms of Use (dated 31 December 2014, read on 30 December 2026) grant access "for scholarship and research purposes only". Its help pages also explain how to link to and embed its videos on other websites. Those two do not fit together neatly for a site like Lumina. If you want certainty, ask info@archive.org.
- **Commons** [allows playing its files on other sites](https://commons.wikimedia.org/wiki/Commons:Reusing_content_outside_Wikimedia/technical), but advises against relying on it, because files can change or be deleted.

This is a summary, not legal advice.

## When a video disappears

Before a video plays, Lumina asks its provider whether it is still there. If it is gone, the player says "No longer available". It does not look for it anywhere else. (Commons offers each video in several sizes and one older format; those are copies of the same file.)

```bash
npm run sources:check                # is every video still there?
npm run sources:check -- --remove    # take the missing ones out of the file
```

## Adding films

```bash
npm run sources:find                 # films of the newest free year that are not listed yet
npm run sources:find -- 1925         # … from 1925 up to that year
npm run sources:find -- 1925 --write # … and add them
```

Wikimedia Commons, for films of every year:

```bash
npm run sources:commons              # films with a whole, free video that are not listed yet
npm run sources:commons -- --write   # … and add those whose grounds are certain
```

It prints what a person has to look up first for the others: the renewal records, or who gave the licence. Those are never added by themselves.

On 1 January 2027 films from 1931 become free, and `npm run sources:find` starts looking for those by itself. Look through what it finds before you publish it. All of these read descriptions only and wait between requests.

By hand, copy a line in `data/free-sources.json`. A film with a licence also needs:

```json
"licence": { "name": "CC BY 4.0", "credit": "© Maker", "evidence": "https://maker.example/licence" }
```

`npm test` refuses an entry that breaks a rule.

## Left out on purpose

- **Nearly all TV.** Current and well-known series are not free, and no one offers them for other sites to play.
- ***Mr. Young*** (23 episodes on the same channel). Nelvana sold the show abroad, but Thunderbird Films made it, so Nelvana's right to license it openly could not be confirmed.
- ***Location, Location, Location***, ***Los Fruittis***, ***The DaVincibles*** and ***Mr. Bean*** videos marked CC BY on YouTube: the channel's owner, or which episode a video is, could not be confirmed. ***RWBY Chibi*** no longer shows the licence.
- ***The Beverly Hillbillies***, ***Bonanza***, ***The Lone Ranger***, ***The Jack Benny Program*** and others that are often called public domain: only some episodes are, and scripts, theme songs or characters may still be protected.
- ***The Big Picture***, the US Army's TV series, is free and on the Internet Archive with hundreds of episodes, but TMDB does not list it, so the catalog has no page for it.
- **Films of 1931–1963 from other countries.** US law restored many of their copyrights in 1996.
- **The Lumina server.** Free titles work on static hosting, which is what https://xerzix.github.io uses. The server version shows the same catalog without them.
