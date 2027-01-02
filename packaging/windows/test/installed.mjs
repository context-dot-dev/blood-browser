// Exercise the Windows launcher and the exact binary in the locally packed tarballs.
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';

const exe = path.resolve(process.argv[2]);
const modules = path.resolve(process.argv[3], 'node_modules/@context-dot-dev');
const launcher = path.join(modules, 'blood-browser/launcher.cjs');
const installed = path.join(modules, 'blood-browser-win32-x64/bin/blood-browser.exe');
assert.ok(readFileSync(exe).equals(readFileSync(installed)), 'installed executable differs from release');
const version = JSON.parse(readFileSync(path.join(modules, 'blood-browser/package.json'))).version;
const run = (...args) => execFileSync(process.execPath, [launcher, ...args], {
  encoding: 'utf8', timeout: 15000,
}).trim();
assert.equal(run('version'), 'blood-browser ' + version);
assert.equal(run('text', '--html', '<h1>Windows &amp; npm</h1>'), 'Windows & npm');
assert.equal(run('eval', '--html', '<title>A</title><script>document.title += "B"</script>',
  '--script', 'document.title'), '"AB"');
const script = path.resolve(process.argv[3], 'read title.js');
const text = '\ufeff// Title\r\ndocument.title\r\n';
writeFileSync(script, text);
try {
  for (const [name, input] of [[script, ''], ['-', text]]) {
    assert.equal(execFileSync(process.execPath, [launcher, 'eval', '--html', '<title>AB</title>', '--script', '@' + name], {
      encoding: 'utf8', timeout: 15000, input,
    }).trim(), '"AB"');
  }
} finally { rmSync(script); }
const pages = run('text', '-j', '2', 'data:text/html,first', 'data:text/html,second');
assert.deepEqual(pages.split(/\r?\n/).map(line => JSON.parse(line).content), ['first', 'second']);
const dir = mkdtempSync(path.join(tmpdir(), 'blood-browser urls '));
try {
  const list = '\ufeff# Pages\r\n\r\ndata:text/html,second\r\n data:text/html,third \r\n';
  const file = path.join(dir, 'urls.txt');
  writeFileSync(file, list);
  for (const [name, input] of [[file, ''], ['-', list]]) {
    const listed = execFileSync(process.execPath, [launcher, 'text', 'data:text/html,first', '--urls-file', name], {
      encoding: 'utf8', timeout: 15000, input,
    });
    assert.deepEqual(listed.trim().split(/\r?\n/).map(line => JSON.parse(line).content), ['first', 'second', 'third']);
  }
} finally { rmSync(dir, { recursive: true, force: true }); }
const late = spawnSync(process.execPath, [launcher, 'screenshot', '--timeout', '1',
  '--viewport', '1920x1080', 'data:text/html,one', 'data:text/html,two'], { encoding: 'utf8', timeout: 15000 });
assert.equal(late.status, 5, late.stderr);
assert.match(late.stderr, /page 1: timeout/);
assert.match(late.stderr, /page 2: timeout/);
// The Windows root helper must reject arbitrary input, even when it decodes successfully.
for (const [value, status] of [['!', 2], [Buffer.from('not DER').toString('base64'), 1]]) {
  const probe = spawnSync(installed, ['__windows_root', value], { timeout: 5000 });
  assert.equal(probe.status, status);
}
// serve is supported on Windows. Verify both the launcher and a real worker
// round trip, with a process handle we can terminate even on assertion failure.
assert.match(run('serve', '--help'), /--workers/);
const slot = createServer();
slot.listen(0, '127.0.0.1');
await once(slot, 'listening');
const { port } = slot.address();
await new Promise(resolve => slot.close(resolve));
const server = spawn(installed, ['serve', '--host', '127.0.0.1', '--port', String(port), '--workers', '2'],
  { stdio: ['ignore', 'ignore', 'pipe'] });
let log = '';
server.stderr.setEncoding('utf8').on('data', line => { log += line; });
const closed = once(server, 'close');
const base = 'http://127.0.0.1:' + port;
try {
  const until = Date.now() + 15000;
  let ready = false;
  while (Date.now() < until && server.exitCode === null) {
    if (log.includes('"event":"listening"')) {
      const probe = await fetch(base + '/ready', { signal: AbortSignal.timeout(2000) });
      if ((await probe.json()).ready) { ready = true; break; }
    }
    await delay(50);
  }
  assert.ok(ready, 'Windows workers did not become ready: ' + log);
  const result = await fetch(base + '/v1/text', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ html: '<h1>Windows worker</h1>' }), signal: AbortSignal.timeout(5000),
  });
  const text = await result.text();
  assert.equal(result.status, 200, text + log);
  assert.equal(text.trim(), 'Windows worker');
} finally {
  server.kill();
  await closed;
}
// MCP over pipes, which Windows can't poll. Each case ends with the program gone.
const lines = child => {
  let text = '';
  child.stdout.setEncoding('utf8').on('data', data => { text += data; });
  return async id => {
    for (const until = Date.now() + 15000; Date.now() < until; await delay(2)) {
      const found = text.split('\n').slice(0, -1).map(line => JSON.parse(line)).find(reply => reply.id === id);
      if (found) return found;
    }
    assert.fail(`no answer to ${id}: ${text.slice(0, 500)}`);
  };
};
const gone = async (child, why) => {
  const ended = child.exitCode !== null || await Promise.race([once(child, 'exit').then(() => true), delay(10000, false)]);
  if (!ended) child.kill();
  assert.ok(ended, why);
};
const call = (id, name, args) => JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } }) + '\n';
const hello = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize',
  params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'test', version: '1' } } }) + '\n' +
  JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n';
{
  const mcp = spawn(installed, ['mcp'], { stdio: ['pipe', 'pipe', 'inherit'] });
  const reply = lines(mcp);
  // A request can come in pieces.
  mcp.stdin.write(hello.slice(0, 40));
  await delay(50);
  mcp.stdin.write(hello.slice(40));
  assert.ok((await reply(1)).result.serverInfo);
  mcp.stdin.write(call(2, 'evaluate', { expression: '6 * 7' }));
  const { result } = await reply(2);
  assert.ok(!result.isError && /42/.test(result.content[0].text), JSON.stringify(result));
  // A call that is still running when the input ends gets its answer.
  mcp.stdin.end(call(3, 'evaluate', { expression: "'done'" }));
  assert.match((await reply(3)).result.content[0].text, /done/);
  await gone(mcp, 'MCP outlived its input');
  assert.equal(mcp.exitCode, 0);
}
{
  // Nobody reads the answers, and the input stays open: closing the output must still end it.
  const mcp = spawn(installed, ['mcp'], { stdio: ['pipe', 'pipe', 'inherit'] });
  mcp.stdin.on('error', () => {});
  mcp.stdin.write(hello + call(2, 'evaluate', { expression: "'x'.repeat(200000)" }));
  await delay(500);
  mcp.stdout.destroy();
  mcp.stdin.write(call(3, 'evaluate', { expression: '1' }));
  await gone(mcp, 'MCP outlived its output');
}
console.log('Windows npm launcher verified at ' + version);
