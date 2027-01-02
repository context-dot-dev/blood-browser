// Where Blood's JavaScript tiers stand against Chrome's, on ordinary application code.
//   npm ci --prefix tests/cdp && python3 bench/js/run.py --fetch --no-build --local   (fixtures, once)
//   taskset -c 4-11 node bench/js/tiergap/tiergap.mjs --engines engines.json [--out results.json]
//       [--repeats 3] [--rounds 40] [--only a,b] [--kernels FILE] [--extra lodash.js,vue.js] [--fixtures DIR] [--ref chrome]
// engines.json: [{ "label": "...", "executablePath": "...", "args": ["..."], "env": { "K": "V" } }, ...]
// An entry may give "cdp": "ws://127.0.0.1:9222" instead of executablePath for a browser that is already running.
// Timing is performance.now() inside the page, so protocol time is not counted. See README.md for the rules.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const { chromium } = createRequire(new URL('../../../tests/cdp/package.json', import.meta.url))('playwright-core');
const here = path.dirname(fileURLToPath(import.meta.url));
const arg = (name, dflt) => { const i = process.argv.indexOf('--' + name); return i < 0 ? dflt : process.argv[i + 1]; };
const engines = JSON.parse(fs.readFileSync(arg('engines', path.join(here, 'engines.json')), 'utf8'));
const fixtures = arg('fixtures', path.join(here, '..', 'fixtures'));
const kernelFile = arg('kernels', path.join(here, 'kernels.js'));
const out = arg('out', '');
const repeats = Number(arg('repeats', 3));
const rounds = Number(arg('rounds', 40));
const only = arg('only', '');
const ref = arg('ref', '');
const extra = arg('extra', '').split(',').filter(Boolean);
const TARGET_MS = 40;
const BATCHES = 7;

const files = {
  '/richards.js': path.join(fixtures, 'richards.js'),
  '/deltablue.js': path.join(fixtures, 'deltablue.js'),
  '/react.js': path.join(fixtures, 'react.js'),
  '/react-dom.js': path.join(fixtures, 'react-dom.js'),
  '/kernels.js': kernelFile,
};
for (const name of extra) files['/' + name] = path.join(fixtures, name);
for (const f of Object.values(files)) if (!fs.existsSync(f)) { console.error('missing ' + f); process.exit(2); }
const html = `<!doctype html><meta charset="utf-8"><title>tiergap</title><body>
<script>function BenchmarkSuite(){} function Benchmark(){} function alert(msg){throw Error(msg)}</script>
<script src="/richards.js"></script><script src="/deltablue.js"></script>
<script src="/react.js"></script><script src="/react-dom.js"></script>
${extra.map((n) => `<script src="/${n}"></script>`).join('')}<script src="/kernels.js"></script></body>`;
const server = http.createServer((req, res) => {
  const headers = { 'cache-control': 'no-store', 'cross-origin-opener-policy': 'same-origin', 'cross-origin-embedder-policy': 'require-corp' };
  if (req.url === '/') { res.writeHead(200, { ...headers, 'content-type': 'text/html; charset=utf-8' }); res.end(html); return; }
  const f = files[req.url];
  if (!f) { res.writeHead(404, headers); res.end(); return; }
  res.writeHead(200, { ...headers, 'content-type': 'text/javascript; charset=utf-8' });
  res.end(fs.readFileSync(f));
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = 'http://127.0.0.1:' + server.address().port;
const median = (xs) => { const s = xs.slice().sort((a, b) => a - b); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const geomean = (xs) => Math.exp(xs.reduce((a, x) => a + Math.log(x), 0) / xs.length);

async function runEngine(engine) {
  const browser = engine.cdp
    ? await chromium.connectOverCDP(engine.cdp)
    : await chromium.launch({
      executablePath: engine.executablePath, headless: true, args: engine.args || [],
      env: { ...process.env, ...(engine.env || {}) },
    });
  const kernels = {};
  try {
    const context = engine.cdp ? (browser.contexts()[0] || await browser.newContext()) : await browser.newContext();
    const probe = await context.newPage();
    await probe.goto(base + '/', { waitUntil: 'load' });
    const info = await probe.evaluate(() => ({ names: __tg.names, groups: __tg.groups || null, ua: navigator.userAgent }));
    await probe.close();
    const names = info.names.filter((n) => !only || only.split(',').includes(n));
    for (const name of names) {
      const page = await context.newPage();
      const errors = [];
      page.on('pageerror', (e) => errors.push(String(e.message || e)));
      try {
        await page.goto(base + '/', { waitUntil: 'load' });
        let cdp = null, before = null;
        if (!engine.cdp) { try { cdp = await context.newCDPSession(page); before = await cdp.send('Blood.getJitStats'); } catch { cdp = null; } }
        const started = Date.now();
        await page.evaluate((n) => __tg.prepare(n), name);
        // Warm-up curve: one call per round, timed inside the page. A kernel keeps no state,
        // so every call must return the first call's value, alone or in a batch.
        const curve = [];
        let checksum = null;
        for (let r = 0; r < rounds; r++) {
          const [ms, s] = await page.evaluate((n) => __tg.once(n, 1), name);
          curve.push(ms);
          if (checksum === null) checksum = s;
          else if (s !== checksum) errors.push(`call ${r + 1} returned ${s}, call 1 returned ${checksum}`);
        }
        const batchSum = (k) => { let s = 0; for (let i = 0; i < k; i++) s = (s + checksum) % 2147483647; return s; };
        const checked = async (k, what) => {
          const [ms, s] = await page.evaluate(([n, c]) => __tg.once(n, c), [name, k]);
          if (s !== batchSum(k)) errors.push(`${what} of ${k} calls returned ${s}, expected ${batchSum(k)}`);
          return ms;
        };
        // Steady state: size a batch to about TARGET_MS (two passes), then time BATCHES of them.
        let reps = 1;
        for (let pass = 0; pass < 2; pass++) {
          const ms = await checked(reps, 'sizing batch');
          reps = Math.max(1, Math.min(20000, Math.ceil(reps * TARGET_MS / Math.max(ms, 0.02))));
        }
        const batches = [];
        for (let b = 0; b < BATCHES; b++) batches.push(await checked(reps, 'timed batch') / reps);
        let jit = null;
        if (cdp) { try { jit = { before, after: await cdp.send('Blood.getJitStats') }; } catch { jit = null; } }
        kernels[name] = { first: curve[0], curve, checksum, reps, steady: median(batches), batches, wallMs: Date.now() - started, jit, errors };
      } catch (e) {
        kernels[name] = { error: String(e.message || e).split('\n')[0], errors };
      }
      await page.close().catch(() => {});
    }
    return { ua: info.ua, groups: info.groups, kernels };
  } finally {
    await browser.close().catch(() => {});
  }
}

const runs = [];
for (let rep = 0; rep < repeats; rep++) {
  const order = engines.map((_, i) => engines[(i + rep) % engines.length]);
  for (const engine of order) {
    console.error(`repeat ${rep + 1}/${repeats} ${engine.label}`);
    let r;
    try { r = await runEngine(engine); } catch (e) { r = { error: String(e.message || e).split('\n')[0] }; }
    runs.push({ rep, label: engine.label, ...r });
  }
}
server.close();

const labels = engines.map((e) => e.label);
const names = [...new Set(runs.flatMap((r) => Object.keys(r.kernels || {})))];
const groups = (runs.find((r) => r.groups) || {}).groups || { all: names };
const table = {};
for (const n of names) {
  table[n] = {};
  for (const l of labels) {
    // A repeat that threw, logged a page error or returned a wrong value is kept in `runs` and out of the timings.
    const xs = runs.filter((r) => r.label === l && r.kernels && r.kernels[n] && !r.kernels[n].error && !r.kernels[n].errors.length).map((r) => r.kernels[n]);
    table[n][l] = xs.length
      ? { steady: median(xs.map((x) => x.steady)), first: median(xs.map((x) => x.first)), checksum: [...new Set(xs.map((x) => x.checksum))], n: xs.length }
      : null;
  }
}
// Engines that disagree on a kernel's result make its timings meaningless: it fails and leaves the ratios.
const sumsOf = (n) => new Set(labels.flatMap((l) => (table[n][l] ? table[n][l].checksum : [])));
const differ = new Set(names.filter((n) => sumsOf(n).size > 1));
if (out) fs.writeFileSync(out, JSON.stringify({ engines, rounds, repeats, groups, differ: [...differ], table, runs }, null, 1));

const fmt = (x) => (x == null ? '-' : x >= 100 ? x.toFixed(0) : x >= 10 ? x.toFixed(1) : x >= 1 ? x.toFixed(2) : x.toFixed(4));
const pick = [0, 1, 2, 4, 9, 19, 39].filter((i) => i < rounds);
console.log('## Steady state, ms per kernel call (median of repeats)');
console.log('| kernel | ' + labels.join(' | ') + ' | checksums |');
console.log('|---|' + labels.map(() => '---:').join('|') + '|---|');
for (const n of names) {
  console.log(`| ${n} | ` + labels.map((l) => fmt(table[n][l] && table[n][l].steady)).join(' | ') + ` | ${differ.has(n) ? 'DIFFER ' + [...sumsOf(n)].join('/') : 'agree'} |`);
}
console.log('\n## First call, ms (median of repeats)');
console.log('| kernel | ' + labels.join(' | ') + ' |');
console.log('|---|' + labels.map(() => '---:').join('|') + '|');
for (const n of names) console.log(`| ${n} | ` + labels.map((l) => fmt(table[n][l] && table[n][l].first)).join(' | ') + ' |');
if (ref && labels.includes(ref)) {
  // One number per group and engine: geometric mean of time relative to the reference engine.
  for (const [kind, key] of [['Steady state', 'steady'], ['First call', 'first']]) {
    console.log(`\n## ${kind}: geometric mean of time relative to ${ref} (lower is better)`);
    console.log('| group | kernels | ' + labels.join(' | ') + ' |');
    console.log('|---|---:|' + labels.map(() => '---:').join('|') + '|');
    for (const [g, all] of Object.entries(groups)) {
      const members = all.filter((n) => table[n] && !differ.has(n));
      const cells = labels.map((l) => {
        const xs = members.filter((n) => table[n][l] && table[n][ref] && table[n][ref][key] > 0).map((n) => table[n][l][key] / table[n][ref][key]);
        return xs.length === members.length && xs.length ? fmt(geomean(xs)) : '-';
      });
      console.log(`| ${g} | ${members.length} | ` + cells.join(' | ') + ' |');
    }
  }
}
console.log('\n## Warm-up curves, ms per call at rounds ' + pick.map((i) => i + 1).join(', ') + ' (first repeat)');
for (const n of names) {
  for (const l of labels) {
    const r = runs.find((x) => x.rep === 0 && x.label === l && x.kernels && x.kernels[n] && !x.kernels[n].error && !x.kernels[n].errors.length);
    if (r) console.log(`${n}\t${l}\t` + pick.map((i) => fmt(r.kernels[n].curve[i])).join('\t'));
  }
}
console.log('\n## Blood native-tier counters per kernel (after minus before, first repeat)');
for (const n of names) {
  for (const l of labels) {
    const r = runs.find((x) => x.rep === 0 && x.label === l && x.kernels && x.kernels[n] && x.kernels[n].jit);
    if (!r) continue;
    const { before, after } = r.kernels[n].jit;
    const d = {};
    for (const k of Object.keys(after || {})) if (typeof after[k] === 'number') d[k] = after[k] - ((before && before[k]) || 0);
    console.log(`${n}\t${l}\t${JSON.stringify({ enabled: after && after.enabled, ...d })}`);
  }
}
const failed = runs.flatMap((r) => (r.error ? [`${r.label}: ${r.error}`] : Object.entries(r.kernels || {}).filter(([, v]) => v.error || (v.errors && v.errors.length)).map(([k, v]) => `${r.label}/${k}: ${v.error || v.errors.join('; ')}`)));
for (const n of differ) failed.push(`${n}: engines disagree, ` + labels.filter((l) => table[n][l]).map((l) => `${l}=${table[n][l].checksum.join('/')}`).join(' '));
if (failed.length) { console.log('\n## Failures'); for (const f of [...new Set(failed)]) console.log('- ' + f); process.exitCode = 1; }
