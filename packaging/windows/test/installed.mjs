// Exercise the Windows launcher and the exact binary in the locally packed tarballs.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';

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
const pages = run('text', '-j', '2', 'data:text/html,first', 'data:text/html,second');
assert.deepEqual(pages.split(/\r?\n/).map(line => JSON.parse(line).content), ['first', 'second']);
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
const unsupported = spawnSync(process.execPath, [launcher, 'serve'], { encoding: 'utf8', timeout: 5000 });
assert.equal(unsupported.status, 2);
assert.match(unsupported.stderr, /not available/);
console.log('Windows npm launcher verified at ' + version);
