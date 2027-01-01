// node packaging/npm/test/windows.mjs
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'blood-browser pack '));
const input = path.join(dir, 'program.exe');
const pack = [path.join(here, '../pack.mjs'), '--out', dir, '--allow-missing', '--no-dry-run', '--win32-x64', input];
const name = '@context-dot-dev/blood-browser-win32-x64';
const launcher = path.join(dir, 'blood-browser', 'launcher.cjs');
const manifest = (folder) => JSON.parse(fs.readFileSync(path.join(folder, 'package.json'), 'utf8'));

try {
  // A minimal PE header with the version marker the packer reads from the program.
  const pe = Buffer.alloc(512);
  pe.write('MZ');
  pe.writeUInt32LE(128, 0x3c);
  pe.write('PE', 128);
  pe.writeUInt16LE(0x8664, 132);
  pe.writeUInt16LE(240, 148);
  pe.writeUInt16LE(2, 150);
  pe.writeUInt16LE(0x20b, 152);
  pe.write('{"name":"blood-browser","version":"0.1.1"}', 400);
  for (const [offset, value] of [[0, 0], [0x3c, 511], [128, 0], [132, 0xaa64], [150, 0x2002], [152, 0x10b]]) {
    const bad = Buffer.from(pe);
    bad.writeUInt16LE(value, offset);
    fs.writeFileSync(input, bad);
    const r = spawnSync(process.execPath, pack, { encoding: 'utf8' });
    assert.equal(r.status, 1);
    assert.match(r.stderr, /not a 64-bit PE executable for win32-x64/);
  }

  fs.writeFileSync(input, pe);
  execFileSync(process.execPath, pack, { stdio: 'inherit' });
  const staged = path.join(dir, 'blood-browser-win32-x64');
  const sums = fs.readFileSync(path.join(dir, 'SHA256SUMS'), 'utf8').trim().split('\n');
  assert.equal(sums.length, 3);
  for (const line of sums) {
    const [hash, file] = line.split('  ');
    assert.equal(hash, createHash('sha256').update(fs.readFileSync(path.join(dir, file))).digest('hex'));
  }
  const pkg = manifest(staged);
  assert.equal(pkg.name, name);
  assert.deepEqual(pkg.os, ['win32']);
  assert.deepEqual(pkg.cpu, ['x64']);
  assert.ok(pkg.files.includes('bin/blood-browser.exe'));
  assert.deepEqual(fs.readFileSync(path.join(staged, 'bin/blood-browser.exe')), pe);
  assert.deepEqual(manifest(path.dirname(launcher)).optionalDependencies, { [name]: '0.1.1' });
  assert.ok(manifest(path.dirname(launcher)).files.includes('update.cjs'));
  assert.ok(fs.existsSync(path.join(dir, 'blood-browser/update.cjs')));
  execFileSync(process.execPath, [path.join(here, 'launcher-systems.cjs'), launcher], { stdio: 'inherit' });

  if (process.platform === 'win32' && process.arch === 'x64') {
    // Use Node as a stand-in executable to exercise the real Windows spawn path.
    const installed = path.join(dir, 'node_modules', name);
    fs.mkdirSync(path.join(installed, 'bin'), { recursive: true });
    fs.copyFileSync(path.join(staged, 'package.json'), path.join(installed, 'package.json'));
    fs.copyFileSync(process.execPath, path.join(installed, 'bin/blood-browser.exe'));
    const r = spawnSync(process.execPath, [launcher, '-e', 'console.log(process.argv[1]); process.exitCode = 7', 'a & b'], { encoding: 'utf8' });
    assert.equal(r.status, 7, r.stderr);
    assert.equal(r.stdout.trim(), 'a & b');
    assert.equal(r.stderr, '');

    // What Windows reports when the program meets an instruction the processor doesn't have.
    const illegal = spawnSync(process.execPath, [launcher, '-e', 'console.log("out"); process.exit(0xC000001D)'], { encoding: 'utf8' });
    assert.equal(illegal.status, 0xC000001D);
    assert.equal(illegal.stdout, 'out\n');
    assert.match(illegal.stderr, /^blood-browser: the program stopped on an illegal instruction\. .*x86-64-v3.*\n$/);
  }
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}
