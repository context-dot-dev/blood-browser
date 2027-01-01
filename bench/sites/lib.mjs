// What the recorder and the runner share. Recordings are other people's pages: they stay outside the repository.
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

export const here = import.meta.dirname;
export const sites = JSON.parse(fs.readFileSync(path.join(here, 'sites.json')));

/// Reject typos rather than silently selecting all sites or ignoring a shard.
export function args(allowed, positional = false) {
  const argv = process.argv.slice(2);
  const o = Object.create(null);
  o._ = [];
  for (let i = 0; i < argv.length; i++) {
    if (!argv[i].startsWith('--')) {
      if (!positional) throw Error('Unexpected argument: ' + argv[i]);
      o._.push(argv[i]);
      continue;
    }
    const name = argv[i].slice(2), value = argv[i + 1];
    if (!allowed.includes(name)) throw Error('Unknown option: --' + name);
    const flag = name === 'live' || name === 'large-edits';
    const v = flag || value === undefined || value.startsWith('--') ? true : (i++, value);
    if (name === '_' || (name in o && name !== 'browser')) throw Error('Repeated or invalid option: --' + name);
    if (!flag && (!v || v === true)) throw Error('Missing value for --' + name);
    if (name in o) o[name] = [].concat(o[name], v); else o[name] = v;
  }
  return o;
}

export function count(value, option, min = 1) {
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(+value) || +value < min) throw Error(`Expected --${option} integer >= ${min}`);
  return +value;
}

export function selection(only, defaults) {
  const ids = only === undefined ? defaults : only.split(',');
  if (!ids.length) throw Error('No recorded sites found');
  if (new Set(ids).size !== ids.length || ids.some(id => !/^[\w-]+$/.test(id))) throw Error('Expected distinct site names in --only');
  return ids;
}

export function recordings(o) {
  if (typeof o.rec !== 'string' || !o.rec) throw Error('Expected --rec DIR');
  return selection(o.only, Object.keys(sites).filter(id => fs.existsSync(path.join(o.rec, id, 'meta.json'))));
}

export function browserOptions(value) {
  const seen = new Set();
  return [].concat(value).map(text => {
    const m = typeof text === 'string' && text.match(/^([\w.-]+)=(.+)$/);
    if (!m || seen.has(m[1])) throw Error('Expected --browser NAME=BIN with distinct names');
    seen.add(m[1]);
    return [m[1], m[2]];
  });
}

/// Playwright isn't a dependency of the repository: PLAYWRIGHT names the directory it is installed in.
export function playwright() {
  const from = process.env.PLAYWRIGHT || process.cwd();
  return createRequire(path.resolve(from, 'package.json'))('playwright');
}

/// The headless shell lies beside the full browser that `executablePath` names.
export function shell(chromium) {
  // Match the revision chosen by this Playwright, not the last cache entry.
  const chrome = path.dirname(path.dirname(chromium.executablePath()));
  const dir = path.join(path.dirname(chrome), path.basename(chrome).replace(/^chromium-/, 'chromium_headless_shell-'));
  if (dir !== chrome && fs.existsSync(dir)) {
    for (const sub of fs.readdirSync(dir)) for (const name of ['chrome-headless-shell', 'headless_shell', 'chrome-headless-shell.exe', 'headless_shell.exe']) {
      const file = path.join(dir, sub, name);
      if (fs.existsSync(file)) return file;
    }
  }
  throw Error('npx playwright install chromium-headless-shell');
}

/// The same random numbers on every run, so that the addresses scripts make up are in the recording.
export function seeded() {
  let s = 0x2545f491;
  Math.random = function random() {
    s ^= s << 13; s ^= s >>> 17; s ^= s << 5;
    return (s >>> 0) / 4294967296;
  };
}

export const view = { viewport: { width: 1280, height: 720 }, serviceWorkers: 'block', locale: 'en-US', timezoneId: 'UTC' };

export const median = xs => {
  // A censored observation is not a short run. Do not select only successes.
  if (!xs.length || !xs.every(Number.isFinite)) return null;
  const s = [...xs].sort((a, b) => a - b), n = s.length;
  return n ? (s[(n - 1) >> 1] + s[n >> 1]) / 2 : null;
};

export const sleep = ms => new Promise(r => setTimeout(r, ms));
