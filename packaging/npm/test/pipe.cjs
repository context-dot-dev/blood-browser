// node packaging/npm/test/pipe.cjs — offline Unix fixture
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const test = require('node:test');

test('--remote-debugging-pipe reaches the program through the launcher', { skip: process.platform === 'win32' }, async t => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'bb-pipe-')));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const native = path.join(dir, 'node_modules/@context-dot-dev/blood-browser-' + process.platform + '-' + process.arch);
  fs.mkdirSync(path.join(native, 'bin'), { recursive: true });
  fs.copyFileSync(path.join(__dirname, '../blood-browser/launcher.cjs'), path.join(dir, 'launcher.cjs'));
  for (const at of [dir, native]) fs.writeFileSync(path.join(at, 'package.json'), '{"version":"1.0.0"}');
  // Answers on descriptor 4 what it reads from 3.
  fs.writeFileSync(path.join(native, 'bin/blood-browser'), '#!/bin/sh\ncat <&3 >&4 || exit 9\nexit 7\n', { mode: 0o755 });
  const clean = { ...process.env, npm_config_user_agent: '', npm_lifecycle_event: '', npm_execpath: '' };
  for (const [how, env] of [['directly', clean], ['under a package manager', { ...clean, npm_execpath: 'npm' }]]) {
    const child = spawn(process.execPath, [path.join(dir, 'launcher.cjs'), '--remote-debugging-pipe', 'about:blank'],
      { env, detached: true, stdio: ['ignore', 'inherit', 'pipe', 'pipe', 'pipe'] });
    let answer = '', errors = '';
    child.stderr.on('data', data => { errors += data; });
    child.stdio[4].on('data', data => { answer += data; });
    child.stdio[3].on('error', () => {}); // Closed at once when the program doesn't get it.
    child.stdio[3].end('{"id":1}\0');
    try {
      const [code] = await once(child, 'close', { signal: AbortSignal.timeout(10_000) });
      assert.deepEqual([code, answer, errors], [7, '{"id":1}\0', ''], how);
    } finally {
      // The launcher and the program share a group of their own.
      try { process.kill(-child.pid, 'SIGKILL'); } catch {}
    }
  }
});
