// Replay recorded pages with their scripts, or substitute their still HTML.
import fs from 'node:fs';
import path from 'node:path';
import { seeded, sleep, view } from './lib.mjs';

export async function open(browser, dir, still, coverage) {
  // A relative URL in the serialized DOM resolves against the document
  // after redirects, not necessarily the address we asked Chromium for.
  const url = still ? fs.readFileSync(path.join(dir, 'still.url'), 'utf8')
    : JSON.parse(fs.readFileSync(path.join(dir, 'meta.json'))).url;
  const context = await browser.newContext(view);
  if (!still) await context.addInitScript(seeded);
  await context.routeFromHAR(path.join(dir, 'page.har'), { notFound: 'abort' });
  const page = await context.newPage(), file = path.join(dir, 'still.html');
  // Snapshot capture tolerates errors on live sites. A comparison must
  // not declare two failed setups equal, including during later edits.
  if (coverage) {
    let loaded = false;
    page.on('pageerror', e => { coverage.problem ??= e.message; });
    page.on('framenavigated', frame => {
      if (frame !== page.mainFrame()) return;
      if (loaded) coverage.problem ??= 'document navigated again';
      loaded = true;
    });
    const check = r => {
      if (['script', 'stylesheet', 'document'].includes(r.resourceType())) coverage.problem ??= 'failed resource: ' + r.url();
    };
    page.on('requestfailed', check);
    page.on('response', r => { if (r.status() >= 400) check(r.request()); });
  }
  if (still) {
    const main = new URL(url).href.split('#')[0];
    await context.route(u => u.href.split('#')[0] === main, r => {
      if (!r.request().isNavigationRequest() || r.request().frame() !== page.mainFrame()) return r.fallback();
      return r.fulfill({ contentType: 'text/html; charset=utf-8', body: fs.readFileSync(file) });
    });
  }
  const response = await page.goto(url, { waitUntil: 'load', timeout: 60000 });
  if (!response?.ok()) throw Error(`Navigation failed: ${response?.status() ?? 'no response'}`);
  await page.waitForLoadState('networkidle', { timeout: 15000 }).catch(e => { if (e.name !== 'TimeoutError') throw e; });
  await sleep(still ? 300 : 2000);
  if (coverage?.problem != null) throw Error('Unsupported replay: ' + coverage.problem);
  return page;
}

/// Requests can still be on their way through the recording.
export async function shut(browser) {
  try {
    for (const c of browser.contexts()) await c.unrouteAll({ behavior: 'ignoreErrors' });
  } finally { await browser.close(); }
}

export async function keep(chromium, dir) {
  const file = path.join(dir, 'still.html');
  const address = path.join(dir, 'still.url');
  if (fs.existsSync(file) && fs.existsSync(address)) return;
  const browser = await chromium.launch();
  try {
    const page = await open(browser, dir, false);
    const html = await page.evaluate(() => {
      for (const s of document.querySelectorAll('script')) s.remove();
      // What moves or loads by the clock would be somewhere else each time.
      for (const e of document.querySelectorAll('[loading]')) e.removeAttribute('loading');
      for (const e of document.querySelectorAll('*')) for (const a of e.getAttributeNames()) if (/^on/i.test(a)) e.removeAttribute(a);
      // What scripts put into sheets through the CSSOM isn't in the markup.
      for (const s of document.styleSheets) if (s.ownerNode?.localName === 'style') try { s.ownerNode.textContent = Array.from(s.cssRules, r => r.cssText).join('\n'); } catch {}
      document.head.append(Object.assign(document.createElement('style'), { textContent: '*, ::before, ::after { animation: none !important; transition: none !important }' }));
      return '<!doctype html>\n' + document.documentElement.getHTML({ serializableShadowRoots: true, shadowRoots: [] }).replace(/^/, '<html ' + Array.from(document.documentElement.attributes, a => `${a.name}="${a.value.replaceAll('&', '&amp;').replaceAll('"', '&quot;')}"`).join(' ') + '>');
    });
    const url = page.url();
    // Publish the URL last. A missing sidecar also upgrades old snapshots.
    fs.rmSync(address, { force: true });
    fs.writeFileSync(file, html);
    const tmp = address + '.tmp';
    try {
      fs.writeFileSync(tmp, url);
      fs.renameSync(tmp, address);
    } finally { fs.rmSync(tmp, { force: true }); }
  } finally { await shut(browser); }
}
