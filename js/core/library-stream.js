// Reads data/library.json while it downloads. The front page only needs the titles at the top
// of the file, so with a large catalog it can appear long before the last title has arrived.

/** Feed it text; it returns the entries of "titles" that have become complete. */
export class LibraryScanner {
  constructor() {
    this.text = '';
    this.at = 0;
    this.depth = 0;
    this.quoted = false;
    this.start = -1;
    this.done = false;
    this.head = null; // the fields before "titles" ({ about, addedAt })
  }

  push(chunk) {
    if (this.done) return [];
    this.text += chunk;
    if (!this.head) {
      const m = /"titles"\s*:\s*\[/.exec(this.text);
      if (!m) return [];
      this.head = JSON.parse(`${this.text.slice(0, m.index)}"titles":[]}`);
      this.at = m.index + m[0].length;
    }
    const found = [];
    const { text } = this;
    for (let i = this.at; i < text.length; i++) {
      const c = text.charCodeAt(i);
      if (this.quoted) {
        if (c === 92) {
          if (i + 1 >= text.length) { this.at = i; return this.cut(found, i); } // the escaped character is still on its way
          i++;
        } else if (c === 34) this.quoted = false;
      } else if (c === 34) this.quoted = true;
      else if (c === 123 && this.depth++ === 0) this.start = i;
      else if (c === 125 && --this.depth === 0) {
        found.push(JSON.parse(text.slice(this.start, i + 1)));
        this.start = -1;
      }
      else if (c === 93 && this.depth === 0) { // the end of the list; later fields do not matter
        this.done = true;
        break;
      }
    }
    return this.cut(found, text.length);
  }

  /** Drops text that has been read, so a large file is not kept twice. */
  cut(found, at) {
    const from = this.start >= 0 ? this.start : at;
    this.text = this.text.slice(from);
    this.at = at - from;
    if (this.start >= 0) this.start = 0;
    return found;
  }
}

/**
 * → { first, all }: promises of a library. `first` resolves with the opening `count` titles
 * (`complete` tells whether that was the whole file), `all` with everything.
 */
export function readLibrary(response, count) {
  const scanner = new LibraryScanner();
  const titles = [];
  let openFirst;
  const first = new Promise((resolve) => { openFirst = resolve; });
  const library = (list, complete) => ({ ...scanner.head, titles: list, complete });
  const all = (async () => {
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    for (;;) {
      const { done, value } = await reader.read();
      titles.push(...scanner.push(decoder.decode(value, { stream: !done })));
      if (done) break;
      if (titles.length >= count) openFirst(library(titles.slice(), false));
    }
    if (!scanner.head) throw new Error('data/library.json has no "titles" list');
    return library(titles, true);
  })();
  all.then(openFirst, () => openFirst(null));
  return { first, all };
}
