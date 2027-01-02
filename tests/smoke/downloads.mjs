// A download goes to disk as it comes, so its size doesn't matter. These files are larger than what a page may hold in
// memory (64 MiB). Each starts in another way and must be what the server sent, and those that end early leave nothing.
// usage: node tests/smoke/downloads.mjs path/to/browser [MB of the first file]. Chrome passes as well, for comparison.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import http2 from 'node:http2';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { createCipheriv, createHash } from 'node:crypto';
import { once } from 'node:events';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { createGzip } from 'node:zlib';

const MB = 1e6;
// Megabyte `i` of a file. No two are alike, so the hash tells when one is lost, doubled or in the wrong place or file.
const key = (name, i) => createHash('sha256').update(`${name} ${i}`).digest().subarray(0, 16);
const piece = (name, i) => createCipheriv('aes-128-ctr', key(name, i), Buffer.alloc(16)).update(Buffer.alloc(MB));
const hashOf = (name, count) => { const hash = createHash('sha256'); for (let i = 0; i < count; i++) hash.update(piece(name, i)); return hash.digest('hex'); };

async function until(what, test, seconds = 20) {
  for (const end = performance.now() + seconds * 1000; ; await sleep(5)) {
    const got = await test();
    if (got) return got;
    assert(performance.now() < end, `waited ${seconds} s for ${what}`);
  }
}

// What `promise` brings, unless that takes too long.
const within = (seconds, what, promise) => Promise.race([promise, sleep(seconds * 1000, null, { ref: false }).then(() => { throw new Error(`waited ${seconds} s for ${what}`); })]);

// `/NAME?mb=80` is a file, for whoever sends the page's cookie. With `link=NAME`, the page's link names it instead. With
// `broken`, the connection ends after 3 MB of it. `sent` has what went out of each.
async function serve(folder) {
  const sent = new Map();
  async function* body(name, count, pause) {
    for (let i = 0; i < count; i++) { yield piece(name, i); sent.set(name, i + 1); if (pause) await sleep(pause); }
  }
  const answer = async (request, response) => {
    const { pathname, searchParams } = new URL(request.url, 'http://localhost');
    const { mb, pause = 0, broken, gzip, chunked, link } = Object.fromEntries(searchParams), name = link ?? pathname.slice(1);
    if (!mb) return response.writeHead(200, { 'content-type': 'text/html', 'set-cookie': 'known=1' }).end('<title>start</title>');
    if (!request.headers.cookie) return response.writeHead(403).end();
    const headers = { 'content-type': 'application/octet-stream' };
    if (!link) headers['content-disposition'] = `attachment; filename="${name}"`;
    if (gzip) headers['content-encoding'] = 'gzip'; else if (!chunked) headers['content-length'] = mb * MB;
    response.writeHead(200, headers);
    const steps = [Readable.from(body(name, broken ? 3 : Number(mb), Number(pause)), { highWaterMark: 1 }), ...gzip ? [createGzip({ level: 0 })] : []];
    await pipeline(...steps, response, { end: !broken }).catch(() => {});
    if (broken) response.destroy();
  };
  const servers = [http.createServer(answer)];
  try {
    execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=localhost', '-keyout', 'key.pem', '-out', 'cert.pem'], { cwd: folder, stdio: 'pipe' });
    const [key, cert] = ['key.pem', 'cert.pem'].map((name) => fs.readFileSync(path.join(folder, name)));
    servers.push(http2.createSecureServer({ key, cert }, answer).on('sessionError', () => {}));
  } catch (error) { if (error.code !== 'ENOENT') throw error; console.log('     no openssl, so no downloads over HTTP/2'); }
  for (const server of servers) await once(server.listen(0, '127.0.0.1'), 'listening');
  const [http1, h2] = servers.map((server) => server.address().port);
  return { sent, http1: `http://127.0.0.1:${http1}`, h2: h2 && `https://127.0.0.1:${h2}`, close: () => { servers.forEach((server) => server.close()); servers[0].closeAllConnections(); } };
}

// A DevTools client that keeps what it hears of downloads, by the name of the file.
async function connect(browser) {
  // Whatever waits for the browser fails when it ends.
  const over = new Promise((_, no) => { browser.on('exit', (code, signal) => no(new Error(`the browser ended with ${code ?? signal}`))); });
  over.catch(() => {});
  const address = await within(20, 'an address', Promise.race([over, new Promise((ok) => {
    let text = '';
    browser.stderr.on('data', (data) => { text += data; const found = /DevTools listening on (ws:\S+)/.exec(text); if (found) ok(found[1]); });
  })]));
  const socket = new WebSocket(address), calls = new Map(), downloads = new Map(), names = new Map();
  await within(20, 'a connection', new Promise((ok, no) => { socket.onopen = ok; socket.onerror = () => no(new Error('no connection')); }));
  socket.onmessage = ({ data }) => {
    const { id, result, error, method, params } = JSON.parse(data);
    if (calls.has(id)) { const [ok, no] = calls.get(id); calls.delete(id); if (error) no(new Error(error.message)); else ok(result); }
    if (method === 'Browser.downloadWillBegin') { names.set(params.guid, params.suggestedFilename); downloads.set(params.suggestedFilename, { guid: params.guid, frame: params.frameId, states: [] }); }
    if (method === 'Browser.downloadProgress') downloads.get(names.get(params.guid))?.states.push(params);
  };
  let last = 0;
  const send = (method, params = {}, sessionId) => within(20, `an answer to ${method}`, Promise.race([over, new Promise((ok, no) => {
    calls.set(++last, [ok, no]);
    socket.send(JSON.stringify({ id: last, method, params, sessionId }));
  })]));
  const open = async (url) => {
    const { targetId } = await send('Target.createTarget', { url });
    const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
    const ask = async (expression) => (await send('Runtime.evaluate', { expression, returnByValue: true, userGesture: true }, sessionId)).result.value;
    await until('the page', async () => await ask('document.title') === 'start');
    return { id: targetId, ask, go: (to) => { send('Page.navigate', { url: to }, sessionId).catch(() => {}); } };
  };
  return { send, open, downloads, over, close: () => socket.close() };
}

// Megabytes of memory in the browser's processes.
function memory(pid) {
  const rows = execFileSync('ps', ['-A', '-o', 'pid=,ppid=,rss='], { encoding: 'utf8' }).trim().split('\n').map((row) => row.trim().split(/\s+/).map(Number));
  const ours = new Set([pid]);
  for (let before = 0; before !== ours.size;) { before = ours.size; for (const [id, parent] of rows) if (ours.has(parent)) ours.add(id); }
  return rows.reduce((sum, [id, , kib]) => ours.has(id) ? sum + kib * 1024 / MB : sum, 0);
}

export async function downloads(bin, check, first = 200) {
  if (process.platform === 'win32') return; // The Windows preview has no DevTools server.
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'downloads-')), files = path.join(folder, 'files');
  const left = (name) => fs.existsSync(files) ? fs.readdirSync(files).filter((file) => file.startsWith(name)) : [];
  const failed = (what, why) => check(`download: ${what}`, false, `${why}\n     The browser said: ${log.slice(-300).trim()}`);
  // Try something with the file `name`, and tell all that is known of it if that fails.
  const attempt = async (name, what, work) => {
    try { check(`download: ${what}${await work() ?? ''}`, true); } catch (e) {
      const last = client.downloads.get(name)?.states.at(-1);
      failed(what, `${e.message}\n     Last event: ${last ? `${last.state} ${last.receivedBytes}/${last.totalBytes}` : 'none'}, sent by the server: ${site.sent.get(name) ?? 0} MB, on disk: ${left(name)}`);
    }
  };
  const browser = spawn(bin, ['--headless=new', '--remote-debugging-port=0', '--ignore-certificate-errors', '--no-first-run', `--user-data-dir=${path.join(folder, 'profile')}`], { stdio: ['ignore', 'ignore', 'pipe'] });
  let site, client, log = '';
  browser.stderr.on('data', (data) => { log += data; });
  try {
    await once(browser, 'spawn');
    [site, client] = [await serve(folder), await connect(browser)];
    const allow = (behavior) => client.send('Browser.setDownloadBehavior', { behavior, downloadPath: files, eventsEnabled: true });
    const begun = (name) => until(`${name} to begin`, () => client.downloads.get(name), 6);
    const ended = async (name) => {
      const download = await begun(name);
      await Promise.race([client.over, until(`${name} to end`, () => download.states.some(({ state }) => state !== 'inProgress'), 60)]);
      return download;
    };
    const saved = async (name, mb) => {
      const { states } = await ended(name), { state, receivedBytes, totalBytes } = states.at(-1), file = path.join(files, name), hash = createHash('sha256');
      assert.equal(`${state} ${receivedBytes}/${totalBytes}`, `completed ${mb * MB}/${mb * MB}`);
      await pipeline(fs.createReadStream(file), hash);
      assert.equal(hash.digest('hex'), hashOf(name, mb), 'not what the server sent');
      assert.deepEqual(left(name), [name]);
      fs.rmSync(file);
    };
    await allow('allow');

    await attempt('first', `${first} MB`, async () => {
      const [page, other] = [await client.open(site.http1), await client.open(site.http1)];
      // Chrome is still starting processes for a while.
      let idle = 0;
      for (let now; await sleep(300), now = memory(browser.pid), now > idle + 5;) idle = now;
      let [peak, waited, done] = [idle, 0, false];
      const watch = (async () => { while (!done) { peak = Math.max(peak, memory(browser.pid)); await sleep(10); } })();
      const ask = (async () => { while (!done) { const since = performance.now(); await other.ask('1'); waited = Math.max(waited, performance.now() - since); await sleep(2); } })();
      const both = Promise.all([watch, ask]);
      both.catch(() => {});
      const since = performance.now();
      page.go(`${site.http1}/first?mb=${first}`);
      try { await ended('first'); } finally { done = true; }
      const took = performance.now() - since;
      await both;
      await saved('first', first);
      const cost = `${Math.round(peak - idle)} MB more memory than the ${Math.round(idle)} MB before`;
      assert(peak - idle < 150, `it took ${cost}`);
      return ` in ${Math.round(took)} ms, with ${cost}, while another tab waited ${Math.round(waited)} ms at most`;
    });

    const click = (href, download) => (page) => page.ask(`Object.assign(document.createElement('a'), ${JSON.stringify({ href, download })}).click()`);
    const ways = [
      ['link', 'from a link that names it', click(`${site.http1}/other?mb=80&link=link`, 'link')],
      ['gzip', 'packed with gzip', click(`${site.http1}/gzip?mb=80&gzip=1`, '')],
      ['chunked', 'without a length', (page) => page.go(`${site.http1}/chunked?mb=80&chunked=1`)],
      ['frame', 'for a frame', (page) => page.ask(`document.body.append(Object.assign(document.createElement('iframe'), { src: '/frame?mb=80' }))`)],
    ];
    if (site.h2) ways.push(['h2', 'over HTTP/2', (page) => page.go(`${site.h2}/h2?mb=80`)]);
    // All at the same time, each in a tab of its own.
    await Promise.all(ways.map(([name, way, begin]) => attempt(name, `80 MB ${way}`, async () => { await begin(await client.open(site.http1)); await saved(name, 80); })));

    const popup = (name, way, begin) => attempt(name, `80 MB ${way} that closes meanwhile`, async () => {
      const opener = await client.open(site.http1);
      const popups = async () => (await client.send('Target.getTargets')).targetInfos.filter(({ openerId }) => openerId === opener.id).map(({ targetId }) => targetId);
      await opener.ask(`popup = ${begin(`${site.http1}/${name}?mb=80&pause=10`)}; 1`);
      // Chrome itself may close a window that got nothing but a file.
      const opened = await popups(), { frame } = await begun(name);
      assert.deepEqual(opened, [frame], 'the file is not the popup\'s');
      await opener.ask('popup.close()');
      await until('the popup to close', async () => !(await popups()).length);
      assert(site.sent.get(name) < 80, 'the server had sent all of it before');
      await saved(name, 80);
    });
    await Promise.all([
      popup('opened', 'for a popup', (url) => `open('${url}')`),
      popup('inside', 'from a link in a popup', (url) => `open(); Object.assign(popup.document.createElement('a'), { href: '${url}', download: '' }).click()`),
    ]);

    const page = await client.open(site.http1);
    const early = (name, query, act = () => {}) => attempt(name, `${name}, and nothing of it is left`, async () => {
      page.go(`${site.http1}/${name}?mb=80&${query}`);
      await act(await begun(name));
      const { states } = await ended(name);
      await sleep(200);
      assert.deepEqual(states.map(({ state }) => state).filter((state) => state !== 'inProgress'), ['canceled']);
      assert.deepEqual(left(name), []);
      assert(site.sent.get(name) < 80, 'the server sent all of it');
    });
    await early('canceled', 'pause=30', async ({ guid, states }) => {
      await until('some of it', () => states.some(({ receivedBytes }) => receivedBytes > 0));
      assert.deepEqual(left('canceled'), ['canceled.crdownload']);
      await client.send('Browser.cancelDownload', { guid });
    });
    await early('broken', 'broken=1');
    await allow('deny');
    await early('denied', 'pause=5');
  } catch (e) {
    failed('start and stop', e.message);
  } finally {
    client?.close();
    if (browser.exitCode === null && browser.signalCode === null) {
      const end = once(browser, 'exit');
      browser.kill();
      await within(5, 'the browser to end', end).catch(() => { browser.kill('SIGKILL'); return end; });
    }
    site?.close();
    fs.rmSync(folder, { recursive: true, force: true, maxRetries: 5 });
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  let bad = 0;
  await downloads(path.resolve(process.argv[2]), (name, ok, why) => { console.log(ok ? 'ok  ' : 'FAIL', name, ok ? '' : why); if (!ok) bad++; }, Number(process.argv[3] ?? 200));
  process.exit(bad ? 1 : 0);
}
