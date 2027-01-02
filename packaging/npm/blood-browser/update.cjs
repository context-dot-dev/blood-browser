// Best effort, after successful direct launches only. Never invoke a PATH shim or a shell.
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { spawn, execFileSync } = require('node:child_process');
const name = '@context-dot-dev/blood-browser';
const native = name + '-' + process.platform + '-' + process.arch;
const windows = process.platform === 'win32';
const nodeDir = path.dirname(process.execPath);
const modules = windows ? 'node_modules' : 'lib/node_modules';
const cli = path.resolve(nodeDir, windows ? '.' : '..', modules, 'npm/bin/npm-cli.js');
const day = 86400000;

// Deliberately support only conventional npm prefixes, with a physical, nested
// native package. Reject npm link, local hoists, npx caches and store symlinks.
function location(bin) {
  const prefix = windows ? path.join(process.env.APPDATA, 'npm') : path.dirname(nodeDir);
  const root = path.join(prefix, modules);
  const dir = path.join(root, name);
  if (__dirname !== dir || fs.realpathSync(dir) !== dir || !fs.existsSync(cli)) return;
  const expected = path.join(dir, 'node_modules', native, 'bin', windows ? 'blood-browser.exe' : 'blood-browser');
  if (bin !== expected || fs.realpathSync(expected) !== expected) return;
  if (windows) {
    const shim = fs.readFileSync(path.join(prefix, 'blood-browser.cmd'), 'utf8');
    if (!shim.includes('node_modules\\@context-dot-dev\\blood-browser\\launcher.cjs')) return;
  } else if (fs.realpathSync(path.join(prefix, 'bin/blood-browser')) !== path.join(dir, 'launcher.cjs')) return;
  fs.accessSync(root, fs.constants.W_OK);
  return { prefix, root, state: path.join(prefix, '.blood-browser-update') };
}

function due(state) {
  const last = fs.lstatSync(state, { throwIfNoEntry: false });
  return !last || (last.isDirectory() && Date.now() - last.mtimeMs >= day);
}

function cleanEnv() {
  // Drop project npm_config_*, NODE_OPTIONS, NODE_PATH, PATH etc.
  const env = { PATH: nodeDir, BLOOD_BROWSER_AUTO_UPDATE: '1' };
  for (const key of ['HOME', 'USERPROFILE', 'SystemRoot', 'APPDATA', 'LOCALAPPDATA']) {
    if (process.env[key]) env[key] = process.env[key];
  }
  return env;
}

exports.pending = function (bin) {
  const target = location(bin);
  if (!target || !due(target.state)) return;
  return () => {
    const worker = spawn(process.execPath, [__filename], {
      env: cleanEnv(), cwd: nodeDir, detached: true, windowsHide: true, stdio: 'ignore',
    });
    worker.on('error', () => {});
    worker.unref();
  };
};

function npm(...args) {
  return execFileSync(process.execPath, [cli, ...args, '--global', '--ignore-scripts', '--no-audit', '--no-fund',
    '--fetch-retries=0', '--fetch-timeout=20000'], {
    env: cleanEnv(), cwd: nodeDir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'],
    timeout: 60000, killSignal: 'SIGKILL', windowsHide: true,
  }).trim();
}

function check() {
  const manifest = require('./package.json');
  const current = manifest.version;
  const stable = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
  if (manifest.name !== name || !stable.test(current) || manifest.optionalDependencies[native] !== current) return;
  const bin = path.join(__dirname, 'node_modules', native, 'bin', windows ? 'blood-browser.exe' : 'blood-browser');
  const target = location(bin);
  if (!target || !due(target.state)) return;
  const { state, root, prefix } = target;
  // Atomic per-day claim, including failed attempts. A crashed worker needs no cleanup.
  fs.mkdirSync(state, { recursive: true, mode: 0o700 });
  const today = Math.floor(Date.now() / day);
  fs.mkdirSync(path.join(state, String(today)));
  for (const entry of fs.readdirSync(state)) {
    if (/^\d+$/.test(entry) && Number(entry) < today) fs.rmdirSync(path.join(state, entry));
  }
  if (npm('root') !== root) return;
  const next = JSON.parse(npm('view', name + '@latest', 'version', 'optionalDependencies', '--json'));
  if (!stable.test(next.version) || next.optionalDependencies[native] !== next.version) return;
  const old = current.split('.').map(BigInt);
  const parts = next.version.split('.').map(BigInt);
  const change = parts.findIndex((n, i) => n !== old[i]);
  if (change < 0 || parts[change] < old[change]) return;

  // npm can silently omit failed optional downloads. Fetch both before touching the prefix.
  const spec = name + '@' + next.version;
  npm('cache', 'add', spec, native + '@' + next.version);
  if (!location(bin) || JSON.parse(fs.readFileSync(path.join(__dirname, 'package.json'))).version !== current) return;
  npm('install', '--prefix', prefix, '--include=optional', '--prefer-offline', spec);
}

if (require.main === module && process.env.BLOOD_BROWSER_AUTO_UPDATE === '1' &&
    process.env.CI === undefined && process.env.BLOOD_BROWSER_NO_UPDATE_NOTIFIER === undefined) {
  try { check(); } catch {} // Offline, unwritable, already claimed or unsupported npm.
}
