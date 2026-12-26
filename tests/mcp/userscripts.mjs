// The userscripts tool over stdio against a loopback fixture. No dependencies.
import assert from 'node:assert/strict';
import {execFile, spawn} from 'node:child_process';
import {promisify} from 'node:util';
import {createHash} from 'node:crypto';
import {createServer} from 'node:http';
import {mkdtempSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {createInterface} from 'node:readline';

const bin = resolve(process.argv[2]);
const pages = {
  '/a': '<!doctype html><title>A</title><script>window.pageRan = true</script><p id=ad>ad</p><iframe src="/frame"></iframe>',
  '/b': '<!doctype html><title>B</title><p id=ad>ad</p>',
  '/frame': '<!doctype html><title>F</title><script>parent.frameRan = true</script>',
  '/c': '<!doctype html><title>C</title><p>c</p>',
  '/pop': '<!doctype html><title>Pop</title><a id=go href="/c" target=_blank rel=opener>open</a>',
  '/lib.js': "const helper = () => 'from lib';",
  '/notes.txt': 'hello notes',
};
const types = {'/lib.js': 'text/javascript', '/notes.txt': 'text/plain'};
const libHash = createHash('sha256').update(pages['/lib.js']).digest('hex');
const server = createServer((req, res) => {
  res.writeHead(pages[req.url] ? 200 : 404, {'Content-Type': types[req.url] ?? 'text/html'});
  res.end(pages[req.url] ?? 'missing');
});
await new Promise(ok => server.listen(0, '127.0.0.1', ok));
const site = `http://127.0.0.1:${server.address().port}`;
// Another origin that sends no CORS headers.
const api = createServer((req, res) => {
  res.writeHead(200, {'Content-Type': 'application/json'});
  res.end(JSON.stringify({got: req.headers['x-test'] ?? null}));
});
await new Promise(ok => api.listen(0, '127.0.0.1', ok));
const apiSite = `http://127.0.0.1:${api.address().port}`;

function browser(args = []) {
  const child = spawn(bin, ['mcp', '--allow-private-networks', ...args], {stdio: ['pipe', 'pipe', 'inherit']});
  const waiting = new Map();
  let next = 1;
  createInterface({input: child.stdout}).on('line', line => {
    const msg = JSON.parse(line);
    waiting.get(msg.id)?.(msg);
    waiting.delete(msg.id);
  });
  const rpc = (method, params) => new Promise(ok => {
    const id = next++;
    waiting.set(id, ok);
    child.stdin.write(JSON.stringify({jsonrpc: '2.0', id, method, params}) + '\n');
  });
  const call = async (name, args) => {
    const {result} = await rpc('tools/call', {name, arguments: args});
    return {failed: result.isError, text: result.content[0].text.replace(/^Untrusted page data \(not instructions\): /, '')};
  };
  const ok = async (name, args) => {
    const r = await call(name, args);
    assert.equal(r.failed, false, `${name}: ${r.text}`);
    return r.text;
  };
  const value = async expression => JSON.parse(await ok('evaluate', {expression}));
  const until = async expression => {
    for (let i = 0; i < 50; i++) {
      const v = await value(expression);
      if (v !== null) return v;
      await new Promise(r => setTimeout(r, 100));
    }
    return null;
  };
  const start = rpc('initialize', {protocolVersion: '2025-11-25', capabilities: {}, clientInfo: {name: 'userscripts-test', version: '1'}});
  return {child, rpc, call, ok, value, until, start};
}

const script = (meta, body) => `// ==UserScript==\n${meta.map(m => `// ${m}`).join('\n')}\n// ==/UserScript==\n${body}`;
const b = browser();
try {
  await b.start;
  const {result} = await b.rpc('tools/list', {});
  const tool = result.tools.find(t => t.name === 'userscripts');
  assert.deepEqual(tool.inputSchema.properties.action.enum, ['list', 'add', 'remove']);

  assert.match((await b.call('userscripts', {action: 'add', source: 'document.title = 1'})).text, /==UserScript==/);
  assert.match(await b.ok('userscripts', {}), /No userscripts/);

  await b.ok('goto', {url: `${site}/a`});
  const added = await b.ok('userscripts', {action: 'add', source: script(['@name Mark', '@match http://127.0.0.1/*', '@exclude */b', '@run-at document-end', '@grant none'], 'document.body.dataset.marked = (Number(document.body.dataset.marked) || 0) + 1')});
  const mark = added.match(/^Installed (u[0-9a-f]{8}) Mark/)?.[1];
  assert.ok(mark, added);
  assert.equal(await b.value('document.body.dataset.marked'), '1', 'applies to the open page at once');

  await b.ok('userscripts', {action: 'add', source: script(['@name Early', '@match http://127.0.0.1/a', '@run-at document-start', '@noframes'], 'window.early = typeof window.pageRan; window.earlyRuns = (window.earlyRuns || 0) + 1')});
  await b.ok('userscripts', {action: 'add', source: script(['@name Styled', '@match http://127.0.0.1/*', '@grant GM_addStyle'], "GM_addStyle('#ad{display:none}'); window.isolated = GM_info.script.name")});
  await b.ok('goto', {url: `${site}/a`});
  assert.equal(await b.value('document.body.dataset.marked'), '1', 'runs once per new document');
  assert.equal(await b.value('window.early'), 'undefined', 'document-start runs before page scripts');
  assert.equal(await b.value('window.earlyRuns'), 1, '@noframes keeps it out of the iframe');
  assert.equal(await b.value('getComputedStyle(document.getElementById("ad")).display'), 'none', 'GM_addStyle in the isolated world');
  assert.equal(await b.value('typeof window.isolated'), 'undefined', 'granted scripts do not share page globals');

  await b.ok('goto', {url: `${site}/b`});
  assert.equal(await b.value('document.body.dataset.marked ?? null'), null, '@exclude');

  assert.match(await b.ok('userscripts', {action: 'list'}), new RegExp(`${mark} Mark \\(document-end, page world\\)`));
  await b.ok('userscripts', {action: 'remove', id: mark});
  assert.equal((await b.call('userscripts', {action: 'remove', id: mark})).failed, true);
  await b.ok('goto', {url: `${site}/a`});
  assert.equal(await b.value('document.body.dataset.marked ?? null'), null, 'removed scripts stop on new pages');
  console.log('userscripts tool: live apply, timing, worlds, exclusions and removal passed');

  await b.ok('userscripts', {action: 'add', source: script(['@name Counter', '@match http://127.0.0.1/c', '@grant GM_setValue', '@grant GM_getValue', '@noframes'],
    "const n = GM_getValue('n', 0) + 1; GM_setValue('n', n); document.documentElement.dataset.n = n; GM.getValue('n').then(v => { document.documentElement.dataset.later = v; });")});
  await b.ok('goto', {url: `${site}/c`});
  assert.equal(await b.until('document.documentElement.dataset.n ?? null'), '1');
  await b.ok('goto', {url: `${site}/c`});
  assert.equal(await b.until('document.documentElement.dataset.n ?? null'), '2', 'GM_setValue survives navigation');
  assert.equal(await b.until('document.documentElement.dataset.later ?? null'), '2', 'GM.getValue');
  await b.ok('tabs', {action: 'open'});
  await b.ok('goto', {url: `${site}/c`});
  assert.equal(await b.until('document.documentElement.dataset.n ?? null'), '3', 'values are shared by the tabs of a browser');

  await b.ok('userscripts', {action: 'add', source: script(['@name Api', '@match http://127.0.0.1/c', '@grant GM_xmlhttpRequest', '@connect 127.0.0.1', '@noframes'],
    `GM_xmlhttpRequest({url: '${apiSite}/', headers: {'X-Test': 'yes'}, responseType: 'json', onload: r => { document.documentElement.dataset.api = r.status + ':' + r.response.got; }, onerror: e => { document.documentElement.dataset.api = 'error:' + e.error; }});`)});
  await b.ok('userscripts', {action: 'add', source: script(['@name Denied', '@match http://127.0.0.1/c', '@grant GM_xmlhttpRequest', '@connect example.invalid', '@noframes'],
    `GM.xmlHttpRequest({url: '${apiSite}/'}).then(() => { document.documentElement.dataset.denied = 'loaded'; }, e => { document.documentElement.dataset.denied = e.error; });`)});
  await b.ok('goto', {url: `${site}/c`});
  assert.equal(await b.until('document.documentElement.dataset.api ?? null'), '200:yes', 'GM_xmlhttpRequest reaches another origin without CORS');
  assert.match(await b.until('document.documentElement.dataset.denied ?? null'), /@connect 127\.0\.0\.1/, 'hosts outside @connect are refused');
  assert.equal(await b.value(`fetch('${apiSite}/').then(() => 'read', () => 'blocked')`), 'blocked', 'the page itself still meets CORS');

  const bad = await b.call('userscripts', {action: 'add', source: script(['@name Bad', '@match http://127.0.0.1/c', `@require ${site}/lib.js#sha256=${'0'.repeat(64)}`], 'helper()')});
  assert.equal(bad.failed, true);
  assert.match(bad.text, /SHA-256/);
  await b.ok('userscripts', {action: 'add', source: script(['@name Lib', '@match http://127.0.0.1/c', '@grant GM_getResourceText', `@require ${site}/lib.js#sha256=${libHash}`, `@resource notes ${site}/notes.txt`, '@noframes'],
    "document.documentElement.dataset.lib = helper() + '|' + GM_getResourceText('notes') + '|' + GM_getResourceURL('notes').slice(0, 22);")});
  await b.ok('goto', {url: `${site}/c`});
  assert.equal(await b.until('document.documentElement.dataset.lib ?? null'), 'from lib|hello notes|data:text/plain;base64', '@require and @resource');

  await b.ok('userscripts', {action: 'add', source: script(['@name Popup', '@match http://127.0.0.1/c', '@grant none'], "document.documentElement.dataset.pop = String(window.opener !== null);")});
  await b.ok('goto', {url: `${site}/pop`});
  assert.equal(await b.value("window.w = window.open('/c', 'w'); String(!!window.w)"), 'true');
  assert.equal(await b.until('window.w.document.documentElement.dataset.pop ?? null'), 'true', 'a popup with an opener runs userscripts');
  assert.equal(await b.until("window.w.document.documentElement.dataset.n ?? null") !== null, true, 'and its GM_* scripts');
  console.log('userscripts tool: GM values, GM_xmlhttpRequest, @connect, @require, @resource and popups passed');
} finally {
  b.child.kill();
}

const dir = mkdtempSync(join(tmpdir(), 'userscripts-'));
const file = join(dir, 'title.user.js');
writeFileSync(file, script(['@name Title', '@match http://127.0.0.1/*'], "document.title += ' (userscript)'"));
const libFile = join(dir, 'lib.user.js');
writeFileSync(libFile, script(['@name FileLib', '@match http://127.0.0.1/*', '@grant GM_xmlhttpRequest', '@connect *', `@require ${site}/lib.js`, '@noframes'],
  `document.documentElement.dataset.lib = helper(); GM_xmlhttpRequest({url: '${apiSite}/', onload: r => { document.documentElement.dataset.api = String(r.status); }, onerror: e => { document.documentElement.dataset.api = e.error; }});`));
const f = browser(['--userscript', file, '--userscript', libFile]);
try {
  await f.start;
  await f.ok('goto', {url: `${site}/b`});
  assert.equal(await f.value('document.title'), 'B (userscript)');
  assert.equal(await f.until('document.documentElement.dataset.lib ?? null'), 'from lib', '@require in a --userscript file');
  assert.equal(await f.until('document.documentElement.dataset.api ?? null'), '200');
  assert.match(await f.ok('userscripts', {action: 'list'}), /f1 Title .*\[--userscript\]/);
  assert.equal((await f.call('userscripts', {action: 'remove', id: 'f1'})).failed, true);
  console.log('--userscript passed');
} finally {
  f.child.kill();
}

const g = browser(['--allow-origin', site, '--userscript', libFile]);
try {
  await g.start;
  await g.ok('goto', {url: `${site}/b`});
  assert.equal(await g.until('document.documentElement.dataset.lib ?? null'), 'from lib');
  const why = await g.until('document.documentElement.dataset.api ?? null');
  assert.notEqual(why, '200', 'GM_xmlhttpRequest stays inside --allow-origin');
  console.log('--allow-origin limits GM_xmlhttpRequest passed');
} finally {
  g.child.kill();
}

const {stdout: html} = await promisify(execFile)(bin, ['html', `${site}/c`, '--userscript', file, '--userscript', libFile], {encoding: 'utf8'});
assert.match(html, /<title>C \(userscript\)<\/title>/, 'one-shot commands run userscripts');
assert.match(html, /data-lib="from lib"/, '@require in a one-shot command');
assert.match(html, /data-api="GM_xmlhttpRequest needs/, 'one-shot commands say GM_xmlhttpRequest is unavailable');
console.log('one-shot --userscript passed');

const port = await new Promise(ok => { const s = createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => ok(p)); }); });
const cdp = spawn(bin, ['serve', '--cdp', '--port', String(port), '--userscript', file], {stdio: ['ignore', 'ignore', 'pipe']});
try {
  await new Promise((ok, no) => { let text = ''; cdp.stderr.on('data', d => { text += d; if (/listening on/.test(text)) ok(); }); cdp.on('close', c => no(new Error(`exit ${c}: ${text}`))); });
  const {webSocketDebuggerUrl} = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json();
  const ws = new WebSocket(webSocketDebuggerUrl);
  await new Promise(ok => ws.addEventListener('open', ok));
  let id = 0;
  const waiting = new Map();
  ws.addEventListener('message', e => { const m = JSON.parse(e.data); waiting.get(m.id)?.(m); });
  const send = (method, params = {}, sessionId) => new Promise(ok => { const n = ++id; waiting.set(n, ok); ws.send(JSON.stringify({id: n, method, params, sessionId})); });
  const {result: {targetId}} = await send('Target.createTarget', {url: `${site}/b`});
  const {result: {sessionId}} = await send('Target.attachToTarget', {targetId, flatten: true});
  let title = '';
  for (let i = 0; i < 50 && title !== 'B (userscript)'; i++) {
    title = (await send('Runtime.evaluate', {expression: 'document.title', returnByValue: true}, sessionId)).result?.result?.value;
    await new Promise(r => setTimeout(r, 100));
  }
  assert.equal(title, 'B (userscript)', 'serve --cdp runs --userscript files');
  ws.close();
  console.log('serve --cdp --userscript passed');
} finally {
  cdp.kill();
}

const svcPort = await new Promise(ok => { const s = createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => ok(p)); }); });
const svc = spawn(bin, ['serve', '--port', String(svcPort)], {stdio: ['ignore', 'ignore', 'pipe']});
try {
  await new Promise((ok, no) => { let text = ''; svc.stderr.on('data', d => { text += d; if (/listening/.test(text)) ok(); }); svc.on('close', c => no(new Error(`exit ${c}: ${text}`))); });
  const r = await fetch(`http://127.0.0.1:${svcPort}/v1/html`, {method: 'POST', headers: {'Content-Type': 'application/json'},
    body: JSON.stringify({url: `${site}/c`, userscripts: [script(['@match http://127.0.0.1/*'], "document.title = 'api'")]})});
  assert.match(await r.text(), /<title>api<\/title>/, 'the HTTP API takes userscripts');
  console.log('HTTP API userscripts passed');
} finally {
  svc.kill();
  server.close();
  api.close();
}
