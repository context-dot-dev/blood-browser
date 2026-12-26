// The branches tool over stdio against a loopback fixture. No dependencies.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createServer} from 'node:http';
import {resolve} from 'node:path';
import {createInterface} from 'node:readline';

const bin = resolve(process.argv[2]);
const hits = {};
let cart = 0;
const shop = `<!doctype html><title>Shop</title>
<button id=add>Add</button><p id=out>0</p>
<script>
localStorage.seen = (Number(localStorage.seen) || 0) + 1;
document.getElementById('add').onclick = () => fetch('/cart?_=' + Math.random(), {method: 'POST', body: 'item=1'})
  .then(r => r.json()).then(j => { document.getElementById('out').textContent = j.count; });
</script>`;
const server = createServer((req, res) => {
  const key = `${req.method} ${req.url.split('?')[0]}`;
  hits[key] = (hits[key] ?? 0) + 1;
  if (key === 'GET /shop') {
    res.writeHead(200, {'Content-Type': 'text/html', 'Set-Cookie': 'session=s1; Path=/'});
    res.end(shop);
  } else if (key === 'POST /cart') {
    cart += 1;
    res.writeHead(200, {'Content-Type': 'application/json'});
    res.end(JSON.stringify({count: cart}));
  } else {
    res.writeHead(404);
    res.end('missing');
  }
});
await new Promise(ok => server.listen(0, '127.0.0.1', ok));
const site = `http://127.0.0.1:${server.address().port}`;

const child = spawn(bin, ['mcp', '--allow-private-networks'], {stdio: ['pipe', 'pipe', 'inherit']});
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
  return {failed: result.isError, text: result.content[0].text.replace(/^(Untrusted page data|Tool error) \([^)]*\): /, '')};
};
const ok = async (name, args) => {
  const r = await call(name, args);
  assert.equal(r.failed, false, `${name}: ${r.text}`);
  return r.text;
};
const value = async expression => JSON.parse(await ok('evaluate', {expression}));
const until = async (expression, want) => {
  for (let i = 0; i < 50; i++) {
    if (await value(expression) === want) return want;
    await new Promise(r => setTimeout(r, 100));
  }
  return value(expression);
};
const switchTo = id => ok('tabs', {action: 'switch', tab: id});

try {
  await rpc('initialize', {protocolVersion: '2025-11-25', capabilities: {}, clientInfo: {name: 'branches-test', version: '1'}});
  const {result} = await rpc('tools/list', {});
  const tool = result.tools.find(t => t.name === 'branches');
  assert.deepEqual(tool.inputSchema.properties.action.enum, ['list', 'fork', 'keep']);
  assert.equal((await call('branches', {action: 'fork', count: 9})).failed, true);
  assert.match((await call('branches', {action: 'fork'})).text, /goto or search/);
  assert.match((await call('branches', {action: 'keep'})).text, /No branches/);

  await ok('goto', {url: `${site}/shop`});
  await ok('click', {selector: '#add'});
  assert.equal(await until('document.getElementById("out").textContent', '1'), '1');
  const tabsText = await ok("tabs", {});
  const origin = tabsText.match(/^\* ([0-9A-F]{32})/m)[1];
  const before = {...hits};
  assert.deepEqual(before, {'GET /shop': 1, 'POST /cart': 1});

  const forked = await ok('branches', {action: 'fork', count: 2});
  const ids = [...forked.matchAll(/^- ([0-9A-F]{32})$/gm)].map(m => m[1]);
  assert.equal(ids.length, 2, forked);

  // A call to a branch waits for its replay.
  await switchTo(ids[0]);
  assert.equal(await value('document.getElementById("out").textContent'), '1', 'the replayed click got the recorded answer');
  assert.equal(await value('document.cookie'), 'session=s1', 'Set-Cookie from the tape');
  assert.equal(await value('localStorage.seen'), '1', 'storage starts from the goto, not after it');
  await switchTo(ids[1]);
  assert.equal(await value('document.getElementById("out").textContent'), '1');
  assert.deepEqual(hits, before, 'replays sent nothing to the server');
  const listed = await ok('branches', {});
  assert.equal(listed.match(/\[branch: Ready: replayed \d+ steps, 0 requests/g)?.length, 2, listed);
  console.log('branches: fork replays from the tape without touching the server passed');

  // Branches diverge from here: live requests, separate cookies.
  await switchTo(ids[0]);
  await switchTo(ids[0]);
  await ok('click', {selector: '#add'});
  assert.equal(await until('document.getElementById("out").textContent', '2'), '2', 'a new action goes to the network');
  await value('document.cookie = "only=b1"');
  await switchTo(ids[1]);
  assert.equal(await value('document.getElementById("out").textContent'), '1', 'siblings are untouched');
  assert.equal(await value('document.cookie'), 'session=s1', 'cookies are per branch');
  await switchTo(origin);
  assert.equal(await value('document.getElementById("out").textContent'), '1');
  assert.equal(await value('document.cookie'), 'session=s1');

  // A branch can fork again: its journal is the replayed steps plus its own.
  await switchTo(ids[0]);
  const again = await ok('branches', {action: 'fork', count: 1});
  const grandchild = again.match(/^- ([0-9A-F]{32})$/m)[1];
  await switchTo(grandchild);
  assert.equal(await value('document.getElementById("out").textContent'), '2', 'nested fork replays the branch');
  assert.equal(hits['POST /cart'], 2, 'nested replay is also served from the tape');
  assert.equal((await call('branches', {action: 'fork', count: 8})).failed, true, 'at most 8 branches');
  console.log('branches: divergence, isolation and nested forks passed');

  await switchTo(ids[0]);
  assert.match(await ok('branches', {action: 'keep'}), /Closed 3 other branches/);
  const left = await ok('tabs', {});
  assert.equal(left.trim().split('\n').length, 1, left);
  assert.ok(left.includes(ids[0]));
  assert.equal(await value('document.getElementById("out").textContent'), '2');
  assert.equal(await value('document.cookie').then(c => c.split('; ').sort().join('; ')), 'only=b1; session=s1', 'the kept branch is the browser now');
  await ok('goto', {url: `${site}/shop`});
  assert.equal(await value('localStorage.seen'), '2');
  console.log('branches: keep passed');
} finally {
  child.kill();
  server.close();
}
