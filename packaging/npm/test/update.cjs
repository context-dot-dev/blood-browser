// node packaging/npm/test/update.cjs — offline Unix fixture, no real npm or network
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawn, spawnSync } = require('node:child_process');
const test = require('node:test');
const { once } = require('node:events');

test('only direct, opted-in npm global launches upgrade after success', { skip: process.platform === 'win32' }, async t => {
  const prefix = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'bb test & ')));
  t.after(() => fs.rmSync(prefix, { recursive: true, force: true }));
  const root = path.join(prefix, 'lib/node_modules');
  const name = '@context-dot-dev/blood-browser';
  const native = name + '-' + process.platform + '-' + process.arch;
  const dir = path.join(root, name);
  const node = path.join(prefix, 'bin/node');
  const launcher = path.join(dir, 'launcher.cjs');
  const state = path.join(prefix, '.blood-browser-update');
  const project = path.join(prefix, 'project');
  function write(file, contents) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, contents, { mode: 0o755 });
  }
  fs.mkdirSync(path.dirname(node));
  fs.copyFileSync(process.execPath, node, fs.constants.COPYFILE_FICLONE);
  fs.cpSync(path.join(__dirname, '../blood-browser'), dir, { recursive: true });
  fs.symlinkSync(launcher, path.join(prefix, 'bin/blood-browser'));
  write(path.join(dir, 'package.json'), JSON.stringify({ name, version: '1.9.9', optionalDependencies: { [native]: '1.9.9' } }));
  const dep = path.join(dir, 'node_modules', native);
  write(path.join(dep, 'package.json'), '{"version":"1.9.9"}');
  write(path.join(dep, 'bin/blood-browser'), '#!/bin/sh\necho "$1"\nexit "$2"\n');
  write(path.join(project, '.npmrc'), 'registry=http://invalid/');
  write(path.join(project, 'npm'), '#!/bin/sh\ntouch BAD');
  const log = path.join(prefix, 'calls');
  const calls = () => fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n').map(JSON.parse) : [];
  write(path.join(root, 'npm/bin/npm-cli.js'), `
    const fs = require('node:fs');
    const args = process.argv.slice(2);
    const home = process.env.HOME;
    if (process.cwd() !== home + '/bin' || process.env.npm_config_registry || process.env.NODE_OPTIONS ||
        !args.includes('--global') || !args.includes('--ignore-scripts')) process.exit(2);
    fs.appendFileSync(home + '/calls', JSON.stringify(args) + '\\n');
    const mode = fs.readFileSync(home + '/mode', 'utf8');
    console.error('must not leak');
    if (args[0] === 'install') fs.writeFileSync(home + '/installed', 'done');
    if (args[0] === 'root') console.log(mode === 'other' ? '/other' : home + '/lib/node_modules');
    if (args[0] === 'view') console.log(JSON.stringify({version: mode, optionalDependencies: {
      ['${native}']: mode === '2.0.1' ? '1.9.9' : mode
    }}));
    if (args[0] === 'cache' && mode === '2.0.2') process.exit(1);
  `);
  const env = { HOME: prefix, PATH: project, NODE_OPTIONS: '--no-warnings', npm_config_registry: 'http://invalid/',
    BLOOD_BROWSER_AUTO_UPDATE: '1' };
  function run(extra = {}, code = 0, file = launcher) {
    const r = spawnSync(node, [file, 'mcp', String(code)], { cwd: project, env: { ...env, ...extra }, encoding: 'utf8' });
    assert.equal(r.status, code, r.stderr);
    assert.equal(r.stdout, 'mcp\n');
    assert.equal(r.stderr, '');
  }
  write(path.join(prefix, 'mode'), '1.10.0');
  for (const extra of [{ BLOOD_BROWSER_AUTO_UPDATE: '' }, { BLOOD_BROWSER_AUTO_UPDATE: '0' }, { CI: 'true' }, { CI: '' }, { BLOOD_BROWSER_NO_UPDATE_NOTIFIER: '1' },
    { npm_execpath: 'npm' }, { npm_config_user_agent: 'pnpm' }]) run(extra);
  run({}, 7);
  for (const location of ['project/node_modules', '_npx/hash/node_modules', '.pnpm/store/node_modules']) {
    const local = path.join(prefix, location, name);
    fs.cpSync(dir, local, { recursive: true });
    run({}, 0, path.join(local, 'launcher.cjs'));
  }
  const dev = path.join(prefix, 'dev');
  fs.renameSync(dir, dev);
  fs.symlinkSync(dev, dir);
  run();
  fs.unlinkSync(dir);
  fs.renameSync(dev, dir);
  assert.equal(fs.existsSync(state), false);
  assert.deepEqual(calls(), []);

  run();
  run();
  // File creation precedes the first append. Never parse the log while npm is writing it.
  const installed = path.join(prefix, 'installed');
  for (let i = 0; i < 100 && !fs.existsSync(installed); i++) await new Promise(resolve => setTimeout(resolve, 50));
  assert.ok(fs.existsSync(installed));
  run();
  assert.deepEqual(calls().map(a => a[0]), ['root', 'view', 'cache', 'install']);
  assert.deepEqual(calls()[2].slice(0, 4), ['cache', 'add', name + '@1.10.0', native + '@1.10.0']);
  assert.deepEqual(calls()[3].slice(0, 6), ['install', '--prefix', prefix, '--include=optional', '--prefer-offline', name + '@1.10.0']);
  assert.equal(fs.existsSync(path.join(project, 'BAD')), false);

  // Expire yesterday's successful claim, then race workers for the next one.
  fs.unlinkSync(log);
  fs.renameSync(path.join(state, fs.readdirSync(state)[0]), path.join(state, '1'));
  fs.utimesSync(state, 1, 1);
  const worker = path.join(dir, 'update.cjs');
  const opts = { cwd: project, env };
  await Promise.all(Array.from({ length: 5 }, async () => {
    const [code] = await once(spawn(node, [worker], opts), 'exit');
    assert.equal(code, 0);
  }));
  assert.deepEqual(calls().map(a => a[0]), ['root', 'view', 'cache', 'install']);
  assert.equal(fs.readdirSync(state).length, 1);

  for (const mode of ['other', '1.9.9', '1.8.0', '2.0.0-beta', '2.0.1', '2.0.2']) {
    fs.rmSync(state, { recursive: true });
    fs.unlinkSync(log);
    write(path.join(prefix, 'mode'), mode);
    const r = spawnSync(node, [worker], opts);
    assert.equal(r.status, 0);
    assert.deepEqual(calls().map(a => a[0]), mode === 'other' ? ['root'] :
      mode === '2.0.2' ? ['root', 'view', 'cache'] : ['root', 'view']);
  }
});
