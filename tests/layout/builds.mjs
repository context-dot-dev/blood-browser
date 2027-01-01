// Do two builds lay out every document of a directory the same, also after edits?
//   PLAYWRIGHT=/dir/with/node_modules node tests/layout/builds.mjs /path/old /path/new ~/.cache/layout-wpt css/css-grid css/CSS2 [--edits 6] [--large-edits] [--jobs 12] [--shard 0/4]
// Loads each .html, .htm, .xht and .svg file below the directories in both builds and compares all rectangles and sizes that
// scripts can read, then again after each of a few seeded edits. Nothing may differ. No reference browser is needed.
import fs from 'node:fs';
import path from 'node:path';
import { boxes, differs, edit, largeEdits } from '../../bench/sites/boxes.mjs';
import { args, count as integer, playwright } from '../../bench/sites/lib.mjs';

const o = args(['jobs', 'edits', 'shard', 'large-edits'], true), [before, after, root, ...dirs] = o._;
if (!dirs.length) throw Error('Expected BEFORE AFTER ROOT DIR [...]');
const edits = integer(o.edits ?? 6, 'edits', 0), jobs = integer(o.jobs ?? 8, 'jobs');
const shard = o.shard ?? '0/1', [part, parts] = shard.split('/').map(Number);
if (!/^\d+\/\d+$/.test(shard) || !Number.isSafeInteger(parts) || part >= parts) throw Error('Expected --shard i/n with 0 <= i < n');
// WPT tools/wptserve/wptserve/constants.py content_types at tests/lab/wpt.json.
// handlers.guess_content_type uses octet-stream for every other extension.
const types = new Map([
  ['.json', 'application/json'],
  ['.wasm', 'application/wasm'],
  ['.xht', 'application/xhtml+xml'], ['.xhtm', 'application/xhtml+xml'], ['.xhtml', 'application/xhtml+xml'],
  ['.xml', 'application/xml'],
  ['.xpi', 'application/x-xpinstall'],
  ['.m4a', 'audio/mp4'],
  ['.mp3', 'audio/mpeg'],
  ['.oga', 'audio/ogg'],
  ['.weba', 'audio/webm'],
  ['.wav', 'audio/x-wav'],
  ['.avif', 'image/avif'],
  ['.bmp', 'image/bmp'],
  ['.gif', 'image/gif'],
  ['.jpg', 'image/jpeg'], ['.jpeg', 'image/jpeg'],
  ['.jxl', 'image/jxl'],
  ['.png', 'image/png'],
  ['.svg', 'image/svg+xml'],
  ['.manifest', 'text/cache-manifest'],
  ['.css', 'text/css'],
  ['.event_stream', 'text/event-stream'],
  ['.htm', 'text/html'], ['.html', 'text/html'],
  ['.js', 'text/javascript'], ['.mjs', 'text/javascript'],
  ['.txt', 'text/plain'], ['.md', 'text/plain'],
  ['.vtt', 'text/vtt'],
  ['.mp4', 'video/mp4'], ['.m4v', 'video/mp4'],
  ['.webm', 'video/webm'],
]);
// The WPT vendor hook registers before synchronous tests finish, and
// suppresses the results table so generated report nodes aren't edit targets.
const reporter = fs.readFileSync(new URL('../lab/wpt-report.js', import.meta.url));
const checkout = fs.realpathSync(root);
function inside(file) {
  const relative = path.relative(checkout, file);
  return relative.split(path.sep)[0] !== '..' && !path.isAbsolute(relative);
}

const files = dirs.flatMap(d => {
  const relative = path.relative(root, path.resolve(root, d));
  if (relative.split(path.sep)[0] === '..' || path.isAbsolute(relative)) throw Error('Directory outside root: ' + d);
  return fs.readdirSync(path.join(root, relative), { recursive: true }).map(f => path.join(relative, f));
}).filter(f => /\.(html?|xht|svg)$/.test(f) && !/crash|support[\\/]/.test(f) && fs.statSync(path.join(root, f)).isFile())
  .sort().filter((_, i) => i % parts === part);
if (!files.length) throw Error('No layout documents selected');
const { chromium } = playwright(), count = { documents: files.length, same: 0, differ: 0, failed: 0, unsupported: 0, unstable: 0, layouts: 0 };

const open = bin => chromium.launch({ executablePath: path.resolve(bin) });
// tools/serve/serve.py builds the product of these labels to depth two.
// HTTP(S) ports from tools/wptrunner/wptrunner/environment.py, including h2.
const labels = new Set(['www', 'www1', 'www2', 'xn--n8j6ds53lwwkrqhv28a', 'xn--lve-6lad']);
function fixtureOrigin(url) {
  if (url.origin === 'http://wpt.test') return true;
  const host = url.hostname.split('.');
  const domain = host.splice(-2).join('.');
  if (domain !== 'web-platform.test' && domain !== 'not-web-platform.test') return false;
  if (host.length > 2 || !host.every(label => labels.has(label))) return false;
  return url.protocol === 'http:' && ['', '8000', '8001', '8002', '8003'].includes(url.port) ||
    url.protocol === 'https:' && ['', '8443', '8444', '8445', '8446', '9000'].includes(url.port);
}

function documentURL(file) {
  return 'http://wpt.test/' + file.split(path.sep).map(encodeURIComponent).join('/');
}

async function comparePage(browser, file, state) {
  // Isolate requests by document, including popups and late loads.
  const p = await browser.newPage({ viewport: { width: 800, height: 600 }, serviceWorkers: 'block', offline: true });
  try {
    const context = p.context();
    let navigated = false, requested = false, harness = false;
    p.on('framenavigated', frame => {
      if (frame !== p.mainFrame()) return;
      if (navigated || frame.url() !== documentURL(file)) state.unsupported ??= 'navigation or reload';
      navigated = true;
    });
    p.on('pageerror', e => { state.unsupported ??= 'script exception: ' + e.message.split('\n')[0]; });
    p.on('requestfailed', r => {
      if (['script', 'stylesheet', 'document'].includes(r.resourceType())) state.unsupported ??= 'failed request: ' + r.url();
    });
    await context.addInitScript(() => {
      // Module dependency and parse failures need not produce a pageerror.
      addEventListener('error', e => {
        if (e.target?.localName === 'script' || e instanceof ErrorEvent) window.__layoutScriptError = true;
      }, true);
      addEventListener('unhandledrejection', () => { window.__layoutScriptError = true; });
    });
    await context.routeWebSocket('**', socket => {
      state.unsupported ??= socket.url();
      return socket.close();
    });
    await context.route('**', route => {
      const request = route.request(), raw = request.url();
      const unsupported = () => {
        state.unsupported ??= raw;
        return route.abort();
      };
      // Some builds report relative CSS image requests on the CDP pipe.
      let url;
      try {
        url = new URL(raw, documentURL(file));
        if (!URL.canParse(raw) && request.frame().url()) url = new URL(raw, request.frame().url());
      } catch { return unsupported(); }
      if (!fixtureOrigin(url)) return unsupported();
      if (request.isNavigationRequest?.() && request.frame() === p.mainFrame()) {
        if (requested || url.href !== documentURL(file)) {
          state.unsupported ??= 'navigation or reload';
          return route.abort();
        }
        requested = true;
      }
      let pathname;
      try { pathname = decodeURIComponent(url.pathname); } catch { return unsupported(); }
      const f = path.join(checkout, pathname);
      if (!inside(f)) return unsupported();
      const missing = () => {
        if (['script', 'stylesheet', 'document'].includes(request.resourceType()) || /\.(m?js|css)$/.test(f))
          state.unsupported ??= 'missing setup: ' + pathname;
        return route.fulfill({ status: 404, body: '' });
      };
      try {
        if (!fs.existsSync(f)) return missing();
        if (!inside(fs.realpathSync(f))) return unsupported();
        if (!fs.statSync(f).isFile()) return missing();
        if (pathname === '/resources/testharnessreport.js' && request.frame() === p.mainFrame()) {
          harness = true;
          return route.fulfill({ contentType: 'text/javascript', body: reporter });
        }
        return route.fulfill({ contentType: types.get(path.extname(f)) ?? 'application/octet-stream', body: fs.readFileSync(f) });
      } catch (error) {
        state.error ??= error;
        return route.abort();
      }
    });
    p.on('dialog', d => d.dismiss().catch(() => {}));
    return await trace(p, file, state, () => harness);
  } catch (e) {
    if (!e.message.includes('Unsupported geometry:')) throw e;
    state.unsupported ??= e.message.split('Unsupported geometry:')[1].split('\n')[0].trim();
    return [];
  } finally { await p.close(); }
}

async function trace(p, f, state, hasHarness) {
  const out = [];
  const response = await p.goto(documentURL(f), { waitUntil: 'load', timeout: 8000 });
  if (!response?.ok()) throw Error('Cannot load ' + f);
  if (state.unsupported) return [];
  // A test's own script may still be changing things: it has to come to rest in both.
  const waiting = await p.evaluate(async () => {
    const frames = () => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
    await frames(); document.body?.offsetHeight; await document.fonts?.ready; await frames();
    const root = document.documentElement;
    if (!root.classList.contains('reftest-wait')) return false;
    root.dispatchEvent(new Event('TestRendered', { bubbles: true }));
    return true;
  });
  // Some reftests deliberately mutate several frames after load.
  if (waiting) {
    state.rendered = true;
    try {
      await p.waitForFunction(() => !document.documentElement.classList.contains('reftest-wait'), null, { timeout: 2000 });
    } catch (e) {
      if (e.name !== 'TimeoutError') throw e;
      state.unsupported ??= 'reftest-wait did not clear';
      return [];
    }
  }
  // Four paint frames do not imply that async_test or promise_test
  // has finished mutating the document. Never edit a pending harness.
  const harness = hasHarness();
  if (harness) {
    try {
      await p.waitForFunction(() => self.__bbResult != null, null, { timeout: 5000 });
    } catch (e) {
      if (e.name !== 'TimeoutError') throw e;
      state.unsupported ??= 'testharness did not finish';
      return [];
    }
    if (await p.evaluate(() => self.__bbResult.status !== 0)) {
      state.unsupported ??= 'testharness error or timeout';
      return [];
    }
  }
  const still = await p.evaluateHandle(async rendered => {
    if (rendered) {
      await document.fonts?.ready;
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    }
    // Whatever moves by the clock is somewhere else in each of them.
    for (const a of document.getAnimations()) a.cancel();
    const still = document.createElementNS('http://www.w3.org/1999/xhtml', 'style');
    still.textContent = '*, ::before, ::after { animation: none !important; transition: none !important }';
    (document.head ?? document.documentElement).append(still);
    // A standalone SVG has no head or body. Pass the exact node back
    // when it is inside the edit root, without adding a marker to the DOM.
    return (document.body ?? document.documentElement).contains(still) ? still : null;
  }, waiting || harness);
  try {
    async function sample(step) {
      const rows = JSON.parse(await p.evaluate(boxes));
      if (!rows.length) throw Error('Empty geometry');
      if (process.env.LAYOUT_TRACE_COVERAGE && rows.some(row => row[0] === '#document')) state.child = true;
      out.push([step, rows]);
    }
    await sample('load');
    const steps = await p.evaluate(style => {
      const root = document.body ?? document.documentElement;
      if (!style) return !!root.querySelector('*');
      return Array.from(root.querySelectorAll('*')).some(e => e !== style && !e.contains(style));
    }, still) ? edits : 0;
    for (let i = 0; i < steps && !state.unsupported; i++) {
      const what = await p.evaluate(edit, { index: i, still });
      await sample(`edit ${i}: ${what}`);
    }
    if (o['large-edits'] && !state.unsupported) {
      const change = await p.evaluateHandle(largeEdits, still);
      try {
        for (const step of ['remove', 'replace', 'restore']) {
          await change.evaluate((apply, action) => apply(action), step);
          await sample('large ' + step);
        }
      } finally { await change.dispose(); }
    }
    return out;
  } finally { await still.dispose(); }
}

async function worker() {
  const browsers = [];
  async function close() {
    const results = await Promise.allSettled(browsers.splice(0).map(b => b.close()));
    for (const result of results) if (result.status === 'rejected') throw result.reason;
  }
  try {
    browsers.push(await open(before));
    browsers.push(await open(after));
    for (let f; (f = files.shift());) {
      for (let attempt = 0; attempt < 2; attempt++) {
        const state = {};
        const r = await Promise.allSettled(browsers.map(b => comparePage(b, f, state)));
        if (state.child) console.error('child', f);
        if (state.rendered && process.env.LAYOUT_TRACE_COVERAGE) console.error('rendered', f);
        if (state.error) throw state.error;
        if (state.unsupported !== undefined) {
          count.unsupported++;
          console.error(f, 'unsupported:', state.unsupported);
          break;
        }
        if (r.some(x => x.status === 'rejected')) {
          if (browsers.some(b => !b.isConnected())) throw Error('Browser disconnected while comparing ' + f);
          if (r[0].status !== r[1].status) count.differ++;
          else count.failed++;
          console.error(f, 'before', r[0].reason?.message.split('\n')[0] ?? 'fine', '| after', r[1].reason?.message.split('\n')[0] ?? 'fine');
          break;
        }
        const d = differs(r[0].value, r[1].value);
        if (d && !attempt) continue;
        if (attempt && !d) { count.unstable++; console.error(f, 'unstable'); break; }
        count.layouts += r[0].value.length;
        if (d) { count.differ++; console.log(f, d); } else count.same++;
        break;
      }
    }
  } finally { await close(); }
}

const workers = await Promise.allSettled(Array.from({ length: Math.min(jobs, files.length) }, worker));
for (const result of workers) if (result.status === 'rejected') throw result.reason;
console.log(JSON.stringify(count));
process.exitCode = count.differ || count.failed || count.unsupported ? 1 : 0;
