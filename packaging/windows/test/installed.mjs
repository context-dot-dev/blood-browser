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
console.log('Windows npm launcher verified at ' + version);
