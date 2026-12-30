# Exposed credentials: what to do

Found by scanning every version of every file on all branches and pull requests (`npm run secrets:scan -- --history`). Values are left out here on purpose.

| Credential | Where in history | Commits | Still used? |
|---|---|---|---|
| TMDB API Read Access Token (v4, read-only). It also contains the account's v3 API key. | `media.html`, `stream.html`, `script.js` | 18, from 2026-09-28 | No |
| OMDb API key | `media.html`, `watch.html`, `script.js` | 18, from 2026-09-28 | No |

`main` is clean today. The old branch `claude/elegant-maxwell-9am1w1` still has both in its *current* files. No other keys were found, and the GitHub Actions workflow uses none.

## 1. Rotate (do this first)

**TMDB:** sign in, open https://www.themoviedb.org/settings/api and choose **Regenerate Key**. The old key stops working at once. Because the token is made from the key, check that the token changed as well. The site itself needs no TMDB key: only the optional server features do, and they read it from `.env`.

**OMDb:** there is no page to revoke a key. Write through the Contact link on https://www.omdbapi.com, give the e-mail address the key was issued to, and ask for it to be deactivated. Lumina no longer uses OMDb, so you do not need a new one.

**GitHub:** under Settings → Code security, switch on secret scanning and push protection, so a key is stopped before it is published.

## 2. Delete the old branches

Checked on 30 December 2026: every commit on them is already in `main`, so nothing is lost. One still shows the keys. On GitHub: Branches → delete `claude/elegant-maxwell-9am1w1`, `claude/finish-lumina-site-94htuh` and `claude/project-thread-clvtsw`.

## 3. Rewriting history: optional, and not recommended here

Once the keys are dead, the copies in history are harmless. GitHub's own advice is to rotate, and to rewrite only for data that cannot be revoked. A rewrite would also change every commit id, break the diffs of pull requests 1–5, and still leave copies: `refs/pull/*` cannot be changed by you, GitHub Support does not remove data that can be rotated, and forks keep theirs.

If you still want it, **nothing here has been run**, and it needs your explicit go-ahead:

1. Finish step 1. Make a backup: `git clone --mirror https://github.com/xerzix/xerzix.github.io lumina-backup.git`
2. Install git-filter-repo 2.47 or newer. Clone the repository afresh.
3. Put the exposed values in a file outside the repository, one per line, as `value==>REMOVED`.
4. `git filter-repo --sensitive-data-removal --replace-text ../values.txt`
5. Check: `npm run secrets:scan -- --history` reports nothing, and `git diff` against the backup's `main` is empty.
6. `git push --force --mirror origin`. Errors for `refs/pull/` are expected.
7. Delete `values.txt`. Everyone with a copy clones again.
