// Page load of recorded sites without the network, for several browsers run by turns.
//   PLAYWRIGHT=/dir node bench/sites/run.mjs --rec DIR --browser main=/path/blood-browser \
//     --browser tier=/path/blood-browser,BLOOD_JS_JIT=0 --browser chromium=chromium \
//     [--runs 5] [--only bbc,css] [--out result.json] [--profile DIR]
// Every run is a new browser that loads one page out of its recording (routeFromHAR, what is missing fails).
// Counters cover the browser and all its processes, from navigation to idle or its timeout. CDP totals depend on the build.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { shut } from './replay.mjs';
import { args, count, browserOptions, median, playwright, seeded, shell, recordings, sleep, view } from './lib.mjs';

const o = args(['rec', 'browser', 'only', 'runs', 'idle', 'out', 'profile']), runs = count(o.runs ?? 5, 'runs'), quiet = count(o.idle ?? 20000, 'idle');
if (o.profile && (o.out || o.runs)) throw Error('--profile does not produce --out or repeat --runs');
const ids = recordings(o), options = browserOptions(o.browser);
if (process.platform !== 'linux') throw Error('This benchmark requires Linux perf');
const { chromium } = playwright();
const browsers = options.map(([label, spec]) => {
  const [bin, ...env] = spec.split(',');
  if (!bin || env.some(e => !/^[\w]+=/.test(e))) throw Error('Expected BIN[,KEY=VALUE...]');
  return { label, bin: bin === 'chromium' ? shell(chromium) : path.resolve(bin),
    env: Object.fromEntries(env.map(e => [e.slice(0, e.indexOf('=')), e.slice(e.indexOf('=') + 1)])) };
});
const COUNTERS = ['instructions:u', 'cycles:u', 'instructions:k', 'cycles:k', 'task-clock'];

/// `perf` around the browser, counting only between `on` and `off`.
function counted(b, tag, record) {
  const at = path.join(tmp, tag), q = s => "'" + s.replaceAll("'", "'\\''") + "'";
  for (const f of ['ctl', 'ack']) { fs.rmSync(at + f, { force: true }); }
  execFileSync('mkfifo', [at + 'ctl', at + 'ack']);
  const how = record ? `record -q -F 1999 -e cycles:u -o ${q(record)}` : `stat -x, -e ${COUNTERS} -o ${q(at + 'out')}`;
  fs.writeFileSync(at, `#!/bin/sh\nexec perf ${how} -D -1 --control ${q(`fifo:${at}ctl,${at}ack`)} -- ${q(b.bin)} "$@"\n`, { mode: 0o755 });
  const ctl = fs.openSync(at + 'ctl', fs.constants.O_RDWR);
  let ack;
  try { ack = fs.openSync(at + 'ack', fs.constants.O_RDWR | fs.constants.O_NONBLOCK); }
  catch (e) { fs.closeSync(ctl); throw e; }
  const say = async word => {
    fs.writeSync(ctl, word + '\n');
    for (let i = 0; i < 2000; i++) {
      try { if (fs.readSync(ack, Buffer.alloc(16)) > 0) return; } catch (e) { if (e.code !== 'EAGAIN') throw e; }
      await sleep(1);
    }
    throw Error('perf does not answer');
  };
  return { bin: at, on: () => say('enable'), off: () => say('disable'),
    close() { fs.closeSync(ctl); fs.closeSync(ack); },
    read() {
      if (record) {
        if (!fs.statSync(record).size) throw Error('Empty profile: ' + record);
        return {};
      }
      const c = {};
      for (const l of fs.readFileSync(at + 'out', 'utf8').split('\n')) { const f = l.split(','); if (f.length > 3 && f[0].trim()) c[f[2]] = +f[0]; }
      for (const key of ['instructions:u', 'cycles:u', 'task-clock']) {
        if (!Number.isFinite(c[key])) throw Error('Missing perf counter: ' + key);
      }
      return { instructions: c['instructions:u'], cycles: c['cycles:u'], kernel: c['cycles:k'], cpu: c['task-clock'] };
    },
  };
}

async function load(id, b, tag, record) {
  const dir = path.join(path.resolve(o.rec), id), { url } = JSON.parse(fs.readFileSync(path.join(dir, 'meta.json')));
  const perf = counted(b, tag, record), row = {};
  let browser;
  try {
    browser = await chromium.launch({ executablePath: perf.bin, env: { ...process.env, ...b.env }, timeout: 30000 });
    const context = await browser.newContext(view);
    await context.addInitScript(seeded);
    await context.routeFromHAR(path.join(dir, 'page.har'), { notFound: 'abort' });
    const page = await context.newPage(), errors = [], failed = [];
    page.on('pageerror', e => errors.push(String(e.stack ?? e).slice(0, 400)));
    page.on('crash', () => errors.push('the page crashed'));
    page.on('requestfailed', r => failed.push(r.url().slice(0, 160)));
    const cdp = await context.newCDPSession(page);
    await cdp.send('Performance.enable');
    await page.goto('data:text/html,<p>ready');
    await perf.on();
    const start = performance.now();
    const r = await page.goto(url, { waitUntil: 'load', timeout: 60000 });
    if (!r?.ok()) throw Error(`Navigation failed: ${r?.status() ?? 'no response'}`);
    row.status = r.status(); row.load = performance.now() - start;
    try {
      await page.waitForLoadState('networkidle', { timeout: quiet });
      row.idle = performance.now() - start;
    } catch (e) {
      // Busy pages can legitimately hit the measurement limit.
      if (e.name !== 'TimeoutError') throw e;
      row.idleTimedOut = true;
    }
    await perf.off();
    const m = Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map(x => [x.name, x.value]));
    for (const k of ['ScriptDuration', 'LayoutDuration', 'RecalcStyleDuration', 'TaskDuration', 'LayoutCount', 'RecalcStyleCount', 'LayoutObjects', 'Nodes']) row[k] = m[k];
    Object.assign(row, await page.evaluate(() => ({ text: document.body?.innerText.length, elements: document.querySelectorAll('*').length })));
    Object.assign(row, { errors, failed });
  } finally {
    try { if (browser) await shut(browser); }
    finally { perf.close(); }
  }
  for (let i = 0; i < 100 && !record && !fs.existsSync(path.join(tmp, tag + 'out')); i++) await sleep(20);
  await sleep(50);
  return Object.assign(row, perf.read());
}


const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sites-'));
try {
  const results = {};
  for (const id of ids) {
    const all = results[id] = Object.fromEntries(browsers.map(b => [b.label, []]));
    if (o.profile) {
      fs.mkdirSync(o.profile, { recursive: true });
      for (const b of browsers) await load(id, b, `${id}-${b.label}`, path.join(path.resolve(o.profile), `${id}-${b.label}.data`));
      console.log(id, 'profiled');
      continue;
    }
    for (let i = -1; i < runs; i++) {
      for (let k = 0; k < browsers.length; k++) {
        const b = browsers[(k + i + browsers.length) % browsers.length], row = await load(id, b, `${id}-${b.label}-${i}`);
        // The first round fills the caches of the system.
        if (i >= 0) all[b.label].push(row);
      }
    }
    for (const b of browsers) {
      const rows = all[b.label], last = rows.at(-1);
      const at = (key, scale = 1, digits = 0) => {
        const values = rows.map(r => r[key]);
        const value = median(values);
        return value === null ? `-(${values.filter(Number.isFinite).length}/${runs})` : (value * scale).toFixed(digits);
      };
      console.log([id.padEnd(10), b.label.padEnd(9), 'runs', rows.length, 'load', at('load'), 'idle', at('idle'),
        'idle-timeouts', rows.filter(r => r.idleTimedOut).length, 'cpu', at('cpu'),
        'Ginstr', at('instructions', 1e-9, 2), 'Gcyc', at('cycles', 1e-9, 2),
        '| script', at('ScriptDuration', 1e3), 'layout', at('LayoutDuration', 1e3), 'x' + at('LayoutCount'),
        'style', at('RecalcStyleDuration', 1e3), 'x' + at('RecalcStyleCount'), 'task', at('TaskDuration', 1e3),
        '| text', at('text'), 'elements', at('elements'), 'last-run errors', last.errors.length,
        last.errors[0]?.split('\n')[0].slice(0, 120) ?? ''].join(' '));
    }
    if (o.out) fs.writeFileSync(o.out, JSON.stringify(results));
  }
} finally { fs.rmSync(tmp, { recursive: true, force: true }); }
