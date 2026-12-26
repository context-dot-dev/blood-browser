// Small things every lab script needs: arguments, shards, a work pool, hashes and places on disk.
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const LAB = path.dirname(fileURLToPath(import.meta.url));
export const REPO = path.resolve(LAB, '../..');
/** Everything big or third-party lives here, outside the repository. */
export const HOME = process.env.BB_LAB || path.join(os.homedir(), '.cache/bb-lab');
export const at = (...p) => path.join(HOME, ...p);

/** `--name value`, `--name=value`, `--flag`, and the rest in `_`. `flags` never take a value. */
export function args(argv = process.argv.slice(2), flags = []) {
  const o = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) { o._.push(a); continue; }
    const eq = a.indexOf('=');
    if (eq > 0) o[a.slice(2, eq)] = a.slice(eq + 1);
    else if (flags.includes(a.slice(2)) || i + 1 >= argv.length || argv[i + 1].startsWith('--')) o[a.slice(2)] = true;
    else o[a.slice(2)] = argv[++i];
  }
  return o;
}

export const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');

/** `--shard i/n` with i from 1. An item's shard depends on its id alone, so adding pages moves nothing. */
export function shard(items, spec, id = (x) => x.id) {
  if (!spec) return items;
  const m = /^(\d+)\/(\d+)$/.exec(spec);
  if (!m || +m[1] < 1 || +m[1] > +m[2]) throw new Error(`bad --shard ${spec}: want i/n with 1 <= i <= n`);
  return items.filter((x) => parseInt(sha(id(x)).slice(0, 8), 16) % +m[2] === +m[1] - 1);
}

export async function pool(items, n, work) {
  if (!Number.isInteger(n) || n < 1) throw Error('jobs must be a positive integer');
  let next = 0;
  await Promise.all(Array.from({ length: Math.max(1, Math.min(n, items.length)) }, async (_, slot) => {
    while (next < items.length) { const i = next++; await work(items[i], i, slot); }
  }));
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** A JavaScript expression literal with no raw data embedded in source text. */
export const jsLiteral = (value) => `JSON.parse(decodeURIComponent(${JSON.stringify(encodeURIComponent(JSON.stringify(value)))}))`;
/** Match documented test filters without evaluating user-provided regular expressions.
 * Supports the default `.*`, literal text, `^`/`$` anchors, and literal `|`
 * alternatives. Regex metacharacters are treated literally. */
export const filterRegex = (source, name = 'filter') => {
  if (typeof source !== 'string' || source.length > 256) throw Error(`${name} must be a filter of at most 256 characters`);
  if (source === '.*') return { test: () => true };
  const choices = source.split('|').map(part => {
    const start = part.startsWith('^'), end = part.endsWith('$');
    const text = part.slice(start ? 1 : 0, end ? -1 : undefined);
    if (!text) throw Error(`invalid ${name} filter`);
    return { text, start, end };
  });
  return { test: value => choices.some(({text,start,end}) =>
    start && end ? value === text : start ? value.startsWith(text) : end ? value.endsWith(text) : value.includes(text)) };
};
/** The fixed generated-page subset used by the paired memory commands. */
const PAIRED = new Set([
  ...['site-shop', 'site-profile', 'site-product', 'site-pricing', 'site-article', 'site-news', 'site-wiki', 'site-email', 'site-login', 'site-changelog', 'site-kanban', 'site-api', 'site-landing', 'site-recipe', 'site-docs', 'site-invoice', 'site-dashboard', 'site-chat', 'site-gallery', 'site-gov', 'site-search', 'site-calendar', 'site-jobs', 'site-resume', 'site-notfound', 'site-forum'].map(name => `gen/${name}`),
  'gen/text/font-liberation-sans-13', 'gen/cascade/rules-0', 'gen/grid/columns-1fr-1fr-1fr-n5',
  'gen/image/format-photo1-jpg', 'gen/flex/justify-flex-start-row', 'gen/color/rebeccapurple',
  'gen/svg/shapes', 'gen/table/collapse-auto-auto', 'gen/form/input-text', 'gen/i18n/en-article',
  'gen/huge/paragraphs-20000', 'gen/huge/inline-elements', 'gen/huge/table-10000', 'gen/huge/log-page',
]);
/** Only `@paired` is accepted: it is a named, static selection rather than user regex. */
export const pairedSelection = (source, name = 'filter') => {
  if (source !== '@paired') throw Error(`${name} must be @paired`);
  return { test: value => [...PAIRED].some(prefix => value === prefix || value.startsWith(prefix + '/')) };
};
export const mkdir = (d) => { fs.mkdirSync(d, { recursive: true }); return d; };
export const readJson = (f, dflt) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { if (dflt !== undefined) return dflt; throw e; } };
export function writeFile(f, d) { mkdir(path.dirname(f)); const t = `${f}.${process.pid}.tmp`; fs.writeFileSync(t, d); fs.renameSync(t, f); }
export const writeJson = (f, o) => writeFile(f, JSON.stringify(o, null, 1) + '\n');
export const commit = () => { try { return execFileSync('git', ['-C', REPO, 'rev-parse', '--short', 'HEAD'], { encoding: 'utf8' }).trim(); } catch { return 'unknown'; } };
export const cores = os.availableParallelism();
export const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
export const quantile = (xs, q) => { if (!xs.length) return null; const s = [...xs].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor(q * s.length))]; };

/** Runs a program with a hard time limit. Kills its whole process group, and keeps at most `cap` bytes of output. */
export function run(cmd, argv, { timeout = 30000, cap = 32 << 20, env, cwd, input } = {}) {
  return new Promise((resolve) => {
    if (typeof cmd !== 'string' || !cmd || !Array.isArray(argv)) throw Error('invalid command');
    const t0 = performance.now();
    const c = spawn(cmd, argv, { detached: true, env: env ? { ...process.env, ...env } : process.env, cwd, shell: false, stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'] });
    const out = [], err = []; let no = 0, ne = 0, timedOut = false, done = false;
    const kill = () => { try { process.kill(-c.pid, 'SIGKILL'); } catch {} };
    const t = setTimeout(() => { timedOut = true; kill(); }, timeout);
    c.stdout.on('data', (d) => { if (no < cap) out.push(d); no += d.length; });
    c.stderr.on('data', (d) => { if (ne < cap) err.push(d); ne += d.length; });
    if (input !== undefined) { c.stdin.on('error', () => {}); c.stdin.end(input); }
    const end = (code, signal, error) => {
      if (done) return; done = true; clearTimeout(t);
      resolve({ code, signal, error, timedOut, ms: performance.now() - t0, stdout: Buffer.concat(out), stderr: Buffer.concat(err).toString('utf8') });
    };
    c.on('error', (e) => end(null, null, String(e)));
    c.on('close', (code, signal) => end(code, signal));
  });
}

/** A hash of the installed fonts: the same page looks different when they change. */
export function fontHash() {
  try { return sha(execFileSync('fc-list', ['--format', '%{file}|%{fullname}\n'], { encoding: 'utf8' }).split('\n').sort().join('\n')).slice(0, 12); } catch { return 'nofonts'; }
}

/**
 * A port nobody listens on, for programs that can't pick one themselves. Below the range the
 * system hands to outgoing connections, which could otherwise take it before the program does.
 */
export async function freePort() {
  for (let i = 0; i < 200; i++) {
    const port = 10000 + crypto.randomInt(22000);
    if (await new Promise((ok) => { const s = net.createServer(); s.once('error', () => ok(false)); s.listen(port, () => s.close(() => ok(true))); })) return port;
  }
  throw Error('no free port');
}

/** Runs `work` while no other process holds the lock `name`: shards on one machine share its caches. */
export async function exclusive(name, work) {
  const f = path.join(mkdir(at('locks')), name);
  for (;;) {
    try { fs.writeFileSync(f, String(process.pid), { flag: 'wx' }); break; } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      let owner = 0; try { owner = +fs.readFileSync(f, 'utf8'); } catch {}
      // Left behind by a process that was killed.
      if (owner) try { process.kill(owner, 0); } catch { fs.rmSync(f, { force: true }); continue; }
      await sleep(200);
    }
  }
  try { return await work(); } finally { fs.rmSync(f, { force: true }); }
}
