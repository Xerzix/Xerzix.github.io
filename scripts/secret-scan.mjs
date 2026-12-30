// Looks for credentials in the files git tracks (or, with --history, in every version of every
// file on every branch). Prints where a match is, never the value itself.
//   npm run secrets:scan [-- --history]
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const RULES = [
  ['JSON web token', /eyJ[\w-]{10,}\.eyJ[\w-]{10,}\.[\w-]{20,}/],
  // SECRETTOKEN123 is the made-up value in tests/server/admin.test.js.
  ['API key in an address', /[?&](?:api_?key|access_token|token)=(?!SECRETTOKEN123)[A-Za-z0-9_-]{8,}/i],
  ['API key in code', /(?:api_?key|api_?token|secret|access_?key)["']?\s*[:=]\s*["'`](?=[^"'`]*\d)[A-Za-z0-9_-]{8,}["'`]/i],
  ['private key', /-----BEGIN (?:[A-Z]+ )?PRIVATE KEY-----/],
  ['cloud or service key', /\b(?:AKIA[0-9A-Z]{16}|AIza[\w-]{35}|gh[pousr]_[A-Za-z0-9]{36,}|github_pat_\w{40,}|sk-ant-[\w-]{20,}|[sr]k_live_\w{16,}|xox[abpr]-[\w-]{10,})/],
];
const SKIP = /\.(?:ts|jpe?g|png|woff2|ico|mp4|m3u8)$|(?:^|\/)(?:package-lock\.json|js\/vendor\/.*)$/;
const git = (...args) => execFileSync('git', args, { encoding: 'utf8', maxBuffer: 1 << 30 });

export function findSecrets(text) {
  return RULES.filter(([, rule]) => rule.test(text)).map(([name]) => name);
}

/** → [{ path, kinds }] for tracked files, or for every blob in history. */
export function scan({ history = false } = {}) {
  const files = history
    ? git('rev-list', '--all', '--objects').split('\n').map((l) => l.split(/ (.*)/)).filter(([, path]) => path)
    : git('ls-files', '-s').split('\n').filter(Boolean).map((l) => [l.split(' ')[1], l.split('\t')[1]]);
  const hits = new Map();
  for (const [id, path] of files) {
    if (SKIP.test(path) || git('cat-file', '-t', id).trim() !== 'blob') continue;
    for (const kind of findSecrets(git('cat-file', 'blob', id))) hits.set(path, (hits.get(path) || new Set()).add(kind));
  }
  return [...hits].map(([path, kinds]) => ({ path, kinds: [...kinds] }));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const history = process.argv.includes('--history');
  const hits = scan({ history });
  for (const h of hits) console.log(`${h.path}: ${h.kinds.join(', ')}`);
  console.log(hits.length ? `${hits.length} file(s) need a look.` : `No credentials found${history ? ' in the history' : ''}.`);
  process.exitCode = hits.length ? 1 : 0;
}
