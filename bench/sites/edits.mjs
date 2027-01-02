// What style and layout cost after one small change, on the trees of recorded pages:
//   PLAYWRIGHT=/dir node bench/sites/edits.mjs --rec DIR --browser main=/path/blood-browser --browser chromium=chromium [--only css] [--n 60]
// Uses the same snapshots as geometry.mjs. Each step changes one element and reads
// the height of the page; printed are medians in microseconds, and the time to show and measure the whole body again.
import path from 'node:path';
import { args, count, browserOptions, playwright, recordings } from './lib.mjs';
import { keep, open, shut } from './replay.mjs';

const o = args(['rec', 'browser', 'only', 'n']), n = count(o.n ?? 60, 'n');
const ids = recordings(o), browsers = browserOptions(o.browser), { chromium } = playwright();

function measure(n) {
  const all = [...document.body.querySelectorAll('*')].filter(e => e.offsetParent && e.childElementCount === 0 && e.textContent.trim().length > 2 && !/^(script|style|svg|path|option|select|textarea)$/.test(e.localName));
  const pick = i => all[(i * 7919 + 13) % all.length], read = () => document.documentElement.scrollHeight, out = {};
  const median = xs => {
    if (!xs.every(Number.isFinite)) throw Error('Incomplete timing');
    xs.sort((a, b) => a - b);
    const i = xs.length >> 1;
    return xs.length % 2 ? xs[i] : (xs[i - 1] + xs[i]) / 2;
  };
  const kinds = {
    color: (e, i) => { e.style.color = i % 2 ? 'red' : 'blue'; },
    width: (e, i) => { e.style.width = 40 + i + 'px'; },
    class: (e, i) => { e.classList.toggle('x-' + i % 3); },
    text: (e, i) => { const t = document.createTreeWalker(e, 4).nextNode(); t.data = 'changed ' + i; },
    append: (e, i) => { const x = document.createElement('div'); x.textContent = 'new ' + i; e.parentNode.append(x); },
    attribute: (e, i) => { e.setAttribute('data-x', i); },
  };
  read();
  for (const k in kinds) {
    const t = [];
    for (let i = 0; i < n; i++) { const e = pick(i), a = performance.now(); for (let j = 0; j < 4; j++) { kinds[k](e, i * 4 + j); read(); } t.push((performance.now() - a) / 4); }
    out[k] = median(t) * 1000;
  }
  const t = [];
  for (let i = 0; i < 5; i++) { document.body.style.display = 'none'; read(); document.body.style.display = ''; const a = performance.now(); read(); t.push(performance.now() - a); }
  out.whole = median(t) * 1000;
  out.elements = document.querySelectorAll('*').length;
  return out;
}

async function benchmark(dir, id, [label, bin]) {
  const browser = await chromium.launch(bin === 'chromium' ? {} : { executablePath: path.resolve(bin) });
  try {
    const coverage = {};
    const page = await open(browser, dir, true, coverage);
    const r = await page.evaluate(measure, n);
    if (coverage.problem != null) throw Error('Unsupported replay: ' + coverage.problem);
    console.log(id.padEnd(10), label.padEnd(9), 'batches', n, 'whole-samples', 5, Object.entries(r).map(([k, v]) => `${k} ${v.toFixed(0)}`).join('  '));
  } catch (e) { console.log(id, label, e.message.split('\n')[0]); process.exitCode = 1; }
  finally { await shut(browser); }
}

for (const id of ids) {
  const dir = path.join(path.resolve(o.rec), id);
  await keep(chromium, dir);
  for (const browser of browsers) await benchmark(dir, id, browser);
}
