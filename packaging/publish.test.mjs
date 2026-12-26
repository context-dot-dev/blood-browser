import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { plan, stamp } from './version.mjs';
import { publishAll } from './npm/publish.mjs';

function sandbox(t) {
  const cwd = process.cwd();
  const dir = mkdtempSync(join(tmpdir(), 'blood-publish-'));
  process.chdir(dir);
  t.after(() => {
    process.chdir(cwd);
    rmSync(dir, { recursive: true, force: true });
  });
}

test('choose a patch, resume the same commit, reject stale runs and occupied tags', t => {
  sandbox(t);
  const git = (...args) => execFileSync('git', args);
  const commit = () => git('-c', 'user.name=Test', '-c', 'user.email=test@example.org',
    'commit', '--allow-empty', '--no-gpg-sign', '-qm', 'release');
  git('init', '-q');
  commit();
  git('tag', 'v0.1.9');
  assert.deepEqual(plan('v0.1.9'), { version: '0.1.9', resume: true });
  commit();
  assert.deepEqual(plan('v0.1.9'), { version: '0.1.10', resume: false });
  assert.throws(() => plan('v0.1.9-beta'));
  git('tag', 'v0.1.10');
  assert.throws(() => plan('v0.1.9'), /already exists/);
  git('checkout', '-q', '--detach', 'v0.1.9');
  assert.throws(() => plan('v0.1.10'));
});

test('stamp the CLI, package and embedded MCP version in a disposable checkout', t => {
  sandbox(t);
  mkdirSync('pkg/app', { recursive: true });
  for (const file of ['main', 'package', 'mcp']) {
    const path = 'pkg/app/' + file + '.blood';
    copyFileSync(new URL('../' + path, import.meta.url), path);
  }
  assert.throws(() => stamp('0.1.2\nversion=bad'));
  stamp('1.20.34');
  const read = name => readFileSync('pkg/app/' + name + '.blood', 'utf8');
  assert.ok(read('main').includes('pub const VERSION: str = "1.20.34"'));
  assert.ok(read('package').includes('version: "1.20.34"'));
  const info = read('mcp').match(/^priv const MCP_INFO: str = (.+)$/m)[1];
  assert.deepEqual(JSON.parse(JSON.parse(info)), { name: 'blood-browser', version: '1.20.34' });
  writeFileSync('pkg/app/mcp.blood', '');
  assert.throws(() => stamp('1.20.35'), /Missing/);
});

test('stop on partial failure, resume in platform-first order, and never overwrite a version', async t => {
  sandbox(t);
  mkdirSync('npm');
  const files = ['-win32-x64', '-linux-x64', '-linux-arm64', '-darwin-arm64', ''].map(suffix =>
    'npm/context-dot-dev-blood-browser' + suffix + '-0.1.2.tgz');
  for (const file of files) writeFileSync(file, file);
  const uploaded = [];
  const read = async name => {
    const file = 'npm/' + name.slice(1).replaceAll('/', '-') + '-0.1.2.tgz';
    const integrity = 'sha512-' + createHash('sha512').update(file).digest('base64');
    return { versions: uploaded.includes(file) ? { '0.1.2': { dist: { integrity } } } : {} };
  };
  await assert.rejects(publishAll('0.1.2', read, file => {
    assert.equal(file, files[0]);
    throw new Error('Windows publisher unavailable');
  }), /Windows publisher unavailable/);
  assert.deepEqual(uploaded, []);
  await assert.rejects(publishAll('0.1.2', read, file => {
    if (file === files[1]) throw new Error('registry unavailable');
    uploaded.push(file);
  }), /registry unavailable/);
  assert.deepEqual(uploaded, [files[0]]);
  const push = file => uploaded.push(file);
  await publishAll('0.1.2', read, push);
  await publishAll('0.1.2', read, push);
  assert.deepEqual(uploaded, files);
  writeFileSync(files[0], 'different contents');
  await assert.rejects(publishAll('0.1.2', read, push), /different contents/);
  assert.deepEqual(uploaded, files);
});

test('the npm entry point rejects forks, PRs and other refs before reading tarballs', () => {
  const env = {
    GITHUB_REPOSITORY: 'context-dot-dev/blood-browser',
    GITHUB_REF: 'refs/heads/main',
    GITHUB_EVENT_NAME: 'push',
    ACTIONS_ID_TOKEN_REQUEST_URL: 'https://example.invalid',
  };
  for (const change of [
    { GITHUB_REPOSITORY: 'fork/blood-browser' },
    { GITHUB_EVENT_NAME: 'pull_request' },
    { GITHUB_REF: 'refs/heads/feature' },
    { ACTIONS_ID_TOKEN_REQUEST_URL: '' },
  ]) {
    const result = spawnSync(process.execPath, ['packaging/npm/publish.mjs', '0.1.2'], {
      encoding: 'utf8', env: { ...env, ...change },
    });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /requires the main branch GitHub Actions OIDC job/);
  }
});

test('pack.mjs rejects empty, truncated and unreadable programs with its own message', t => {
  sandbox(t);
  const pack = fileURLToPath(new URL('./npm/pack.mjs', import.meta.url));
  for (const [system, bytes, message] of [
    ['linux-x64', Buffer.alloc(0), /is not a 64-bit ELF program for linux-x64/],
    ['linux-x64', Buffer.from([0x7f, 0x45, 0x4c, 0x46, 2]), /is not a 64-bit ELF program for linux-x64/],
    ['darwin-arm64', Buffer.from([0xcf, 0xfa, 0xed, 0xfe]), /is not an arm64 Mach-O program/],
    ['linux-x64', Buffer.from([0x1f, 0x8b, 0x08, 0x00]), /is not a readable gzip file/],
  ]) {
    writeFileSync('program', bytes);
    const result = spawnSync(process.execPath, [pack, '--out', 'out', '--allow-missing', '--no-dry-run', '--' + system, 'program'], { encoding: 'utf8' });
    assert.equal(result.status, 1);
    assert.match(result.stderr, message);
    assert.match(result.stderr, /^pack\.mjs: /);
    assert.doesNotMatch(result.stderr, /RangeError|ERR_BUFFER|ERR_OUT_OF_RANGE|pack\.mjs:\d+/);
  }
});
