#!/usr/bin/env node
// End-to-end check of the built program: a page over HTTP (through a redirect, with a stylesheet and
// an image) and the same page from disk, as Markdown, HTML and a screenshot. With --js, also a page
// whose content exists only after its script has run.
// usage: node tests/smoke/smoke.mjs path/to/blood-browser [--js]
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { execFileSync, spawn } from 'node:child_process';
import { decode } from '../lab/png.mjs';
import { depth } from './depth.mjs';
import { workerCleanup } from './worker-cleanup.mjs';
import { registers } from './registers.mjs';

// Loopback fixtures must never go through a developer's proxy.
for (const key of Object.keys(process.env)) if (/^(https?|all|no)_proxy$|^REQUEST_METHOD$/i.test(key)) delete process.env[key];

const bin = path.resolve(process.argv[2] ?? 'out/blood-browser');
const PAGE = `<!doctype html><html><head><meta charset=utf-8><title>Smoke</title><link rel=stylesheet href="s/style.css"></head>
<body><h1>Hello, smoke</h1><p>One <b>bold</b> word and <a href="next?a=1">a link</a>.</p>
<p class="gone">You should not see this</p><div id="box"></div><ul><li>first</li><li>second</li></ul></body></html>`;
const CSS = `body{margin:0;font:16px Arial;background:#fff}h1{margin:10px;font-size:32px;color:#000}
.gone{display:none}#box{position:absolute;left:300px;top:200px;width:100px;height:50px;background:rgb(12,120,240)}`;
const JS = `<!doctype html><title>Before</title><div id=app>loading</div><script>
const items = [3, 1, 2].sort().map(n => \`<li>item \${n * 2}</li>\`);
document.title = 'After';
Promise.resolve().then(() => { document.getElementById('app').innerHTML = '<h2>Scripted</h2><ul>' + items.join('') + '</ul>'; });
setTimeout(() => { document.body.appendChild(document.createElement('p')).textContent = 'from a timer'; }, 20);
</script>`;

// Styles that a preload's load event applies: they don't delay load, but a picture without them is wrong.
const HANDLER = `onload="this.onload=null;this.rel='stylesheet'"`, LATE = [
  `<!doctype html><link rel=preload as=style href=/slow.css ${HANDLER}><p>x`,
  `<!doctype html><link rel=preload as=style href=/slow.css><link rel=preload as=style href=/slow.css ${HANDLER}><p>x`,
  `<!doctype html><script>onload=()=>{const l=document.createElement('link');l.rel='preload';l.as='style';l.href='/slow.css';l.onload=()=>{l.rel='stylesheet'};document.head.append(l)}</script><p>x`];
// Scripts in UTF-8 on a page that isn't, and a script that an observer switches off before it runs.
const KINDS = Buffer.from(`<!doctype html><meta charset=windows-1250><script src=/u.js?1 charset=utf-8></script><script src=/u.js?2></script><script src=/u.js?3 charset=nonsense></script>
<script>new MutationObserver((l) => l.forEach((m) => m.addedNodes.forEach((n) => { if (n.id === 'off') n.type = 'text/later'; }))).observe(document, { childList: true, subtree: true })</script>
<script id=off>r.push('ran')</script><script>r.push('end')</script>`, 'latin1');
let emptyLocationRequests = 0;
const redirectRequests = [];
// Pages that start a download by themselves, or when their link is clicked.
const THANKS = { script: `<script>location.href='/file'</script>`, refresh: `<meta http-equiv=refresh content='0;url=/file'>`, type: `<script>location='/zip'</script>`,
  empty: `<script>location='/empty'</script>`, form: `<form method=post action=/file></form><script>document.forms[0].submit()</script>`,
  bare: `<form method=post action=/destination></form>`,
  submit: `<form method=post action=/file><input name=q value=1></form>`,
  popup: `<script>var w = open('/file'); w.marker = 7</script>`,
  both: `<iframe src=/file hidden></iframe><script>onload = () => location.href = '/zip'</script>`,
  unload: `<a href=/destination>Go</a><script>addEventListener('unload', () => { void document.cookie; })</script>`,
  repeat: `<a id=file href=/file>Download</a><a id=empty href=/empty>Empty</a><a id=go href=/destination>Go</a>`,
  link: `<a href=/file>Get it</a>`, away: `<script>location='/dir/page.html'</script>` };
const server = http.createServer((req, res) => {
  const send = (code, type, body, more = {}) => { res.writeHead(code, { 'content-type': type, ...more }); res.end(body); };
  if (req.url === `${base}/route`) send(200, 'text/html', '<p>proxy</p>');
  else if (req.url === '/route') send(200, 'text/html', '<p>direct</p>');
  else if (req.url === '/start') send(302, 'text/plain', '', { location: '/dir/page.html' });
  else if (req.url === '/dir/page.html') send(200, 'text/html; charset=utf-8', PAGE);
  else if (req.url === '/dir/s/style.css') send(200, 'text/css', CSS);
  else if (req.url === '/js') send(200, 'text/html', JS);
  else if (req.url === '/empty-location') {
    emptyLocationRequests++;
    send(302, 'text/plain', 'body', { location: '', 'cache-control': 'max-age=3600', 'content-length': 4 });
  }
  else if (req.url === '/changing-location') {
    redirectRequests.push({ etag: req.headers['if-none-match'], cache: req.headers['cache-control'] });
    if (redirectRequests.length === 2) send(304, 'text/plain', '', { location: '' });
    else send(302, 'text/plain', 'body', {
      location: redirectRequests.length === 1 ? '/route' : '',
      etag: '"v1"', 'cache-control': 'max-age=3600', 'content-length': 4,
    });
  }
  else if (req.url === '/text') send(200, 'text/markdown', 'word '.repeat(600), { 'content-security-policy': "default-src 'none'" });
  else if (req.url === '/kinds') send(200, 'text/html', KINDS);
  else if (req.url.startsWith('/u.js')) send(200, 'text/javascript', 'window.r=(window.r||[]).concat("\u0161".length)');
  else if (req.url.startsWith('/hints/')) {
    const [, , rel, count, missing] = req.url.split('/');
    const links = Array.from({ length: Number(count) }, (_, i) =>
      `<link id="l${i}" rel="${rel}" as="script" fetchpriority="${i % 2 ? 'high' : 'low'}" href="/hint/${missing && i === 48 ? 'missing' : i}.js">`).join('');
    send(200, 'text/html', `<!doctype html><script>
      window.events = [];
      for (const type of ['load', 'error']) document.addEventListener(type, e => {
        if (e.target.rel) events.push(e.target.id + ':' + type);
      }, true);
    </script>${links}`);
  }
  else if (req.url.startsWith('/hint/')) send(req.url === '/hint/missing.js' ? 404 : 200, 'text/javascript', 'export {}');
  else if (req.url.startsWith('/late')) send(200, 'text/html', LATE[req.url.slice(5)]);
  else if (req.url === '/hung') send(200, 'text/html', `<!doctype html><script src=/never.js></script><h1>Content</h1><script>document.body.append('ran')</script><p>end</p>`);
  else if (req.url === '/never.js') setTimeout(() => send(200, 'text/javascript', ''), 15000).unref();
  else if (req.url === '/slow.css') setTimeout(() => send(200, 'text/css', 'body{background:rgb(1,2,3)}'), 400);
  else if (req.url === '/moved') send(302, 'text/plain', '', { location: '/nowhere' });
  else if (req.url === '/destination') send(200, 'text/html', '<!doctype html><h1>Destination</h1>');
  else if (req.url.startsWith('/thanks')) send(200, 'text/html', `<!doctype html><h1>Thank you</h1>${THANKS[req.url.slice(7)]}`);
  else if (req.url === '/file') send(200, 'application/zip', 'PK', { 'content-disposition': 'attachment; filename=tool.zip' });
  else if (req.url === '/zip') send(200, 'application/zip', 'PK');
  else if (req.url === '/empty') { res.writeHead(204); res.end(); }
  else send(404, 'text/plain', 'no');
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'smoke-'));
fs.mkdirSync(path.join(dir, 's'));
fs.writeFileSync(path.join(dir, 'page.html'), PAGE);
fs.writeFileSync(path.join(dir, 's/style.css'), CSS);

const run = (...args) => runWith({}, ...args);
const runWith = (env, ...args) => new Promise((resolve) => {
  const p = spawn(bin, args, { timeout: 20000, env: { ...process.env, ...env } }), out = [], err = [];
  p.stdout.on('data', (d) => out.push(d)); p.stderr.on('data', (d) => err.push(d));
  p.on('close', (code, signal) => resolve({ code, signal, out: Buffer.concat(out), err: Buffer.concat(err).toString() }));
});
let pass = 0, fail = 0;
const check = (name, ok, detail = '') => { ok ? pass++ : fail++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : `  ${String(detail).slice(0, 600)}`}`); };

// A proxy gets an absolute request target, an origin gets just the path.
for (const [label, env, flags, expected] of [
  ['bare URL', { http_proxy: base }, [], 'proxy'],
  ['uppercase', { HTTP_PROXY: base }, [], 'proxy'],
  ['invalid unused scheme', { HTTPS_PROXY: 'invalid://unused' }, [], 'direct'],
  ['invalid bypassed', { http_proxy: 'invalid://unused' }, ['--no-proxy', '*'], 'direct'],
  ['matching port', { http_proxy: base, NO_PROXY: new URL(base).host }, [], 'direct'],
  ['other port', { http_proxy: base, NO_PROXY: '127.0.0.1:1' }, [], 'proxy'],
  ['scheme isolation', { HTTPS_PROXY: base }, [], 'direct'],
  ['fallback', { ALL_PROXY: base }, [], 'proxy'],
  ['bypass', { http_proxy: base, NO_PROXY: '127.0.0.1' }, [], 'direct'],
  ['flag bypass', { http_proxy: base }, ['--no-proxy', '*'], 'direct'],
  ['explicit', { http_proxy: 'invalid://unused' }, ['--proxy', base], 'proxy'],
  ['CGI', { REQUEST_METHOD: 'GET', HTTP_PROXY: base }, [], 'direct'],
]) {
  const r = await runWith(env, 'markdown', ...flags, `${base}/route`);
  check(`CLI proxy: ${label}`, r.code === 0 && r.out.toString().trim() === expected, r.err || r.out);
}

const brokenProxy = { ALL_PROXY: 'invalid://private-marker' };
const localProxy = await runWith(brokenProxy, 'text', 'data:text/plain,local');
check('CLI proxy: data needs no route', localProxy.code === 0 && localProxy.out.toString().trim() === 'local', localProxy.err);
const broken = await runWith(brokenProxy, 'markdown', `${base}/route`);
check('CLI proxy: selected route fails without echoing the setting',
  broken.code === 4 && broken.err.includes('proxy_failed') && !broken.err.includes('private-marker'));

const capture = path.join(dir, 'proxy.pdf');
const routes = [];
const record = req => routes.push(req.url);
server.on('request', record);
for (const [label, flags, expected] of [
  ['implicit loopback', [], '/route'],
  ['inherited', ['--proxy-bypass-list=<-loopback>'], `${base}/route`],
  ['disabled', ['--proxy-bypass-list=<-loopback>', '--no-proxy-server'], '/route'],
]) {
  routes.length = 0;
  fs.rmSync(capture, { force: true });
  const r = await runWith({ http_proxy: base }, '--headless', ...flags, `--print-to-pdf=${capture}`, `${base}/route`);
  check(`Chrome PDF proxy: ${label}`, r.code === 0 && fs.existsSync(capture) &&
    fs.readFileSync(capture).subarray(0, 5).toString() === '%PDF-' && routes[0] === expected, r.err || routes);
}
server.off('request', record);

// Exercise the real batch loop. Only result 2 points at a directory.
fs.mkdirSync(path.join(dir, 'result-2.txt'));
const mixed = await run('text', '-j', '2', '--selector', 'b', '-o', path.join(dir, 'result-{n}.txt'),
  'data:text/html,<p>A', 'data:text/html,<b>B', 'data:text/html,<b>C');
const last = path.join(dir, 'result-3.txt');
check('batch: retain the page error and continue after a write error',
  mixed.code === 6 && mixed.err.includes('no_such_element') && mixed.err.includes('result-2.txt') &&
  fs.existsSync(last) && fs.readFileSync(last, 'utf8').trim() === 'C', mixed.err);

async function page(kind, url, linkBase) {
  const md = await run('markdown', url), t = md.out.toString();
  check(`${kind}: markdown exits 0`, md.code === 0, md.err || md.signal);
  check(`${kind}: heading`, /^# Hello, smoke$/m.test(t), t);
  check(`${kind}: emphasis and absolute link`, t.includes(`One **bold** word and [a link](${linkBase}next?a=1).`), t);
  check(`${kind}: hidden text left out`, md.code === 0 && !t.includes('should not see'), t);
  check(`${kind}: list`, /^[-*] first\n[-*] second/m.test(t), t);
  const html = await run('html', url);
  check(`${kind}: html`, html.code === 0 && html.out.toString().includes('<div id="box"></div>'), html.err);
  const shot = await run('screenshot', url, '--viewport', '640x480');
  check(`${kind}: screenshot exits 0`, shot.code === 0, shot.err || shot.signal);
  try {
    const img = decode(shot.out), at = (x, y) => [...img.data.subarray((y * img.w + x) * 4, (y * img.w + x) * 4 + 4)].join();
    check(`${kind}: size`, img.w === 640 && img.h === 480, `${img.w}x${img.h}`);
    check(`${kind}: box inside`, at(300, 200) === '12,120,240,255' && at(399, 249) === '12,120,240,255', `${at(300, 200)} ${at(399, 249)}`);
    check(`${kind}: box edges`, at(299, 225) === '255,255,255,255' && at(400, 225) === '255,255,255,255' && at(350, 250) === '255,255,255,255');
    let dark = 0;
    for (let y = 10; y < 47; y++) for (let x = 10; x < 250; x++) if (img.data[(y * img.w + x) * 4] < 64) dark++;
    check(`${kind}: heading has ink`, dark > 400 && dark < 4000, dark);
  } catch (e) { check(`${kind}: PNG decodes`, false, e); }
}
const file = pathToFileURL(path.join(dir, 'page.html'));
await Promise.all([page('http', `${base}/start`, `${base}/dir/`), page('file', file.href, new URL('.', file).href)]);
const fixture = `<!doctype html><title>A &amp; B</title><meta name=description content=Example>
  <nav><a href="/other">skip</a></nav><main><h1>Story</h1>
  <p>This is a complete sentence in the first paragraph of the article. It has a <a href="/go">destination</a>.</p>
  <p>More details belong here. Here is another sentence, followed by some tabular data.</p>
  <table><tr><th>Item<th>Cost<tr><td>Book<td>12</table></main>`;
for (const [command, options, ok] of [
  ['text', [], s => s.includes('destination.') && !s.includes('<a')],
  ['links', ['--selector','main'], s => JSON.parse(s).length === 1 && JSON.parse(s)[0].url === base+'/go'],
  ['metadata', [], s => JSON.parse(s).title === 'A & B' && JSON.parse(s).description === 'Example'],
  ['extract', ['--selector','main','--spec','{"label":"a","cost":{"selector":"td:last-child","type":"number"}}'],
    s => JSON.parse(s).label === 'destination' && JSON.parse(s).cost === 12],
  ['tables', [], s => JSON.stringify(JSON.parse(s)) === '[[["Item","Cost"],["Book","12"]]]'],
  ['tables', ['--format','csv'], s => s.trim() === 'Item,Cost\r\nBook,12'],
  ['markdown', ['--main-only'], s => s.includes('# Story') && !s.includes('skip')],
  ['text', ['--selector','h1'], s => s.trim() === 'Story'],
  ['markdown', ['--selector','h1'], s => s.trim() === '# Story'],
]) {
  const r = await run(command, base, '--html', fixture, ...options);
  let good = false;
  try { good = r.code === 0 && ok(r.out.toString()); } catch {}
  check([command,...options].join(' '), good, r.err || r.out);
}
const pdf = path.join(dir, 'chrome.pdf'), agents = [];
server.on('request', (req) => agents.push(req.headers['user-agent']));
const chrome = ['--headless', '--user-agent=Smoke/1', '--proxy-server=http://127.0.0.1:1', `--print-to-pdf=${pdf}`, `${base}/dir/page.html`];
const proxied = await run('--proxy-bypass-list=<-loopback>', ...chrome), leaked = agents.length || fs.existsSync(pdf);
const direct = await run(...chrome);
check("Chrome's PDF command line keeps its network flags", proxied.code === 4 && !leaked && direct.code === 0 && fs.existsSync(pdf) && agents[0] === 'Smoke/1', `${proxied.code} ${direct.code} ${agents} ${proxied.err} ${direct.err}`);
const missing = await run('markdown', `${base}/nowhere`), refused = await run('markdown', 'http://127.0.0.1:1/');
check('a 404 page still renders', missing.code === 0 && /^no$/m.test(missing.out.toString()), missing.out + missing.err);
check('a 404 page is reported on stderr', missing.err.trim() === 'blood-browser: page 1: the site answered 404', missing.err);
const kept = path.join(dir, 'page-{n}.txt'), first = path.join(dir, 'page-1.txt'), second = path.join(dir, 'page-2.txt');
const strict = await run('text', '--fail', `${base}/moved`), moved = await run('text', '--fail', `${base}/start`), local = await run('text', '--fail', 'data:text/plain,local');
check('--fail: a redirect to a 404 page fails', strict.code === 4 && strict.out.length === 0 && strict.err.startsWith('blood-browser: page 1: http_status: the site answered 404'), `${strict.code} ${strict.out} ${strict.err}`);
check('--fail: a redirect to a good page and a data: URL pass', moved.code === 0 && !moved.err && local.code === 0 && !local.err, moved.err + local.err);
const several = await run('text', '--fail', '-o', kept, `${base}/start`, `${base}/nowhere`);
check('--fail: only the good page of a batch is saved', several.code === 4 && fs.existsSync(first) && !fs.existsSync(second) && several.err.includes('page 2: http_status:'), `${several.code} ${several.err}`);
const jar = path.join(dir, 'jar.json'), denied = await run('text', '--fail', '--cookie-jar', jar, `${base}/nowhere`);
check('--fail: the cookie jar is left alone', denied.code === 4 && !fs.existsSync(jar), `${denied.code} ${denied.err}`);
const lines = await run('text', '--fail', `${base}/nowhere`, `${base}/start`), rows = lines.out.toString().trim().split('\n');
check('--fail: JSON Lines hold an error for the bad page', lines.code === 4 && rows.length === 2 && rows[0].includes('"code":"http_status"') && rows[1].includes('"status":200'), lines.out);
check('a refused connection is an error', refused.code > 0 && refused.err.length > 0, refused.code);
if (process.argv.includes('--js')) {
  const t = (await run('markdown', `${base}/js`)).out.toString();
  check('js: innerHTML from a promise', /^## Scripted$/m.test(t) && t.includes('item 2') && !t.includes('loading'), t);
  check('js: timer before networkidle', (await run('markdown', `${base}/js`, '--wait-until', 'networkidle')).out.toString().includes('from a timer'));
  // Check each link, not just the total: a failed request beyond the old cap must fire error.
  for (const rel of ['modulepreload', 'preload']) {
    for (const [count, missing] of [[48, false], [49, false], [60, false], [60, true]]) {
      const url = `${base}/hints/${rel}/${count}${missing ? '/missing' : ''}`;
      const expected = Array.from({ length: count }, (_, i) => `l${i}:${missing && i === 48 ? 'error' : 'load'}`).sort().join();
      const r = await run('eval', url, '--script', `new Promise(resolve => {
        let tries = 0;
        function read() {
          if (events.length >= ${count} || ++tries >= 100) resolve(events.sort().join());
          else setTimeout(read, 20);
        }
        read();
      })`);
      check(`js: ${count} ${rel} events${missing ? ' including 404' : ''}`, r.out.toString().trim() === JSON.stringify(expected), r.out + r.err);
    }
  }
  const v = await run('eval', `${base}/js`, '--script', 'document.title + document.querySelectorAll("li").length');
  check('js: eval', v.out.toString().trim() === '"After3"', v.out + v.err);
  const cached = await run('text', base, '--json', '--html', `<p>loading</p><script>
    async function read() {
      const r = await fetch('/empty-location');
      let timer;
      const timeout = new Promise(resolve => { timer = setTimeout(() => resolve('stalled'), 1500); });
      try { return await Promise.race([r.text(), timeout]); }
      finally { clearTimeout(timer); }
    }
    (async () => {
      document.querySelector('p').textContent = JSON.stringify([await read(), await read()]);
    })();
  </script>`);
  const cachedResult = cached.code === 0 && JSON.parse(cached.out);
  check('js: a cached 302 with empty Location finishes both fetch bodies',
    cachedResult && cachedResult.content.trim() === '["body","body"]' && emptyLocationRequests === 1 &&
    !cachedResult.notes.some(note => /requests? pending/.test(note)), `${emptyLocationRequests} requests, ${cached.out}${cached.err}`);
  const changed = await run('text', base, '--html', `<p>loading</p><script>
    async function read(cache) { return (await fetch('/changing-location', { cache })).text(); }
    (async () => {
      document.querySelector('p').textContent = [
        await read('default'), await read('no-cache'), await read('default')
      ].join('|');
    })();
  </script>`);
  check('js: a 304 clearing Location triggers one unconditional retry and caches the new body',
    changed.code === 0 && changed.out.toString().trim() === '<p>direct</p>|body|body' &&
    redirectRequests.length === 3 && redirectRequests[0].etag === undefined &&
    redirectRequests[1].etag === '"v1"' && redirectRequests[2].etag === undefined &&
    redirectRequests[2].cache === 'max-age=0',
    `${JSON.stringify(redirectRequests)} ${changed.out}${changed.err}`);
  const display = await run('eval', '--html',
    '<select><button><selectedcontent></selectedcontent></button><option>A<option>B</select>', '--script', `
    const s = document.querySelector('select');
    s.value = 'B';
    const copy = s.cloneNode(true);
    const live = [s.value, s.querySelector('selectedcontent').textContent];
    s.value = 'A';
    s.options[0].textContent = 'Updated';
    const edited = s.cloneNode(true);
    [live, edited.value, edited.querySelector('selectedcontent').textContent,
     copy.value, copy.querySelector('selectedcontent').textContent]
  `);
  check('js: cloned selectedcontent reflects the default, not the live choice',
    display.out.toString().trim() === '[["B","B"],"Updated","Updated","A","A"]', display.out + display.err);
  const labels = await run('eval', '--html',
    '<select><button><selectedcontent></selectedcontent></button><option><x-label>A</x-label><option>B</select>', '--script', `
    const s = document.querySelector('select'), made = [];
    customElements.define('x-label', class extends HTMLElement {
      constructor() { super(); made.push(this); }
    });
    function checkClone() {
      made.length = 0;
      const copy = s.cloneNode(true), display = copy.querySelector('selectedcontent').firstChild;
      return [display.textContent, made.includes(display), made.length];
    }
    const current = checkClone();
    s.value = 'B';
    const changed = checkClone();
    const other = document.implementation.createHTMLDocument('');
    const label = other.importNode(s, true).querySelector('selectedcontent').firstChild;
    [current, changed, label.ownerDocument === other, label.firstChild.ownerDocument === other]
  `);
  check('js: cloned displays upgrade the returned labels and respect the import document',
    labels.out.toString().trim() === '[["A",true,2],["A",true,2],true,true]', labels.out + labels.err);
  const defaults = await run('eval', '--html', '<form><select><option>A<option>B</select></form>', '--script', `
    const s = document.querySelector('select');
    s.value = 'B';
    const copy = s.cloneNode(true);
    const original = s.value;
    s.selectedIndex = -1;
    const fallback = s.cloneNode(true).value;
    const b = s.options[1];
    b.defaultSelected = true;
    s.value = 'A';
    b.setAttribute('selected', 'selected');
    const beforeReset = s.value;
    const option = b.cloneNode(true);
    s.form.reset();
    const reset = s.value;
    s.options[0].defaultSelected = true;
    const both = s.cloneNode(true);
    [copy.value, original, fallback, option.selected, beforeReset, reset,
      copy.querySelector('option:checked') === copy.options[0],
      both.querySelectorAll('option:checked').length, both.value]
  `);
  check('js: cloned selects and options use defaults, not live selection',
    defaults.out.toString().trim() === '["A","B","A",true,"A","B",true,1,"B"]', defaults.out + defaults.err);
  const leaf = await run('eval', `${base}/js`, '--script', `let add=(a,b)=>a+b, sub=(a,b)=>a-b; [add(2,3),sub(2,3),add(2147483647,1),sub(-2147483648,1),add(1.5,2),add('x',2),[1,2147483647,1.5,'x'].map(x=>x+1).join(','),[-2147483648,1].map(x=>x-1).join(',')].join('|')`);
  check('js: numeric leaf add/sub, overflow, doubles and fallback', leaf.out.toString().trim() === '"5|-1|2147483648|-2147483649|3.5|x2|2,2147483648,2.5,x1|-2147483649,0"', leaf.out + leaf.err);
  const long = '<p id=p></p><script>for(let i=0;i<200;i++)alert("x");p.innerHTML="<span>1</span> ".repeat(100000);p.offsetHeight</script>';
  const note = 'blood-browser: page 1: the page is too large to lay out: the end of it was left out';
  const cut = await run('eval', '--html', long, '--script', 'p.children.length'), read = await run('text', '--html', long);
  check('js: eval warns once on stderr about a cut page even after 200 alerts', cut.code === 0 && cut.out.toString().trim() === '100000' && cut.err.split(note).length === 2, cut.out + cut.err);
  check('js: text has all of that page and no warning', read.code === 0 && read.out.toString().trim().split(/\s+/).length === 100000 && !read.err.includes('too large'), read.err);
  const greedy = '<p>before</p><p id=p></p><script>const k=[];(async()=>{await 0;for(let i=0;i<2000;i++)k.push("x".repeat(1e5).split(""));p.textContent="after"})()</script>';
  const memory = 'blood-browser: page 1: the page ran out of memory: some of its scripts did not finish';
  const oom = await run('text', '--settle-ms', '20000', '--html', greedy);
  check('js: text warns once on stderr when a page runs out of memory', oom.code === 0 && oom.out.toString().trim() === 'before' && oom.err.split(memory).length === 2, oom.out + oom.err);
  const h = (await run('text', `${base}/hung`, '--timeout-ms', '1500')).out.toString();
check('js: a text page wraps its lines whatever policy came with it', (await run('eval', `${base}/text`, '--script', 'getComputedStyle(document.querySelector("pre")).whiteSpace+(document.documentElement.scrollWidth<=innerWidth)')).out.toString().trim() === '"pre-wraptrue"');
  check('js: the character set of a script, and one that an observer switches off', (await run('eval', `${base}/kinds`, '--script', 'r.join()')).out.toString().trim() === '"1,2,2,end"');
  const moved = await run('eval', '--html', '<body>', '--script', `
    function records(whole, subtree) {
      const fragment = document.createDocumentFragment(), p = document.createElement('p');
      fragment.append(p);
      const observer = new MutationObserver(() => {});
      observer.observe(fragment, {attributes: true, subtree});
      document.body.append(whole ? fragment : p);
      p.id = 'x';
      return observer.takeRecords().length;
    }
    const a = document.createElement('a'), b = document.createElement('b');
    const f = document.createDocumentFragment(), obs = new MutationObserver(() => {});
    f.append(a, b);
    obs.observe(f, {attributes: true, subtree: true});
    document.body.append(f);
    a.id = 'a';
    b.id = 'b';
    [records(false, true), records(true, true), records(true, false), obs.takeRecords().length]
  `);
  check('js: fragment subtree observers follow moved children', moved.out.toString().trim() === '[1,1,0,2]', moved.out + moved.err);
    check('js: when time is up the rest of the document is still read, without its scripts', h.includes('Content') && h.includes('end') && !h.includes('ran'), h);
  for (const how of ['script', 'refresh', 'type', 'empty', 'form']) {
    const r = await run('text', `${base}/thanks${how}`);
    check(`js: a page that starts a download is still read (${how})`, r.code === 0 && r.out.toString().trim() === 'Thank you'
      && r.err.includes('instead of opening a download') === (how !== 'empty'), r.out + r.err);
  }
  const got = await run('eval', `${base}/thankslink`, '--actions', '[{"click":"a"},{"evaluate":"document.title=\'next\'"}]', '--script', 'document.title + document.links.length');
  check('js: actions go on after a click that downloads', got.code === 0 && got.err.includes('instead of opening a download') && got.out.toString().trim() === '"next1"', got.out + got.err);
  {
    const seen = [];
    const record = req => {
      if (req.url !== '/destination') return;
      const hit = { method: req.method, bytes: 0 };
      seen.push(hit);
      req.on('data', chunk => { hit.bytes += chunk.length; });
    };
    server.on('request', record);
    const actions = [{ evaluate: 'document.forms[0].submit()' }, { evaluate: 'location.reload()' }];
    const result = await run('text', `${base}/thanksbare`, '--actions', JSON.stringify(actions));
    server.off('request', record);
    check('js: reload repeats a POST even when the form had no successful controls',
      result.code === 0 && result.out.toString().trim() === 'Destination' && seen.length === 2
      && seen.every(hit => hit.method === 'POST' && hit.bytes === 0), JSON.stringify(seen) + result.err);
  }
  for (const path of ['/file', '/empty']) {
    const seen = [];
    const record = req => seen.push(req.method + ' ' + req.url);
    server.on('request', record);
    const actions = [{ evaluate: `document.forms[0].action='${path}';document.forms[0].submit()` }, { evaluate: 'location.reload()' }];
    const kept = await run('text', `${base}/thankssubmit`, '--actions', JSON.stringify(actions));
    server.off('request', record);
    check(`js: reload does not replay a POST to ${path} that kept the page`, kept.code === 0 && kept.out.toString().trim() === 'Thank you'
      && seen.join() === `GET /thankssubmit,POST ${path},GET /thankssubmit`, seen + ' ' + kept.err);
  }
  const popup = await run('eval', `${base}/thankspopup`, '--wait-until', 'networkidle', '--script', 'w.location.href + "|" + w.marker');
  check('js: a popup keeps its blank window on a first download', popup.code === 0 && popup.out.toString().trim() === '"about:blank|7"' && popup.err.includes('instead of opening a download'), popup.out + popup.err);
  const both = await run('text', `${base}/thanksboth`);
  check('js: frame and top-level downloads leave the page readable', both.code === 0 && both.out.toString().trim() === 'Thank you' && both.err.includes('instead of opening a download'), both.out + both.err);
  const away = await run('eval', `${base}/thanksaway`, '--script', 'location.pathname + "|" + document.referrer + "|" + history.length');
  check('js: a page that leaves for another still does', away.out.toString().trim().startsWith(`"/dir/page.html|${base}/thanksaway|`), away.out + away.err);
  const unload = await runWith({ BLOOD_LOAD_TRACE: "1" }, 'text', `${base}/thanksunload`, '--actions', '[{"click":"a"}]', '--json', '--timings');
  const result = JSON.parse(unload.out.toString() || '{}');
  const events = Object.keys(result.timings ?? {}).filter(k => k.includes('.document-')).map(k => k.split('.')[2]);
  const destination = events.slice(events.indexOf('document-done') + 1);
  check('js: unload cookie read preserves destination response order', unload.code === 0 && result.content?.trim() === 'Destination'
    && /^document-head (document-data )+document-done$/.test(destination.join(' ')), events + ' ' + result.content + unload.err);
  // More than MAX_REFRESHES responses that leave the document in place.
  const clicks = Array.from({ length: 12 }, (_, i) => ({ click: i % 2 ? '#empty' : '#file' }));
  const requests = [];
  const record = req => requests.push(req.url);
  server.on('request', record);
  const next = await run('text', `${base}/thanksrepeat`, '--actions', JSON.stringify([...clicks, { click: '#go' }]));
  server.off('request', record);
  check('js: downloads and 204s leave room for navigation', next.code === 0 && next.out.toString().trim() === 'Destination'
    && requests.filter(url => url === '/file' || url === '/empty').length === clicks.length, requests + ' ' + next.out + next.err);
  const file = await run('text', `${base}/file`);
  check('js: asking for a download itself is an error', file.code === 6 && file.err.includes('a download, not a page'), file.out + file.err);
  for (let i = 0; i < LATE.length; i++) {
    const r = await run('eval', `${base}/late${i}`, '--script', 'getComputedStyle(document.body).backgroundColor');
    check(`js: a style applied by its preload's load event, ${i + 1}`, r.out.toString().trim() === '"rgb(1, 2, 3)"', r.out + r.err);
  }
}
// The agent and saved scripts have a loop of their own around the page.
if (process.platform === 'win32') {
  for (const command of ['agent', 'run', 'serve', 'mcp']) {
    const r = await run(command);
    check(`Windows: ${command} reports the Windows limitation`, r.code === 2 && r.err.includes('not available'), r.err);
  }
} else {
  // -o writes through what isn't a file of its own, as a shell redirect does.
  const pipe = path.join(dir, 'pipe'), target = path.join(dir, 'target.txt'), link = path.join(dir, 'link.txt');
  execFileSync('mkfifo', [pipe]); fs.writeFileSync(target, 'old'); fs.symlinkSync('target.txt', link);
  const hi = ['text', '--html', '<p>hi</p>', '-o'];
  // The tiny result fits in the pipe buffer. Open before spawning the writer;
  // even a regression that replaces the FIFO can't strand a waiting reader.
  const reader = fs.openSync(pipe, fs.constants.O_RDONLY | fs.constants.O_NONBLOCK);
  try {
    const piped = await run(...hi, pipe, '--sync');
    const buf = Buffer.alloc(32);
    check('-o: a named pipe gets the output and stays', piped.code === 0 && fs.lstatSync(pipe).isFIFO() &&
      buf.toString('utf8', 0, fs.readSync(reader, buf)).trim() === 'hi', piped.err);
  } finally { fs.closeSync(reader); }
  const linked = await run(...hi, link);
  check('-o: a link stays, and its target gets the output', linked.code === 0 && fs.lstatSync(link).isSymbolicLink() && fs.readFileSync(target, 'utf8').trim() === 'hi', linked.err);
  const old = path.join(dir, 'old.txt');
  fs.writeFileSync(target, 'original'); fs.linkSync(target, old);
  const regular = await run(...hi, target, '--sync');
  check('-o: regular files are replaced, not truncated', regular.code === 0 &&
    fs.readFileSync(old, 'utf8') === 'original' && fs.readFileSync(target, 'utf8').trim() === 'hi', regular.err);
  // Never give a potentially regressed binary a system path to replace.
  const device = path.join(dir, 'null');
  fs.symlinkSync('/dev/null', device);
  const none = await run(...hi, device, '--sync');
  check('-o: sync skips the null device', none.code === 0 && fs.lstatSync(device).isSymbolicLink() && fs.statSync(device).isCharacterDevice(), none.err);
  const agent = await run('agent', '--no-llm', '--allow-private-networks', '--url', `${base}/start`, '--task', '/extract {"first":"li"}');
  check('agent: a command without a model', agent.code === 0 && agent.out.toString().trim() === '{"first":"first"}', agent.out + agent.err);
  fs.writeFileSync(`${dir}/saved.js`, `await page.goto(${JSON.stringify(`${base}/start`)}); return page.extract({ first: 'li' });`);
  const saved = await run('run', `${dir}/saved.js`, '--allow-private-networks');
  check('run: a saved script', saved.code === 0 && saved.out.toString().trim() === '{"first":"first"}', saved.out + saved.err);
}
if (process.argv.includes('--js')) {
  // Exercise automatic redirects in the CLI, not DevTools' manual redirect path.
  const redirects = [301, 302, 303, 307, 308];
  const hits = [];
  const replay = http.createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    res.setHeader('Content-Type', 'text/html');
    // Match exact routes and build responses only from fixture constants.
    for (const status of redirects) {
      if (req.url === `/form/${status}`) {
        return res.end(`<form method=post action="/via/${status}"><input name=q value=1></form><script>document.forms[0].submit()</script>`);
      }
      if (req.url === `/via/${status}`) {
        res.writeHead(status, { Location: '/answer', 'Referrer-Policy': 'no-referrer' });
        return res.end();
      }
    }
    if (req.url !== '/answer') return res.end();
    hits.push([req.method, body, req.headers['content-type'] || '', req.method === 'POST' ? req.headers.referer || '' : '']);
    res.end(hits.length === 1 ? '<script>location.reload()</script>' : '<p>done</p>');
  });
  await new Promise(resolve => replay.listen(0, '127.0.0.1', resolve));
  for (const status of redirects) {
    hits.length = 0;
    const result = await run('text', `http://127.0.0.1:${replay.address().port}/form/${status}`);
    const expected = status >= 307 ? ['POST', 'q=1', 'application/x-www-form-urlencoded', ''] : ['GET', '', '', ''];
    check(`js: reload after POST through ${status} repeats the final request`,
      result.code === 0 && result.out.toString().trim() === 'done' &&
      JSON.stringify(hits) === JSON.stringify([expected, expected]), JSON.stringify(hits) + result.err);
  }
  replay.close();
}
await workerCleanup(bin, check);
await depth(bin, check);
await checkTemporalZone({ TZ: 'JST-9DST-10,M3.2.0,M11.1.0' }, 21);
if (process.argv.includes('--js')) await registers(bin, check);
async function checkTemporalZone(env, hour) {
  const script = `
    const f = new Intl.DateTimeFormat('en-US', {hour:'numeric', minute:'2-digit', hourCycle:'h23'});
    const ms = 1768478400000;
    function view(a, b) {
      return [f.format(a), f.formatToParts(a).map(p => p.value).join(''), f.formatRange(a, b)];
    }
    const instant = t => Temporal.Instant.fromEpochMilliseconds(t);
    const plain = h => new Temporal.PlainDateTime(2026, 1, 15, h);
    [view(new Date(ms), new Date(ms + 3600000)), view(instant(ms), instant(ms + 3600000)), view(plain(12), plain(13))]
  `;
  const r = await runWith(env, 'eval', 'data:text/html,x', '--script', script);
  const expected = h => [`${h}:00`, `${h}:00`, `${h}:00 – ${h + 1}:00`];
  check(`tz: Date and Instant use ${env.TZ} rules, PlainDateTime stays local`,
    r.code === 0 && r.out.toString().trim() === JSON.stringify([expected(hour), expected(hour), expected(12)]), r.err || r.out);
}

// Named time zones from a relocated zoneinfo tree: TZDIR is read before the standard roots
// (#755). The fixture copies Europe/London in as America/New_York, so a January date that
// formats with an hour offset proves the bytes came from TZDIR, not the system tree.
const zoneSrc = '/usr/share/zoneinfo/Europe/London';
if (fs.existsSync(zoneSrc)) {
  const zones = path.join(dir, 'zoneinfo');
  fs.mkdirSync(path.join(zones, 'America'), { recursive: true });
  fs.writeFileSync(path.join(zones, 'America', 'New_York'), fs.readFileSync(zoneSrc));
  await checkTemporalZone({ TZDIR: zones, TZ: 'America/New_York' }, 12);
  const tzRun = (args) => new Promise((resolve) => {
    const p = spawn(bin, args, { timeout: 20000, env: { ...process.env, TZDIR: zones } }), out = [], err = [];
    p.stdout.on('data', (d) => out.push(d)); p.stderr.on('data', (d) => err.push(d));
    p.on('close', (code, signal) => resolve({ code, signal, out: Buffer.concat(out), err: Buffer.concat(err).toString() }));
  });
  const z = await tzRun(['eval', 'data:text/html,x', '--timezone', 'America/New_York', '--script',
    "Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour: 'numeric', minute: 'numeric' }).format(1768478400000)"]);
  const t = z.out.toString();
  // London in its zone says 12:00 PM at that moment; a system New_York would say 7:00 AM.
  check('tz: named zone read from a relocated TZDIR before the system tree',
    z.code === 0 && t.includes('12:00') && !t.includes('7:00'), `${t}${z.err}`);
  // The alternate name reaches the same fixture by spelling resolution, not by
  // falling back to the system tree: the fixture has no US/Eastern at all.
  const za = await tzRun(['eval', 'data:text/html,x', '--timezone', 'US/Eastern', '--script',
    "Intl.DateTimeFormat('en-US', { timeZone: 'US/Eastern', hour: 'numeric', minute: 'numeric' }).format(1768478400000)"]);
  const ta = za.out.toString();
  check('tz: an alternate name keeps reading from the relocated TZDIR',
    za.code === 0 && ta.includes('12:00') && !ta.includes('7:00'), `${ta}${za.err}`);
  // The only alternate spelling can itself be an index link.
  fs.renameSync(path.join(zones, 'America', 'New_York'), path.join(zones, 'Local'));
  fs.writeFileSync(path.join(zones, 'tzdata.zi'), 'L Local US/Eastern\n');
  const linked = await tzRun(['eval', 'data:text/html,x', '--timezone', 'America/New_York', '--script',
    'new Date(1768478400000).getTimezoneOffset()']);
  check('tz: an alternate spelling can be an index link in TZDIR',
    linked.code === 0 && linked.out.toString().trim() === '0', linked.err);
} else {
  console.log('skip tz: no /usr/share/zoneinfo/Europe/London to build the fixture from');
}
server.close(); fs.rmSync(dir, { recursive: true });
console.log(`${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
