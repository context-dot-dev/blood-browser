// The userscripts tool over stdio against a loopback fixture. No dependencies.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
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
};
const server = createServer((req, res) => {
  res.writeHead(pages[req.url] ? 200 : 404, {'Content-Type': 'text/html'});
  res.end(pages[req.url] ?? 'missing');
});
await new Promise(ok => server.listen(0, '127.0.0.1', ok));
const site = `http://127.0.0.1:${server.address().port}`;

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
  const start = rpc('initialize', {protocolVersion: '2025-11-25', capabilities: {}, clientInfo: {name: 'userscripts-test', version: '1'}});
  return {child, rpc, call, ok, value, start};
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
} finally {
  b.child.kill();
}

const dir = mkdtempSync(join(tmpdir(), 'userscripts-'));
const file = join(dir, 'title.user.js');
writeFileSync(file, script(['@name Title', '@match http://127.0.0.1/*'], "document.title += ' (userscript)'"));
const f = browser(['--userscript', file]);
try {
  await f.start;
  await f.ok('goto', {url: `${site}/b`});
  assert.equal(await f.value('document.title'), 'B (userscript)');
  assert.match(await f.ok('userscripts', {action: 'list'}), /f1 Title .*\[--userscript\]/);
  assert.equal((await f.call('userscripts', {action: 'remove', id: 'f1'})).failed, true);
  console.log('--userscript passed');
} finally {
  f.child.kill();
  server.close();
}
