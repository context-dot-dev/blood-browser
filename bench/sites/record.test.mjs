import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { record } from './record.mjs';

// Only the browser is a stub. As in Playwright, the HAR appears on close.
function browser(status) {
  return {
    async newContext({ recordHar }) {
      return {
        async addInitScript() {},
        async newPage() {
          return {
            async goto() { return { ok: () => status === 200, status: () => status }; },
            async waitForLoadState() {},
            async evaluate() { return { title: 'new' }; },
            async screenshot({ path }) { fs.writeFileSync(path, 'screenshot'); },
          };
        },
        async close() { fs.writeFileSync(recordHar.path, JSON.stringify({ log: { entries: [{}] } })); },
      };
    },
  };
}

test('only a completed recording replaces the previous one', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'record-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dir = path.join(root, 'site'), meta = path.join(dir, 'meta.json');
  fs.mkdirSync(dir);
  fs.writeFileSync(meta, 'previous');
  const save = status => record(browser(status), dir, 'site', { url: 'https://example.test/entry' });
  await assert.rejects(save(503), /503/);
  assert.equal(fs.readFileSync(meta, 'utf8'), 'previous');
  assert.deepEqual(fs.readdirSync(root), ['site']);

  // Fail just the promotion, after the old directory has moved aside.
  const rename = fs.renameSync;
  const mock = t.mock.method(fs, 'renameSync', (from, to) => {
    if (to === dir && !from.endsWith('.old')) {
      assert.equal(JSON.parse(fs.readFileSync(path.join(from, 'meta.json'))).requests, 1);
      throw Error('promotion failed');
    }
    rename(from, to);
  });
  await assert.rejects(save(200), /promotion failed/);
  mock.mock.restore();
  assert.equal(fs.readFileSync(meta, 'utf8'), 'previous');
  assert.deepEqual(fs.readdirSync(root), ['site']);

  await save(200);
  assert.equal(JSON.parse(fs.readFileSync(meta)).title, 'new');
  assert.deepEqual(fs.readdirSync(dir).sort(), ['meta.json', 'page.har', 'recorded.png']);
  assert.deepEqual(fs.readdirSync(root), ['site']);
});
