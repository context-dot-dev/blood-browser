import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

function fails(script, args, expected, env = {}) {
  const result = spawnSync(process.execPath, [script, ...args], {
    cwd: path.resolve(import.meta.dirname, '../..'), encoding: 'utf8', timeout: 15000,
    env: { ...process.env, ...env },
  });
  assert.ifError(result.error);
  assert.equal(result.signal, null);
  assert.notEqual(result.status, 0, result.stdout);
  assert.match(result.stderr, expected);
}

test('record CLI requires a destination', () => fails('bench/sites/record.mjs', [], /--out DIR/));
test('split CLI requires a profile', () => fails('bench/sites/split.mjs', [], /profile\.data/));

test('site commands reject empty selections and invalid sample counts before launch', () => {
  fails('bench/sites/record.mjs', ['--out', 'unused', '--only', ',bbc'], /distinct site names/);
  fails('bench/sites/geometry.mjs', ['--jobs', '0'], /--jobs integer/);
  fails('bench/sites/edits.mjs', ['--rec', 'bench/sites'], /No recorded sites/);
  fails('bench/sites/run.mjs', ['--runs', 'bad'], /--runs integer/);
  fails('bench/sites/run.mjs', ['--rec', '.', '--only', 'bbc'], /--browser NAME=BIN/);
});

test('a failed profile exits nonzero and removes its perf workspace', { skip: process.platform !== 'linux' }, t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'load-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const stub = path.join(root, 'node_modules/playwright');
  fs.mkdirSync(stub, { recursive: true });
  fs.writeFileSync(path.join(stub, 'index.js'), `
    exports.chromium = { launch: async () => ({
      newContext: async () => { throw Error('cannot set up replay'); },
      contexts: () => [], close: async () => require('fs').writeFileSync(process.env.TMPDIR + '/closed', '')
    }) };
  `);
  fs.mkdirSync(path.join(root, 'bbc'));
  fs.writeFileSync(path.join(root, 'bbc/meta.json'), '{"url":"https://example.test/"}');
  fails('bench/sites/run.mjs', ['--rec', root, '--browser', 'stub=/stub', '--profile', root],
    /cannot set up replay/, { PLAYWRIGHT: root, TMPDIR: root });
  assert.deepEqual(fs.readdirSync(root).sort(), ['bbc', 'closed', 'node_modules']);
});

test('misspelled options cannot turn a selection into an unrestricted recording', () => {
  fails('bench/sites/record.mjs', ['--out', 'unused', '--olny', 'bbc'], /Unknown option: --olny/);
  fails('bench/sites/run.mjs', ['--profile', '.', '--runs', '5'], /--profile does not/);
  fails('bench/sites/split.mjs', ['--top', 'zero'], /--top integer/);
});

test('record rejects checkout destinations before loading Playwright', () => {
  for (const dir of ['.', 'new/subdirectory', path.resolve(import.meta.dirname, '..')]) {
    fails('bench/sites/record.mjs', ['--out', dir, '--only', 'bbc'], /Recording destination must be outside/);
  }
});

test('a symlink parent cannot put new recordings inside the checkout', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'record-link-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const link = path.join(root, 'checkout');
  fs.symlinkSync(import.meta.dirname, link, process.platform === 'win32' ? 'junction' : 'dir');
  fails('bench/sites/record.mjs', ['--out', path.join(link, 'new')], /Recording destination must be outside/);
});

test('profile ratios disclose samples and reject partial parsing', { skip: process.platform !== 'linux' }, t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'profile-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const perf = path.join(root, 'perf'), env = { PATH: root };
  fs.writeFileSync(perf, '#!/bin/sh\necho "exe 100 1234 symbol (binary)"\n', { mode: 0o755 });
  const result = spawnSync(process.execPath, ['split.mjs', 'stub.data'], {
    env: { ...process.env, ...env }, cwd: import.meta.dirname, encoding: 'utf8',
  });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /stub \| 1 \|/);
  fs.appendFileSync(perf, 'echo "broken sample"\n');
  fails('bench/sites/split.mjs', ['stub.data'], /Unparsed perf sample/, env);
});
