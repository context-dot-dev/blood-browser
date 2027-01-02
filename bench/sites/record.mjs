// Records the pages of sites.json once with Playwright's Chromium:
//   PLAYWRIGHT=/dir/with/node_modules node bench/sites/record.mjs --out /outside/the/repository [--only bbc,css]
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { args, here, playwright, seeded, selection, sites, sleep, view } from './lib.mjs';

const checkout = fs.realpathSync(path.resolve(here, '../..'));

function outsideCheckout(dir) {
  // Check both the spelling and the real parent of a not-yet-created path.
  function check(candidate) {
    const rel = path.relative(checkout, candidate);
    if (!path.isAbsolute(rel) && rel.split(path.sep)[0] !== '..')
      throw Error('Recording destination must be outside the repository');
  }
  let parent = path.resolve(dir);
  check(parent);
  const suffix = [];
  while (!fs.existsSync(parent)) {
    if (path.dirname(parent) === parent) throw Error('Cannot resolve recording destination');
    suffix.unshift(path.basename(parent));
    parent = path.dirname(parent);
  }
  check(path.join(fs.realpathSync(parent), ...suffix));
}

async function capture(browser, dir, url) {
  const c = await browser.newContext({ ...view, recordHar: { path: path.join(dir, 'page.har'), content: 'attach', mode: 'full' } });
  try {
    await c.addInitScript(seeded);
    const p = await c.newPage();
    const r = await p.goto(url, { waitUntil: 'load', timeout: 60000 });
    if (!r?.ok()) throw Error(`Navigation failed: ${r?.status() ?? 'no response'}`);
    await p.waitForLoadState('networkidle', { timeout: 15000 }).catch(e => { if (e.name !== 'TimeoutError') throw e; });
    await sleep(2000);
    const seen = await p.evaluate(() => ({ title: document.title, text: document.body.innerText.length, elements: document.querySelectorAll('*').length }));
    await p.screenshot({ path: path.join(dir, 'recorded.png') });
    return { status: r.status(), ...seen };
  } finally { await c.close(); } // Flush the HAR before reading it.
}

export async function record(browser, dir, id, { url, follow }) {
  outsideCheckout(dir);
  if (follow) {
    // The address of a page that changes every day is found first, and isn't part of the recording.
    const c = await browser.newContext(view);
    try {
      const p = await c.newPage();
      const response = await p.goto(url, { waitUntil: 'domcontentloaded' });
      if (!response?.ok()) throw Error('Could not load the page linking to the recording');
      url = await p.locator(follow).first().evaluate(a => a.href);
    } finally { await c.close(); }
  }
  fs.mkdirSync(path.dirname(dir), { recursive: true });
  const next = fs.mkdtempSync(dir + '.new-'), old = next + '.old';
  try {
    const seen = await capture(browser, next, url);
    const har = JSON.parse(fs.readFileSync(path.join(next, 'page.har')));
    const meta = { id, url, requests: har.log.entries.length, ...seen };
    fs.writeFileSync(path.join(next, 'meta.json'), JSON.stringify(meta, null, 1));
    // A rename cannot replace a nonempty directory. Keep the old recording
    // beside the new one until the latter has taken its place.
    const replace = fs.existsSync(dir);
    if (replace) fs.renameSync(dir, old);
    try { fs.renameSync(next, dir); }
    catch (e) {
      if (replace) fs.renameSync(old, dir);
      throw e;
    }
    if (replace) fs.rmSync(old, { recursive: true });
    return meta;
  } finally { fs.rmSync(next, { recursive: true, force: true }); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const o = args(['out', 'only']);
  if (typeof o.out !== 'string' || !o.out) throw Error('--out DIR, outside the repository');
  const queue = selection(o.only, Object.keys(sites));
  for (const id of queue) if (!Object.hasOwn(sites, id)) throw Error('Unknown site: ' + id);
  outsideCheckout(o.out);
  const browser = await playwright().chromium.launch();
  try {
    await Promise.all(Array.from({ length: 4 }, async () => {
      for (let id; (id = queue.shift());) {
        try { console.log(JSON.stringify(await record(browser, path.join(path.resolve(o.out), id), id, sites[id]))); }
        catch (e) { console.log(id, 'not recorded:', e.message.split('\n')[0]); process.exitCode = 1; }
      }
    }));
  } finally { await browser.close(); }
}
