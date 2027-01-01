import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

test('layout comparison fails on missing work and closes partially launched pairs', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'builds-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const stub = path.join(root, 'node_modules/playwright');
  fs.mkdirSync(stub, { recursive: true });
  fs.writeFileSync(path.join(stub, 'index.js'), `
    exports.chromium = { launch: async ({ executablePath }) => {
      if (executablePath.endsWith('broken')) throw Error('launch failure');
      return {
        isConnected: () => true,
        newPage: async () => ({ context: () => ({ addInitScript() {}, route() {}, routeWebSocket() {} }), close() {}, on() {}, goto() { throw Error('navigation failure'); } }),
        close: async () => require('fs').appendFileSync(process.env.PLAYWRIGHT + '/closed', 'x')
      };
    } };
  `);
  const run = (...args) => {
    const result = spawnSync(process.execPath, ['builds.mjs', ...args], {
      cwd: import.meta.dirname, encoding: 'utf8', timeout: 10000, env: { ...process.env, PLAYWRIGHT: root },
    });
    assert.ifError(result.error);
    assert.equal(result.status, 1, result.stdout);
    return result.stderr;
  };
  fs.mkdirSync(path.join(root, 'cases'));
  assert.match(run(), /Expected BEFORE/);
  assert.match(run('a', 'b', root, 'cases'), /No layout documents/);
  fs.writeFileSync(path.join(root, 'cases/test.html'), '<p>text</p>');
  assert.match(run('a', 'b', root, 'cases', '--shard', '2\/2'), /Expected --shard/);
  assert.match(run('a', 'broken', root, 'cases'), /launch failure/);
  const closed = path.join(root, 'closed');
  assert.equal(fs.readFileSync(closed, 'utf8'), 'x');
  assert.match(run('a', 'b', root, 'cases'), /navigation failure/);
  assert.equal(fs.readFileSync(closed, 'utf8'), 'xxx');
});

test('WPT aliases serve checkout CSS; other hosts and ports never compare equal', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aliases-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const stub = path.join(root, 'node_modules/playwright');
  fs.mkdirSync(stub, { recursive: true });
  fs.mkdirSync(path.join(root, 'css/support'), { recursive: true });
  fs.writeFileSync(path.join(root, 'css/support/example.css'), 'p { width: 123px }');
  fs.writeFileSync(path.join(root, 'css/page.html'), '<p>text</p>');
  fs.writeFileSync(path.join(stub, 'index.js'), `
    const assert = require('node:assert/strict');
    exports.chromium = { launch: async () => ({
      close() {},
      async newPage(options) {
        assert.equal(options.offline, true);
        assert.equal(options.serviceWorkers, 'block');
        let handle;
        return {
          context: () => ({ addInitScript() {}, route(pattern, fn) { handle = fn; }, routeWebSocket() {} }),
          on() {}, close() {},
          async goto() {
            for (const origin of JSON.parse(process.env.ORIGINS)) {
              await handle({
                request: () => ({
                  url: () => origin ? origin + '/css/support/example.css?v=1' : 'support/example.css',
                  frame: () => ({ url: () => 'http://wpt.test/css/page.html' }),
                }),
                abort: () => assert.equal(process.env.EXPECT, 'unsupported'),
                fulfill({ body }) { assert.equal(body.toString(), 'p { width: 123px }'); }
              });
            }
            return { ok: () => true };
          },
          evaluateHandle() { return { dispose() {} }; },
          evaluate(fn) { return fn.name === 'boxes' ? '[["html"]]' : fn.constructor.name === 'AsyncFunction'; },
          async waitForFunction() {
            if (process.env.WAIT === 'stuck') throw Object.assign(Error('stuck'), { name: 'TimeoutError' });
          }
        };
      }
    }) };
  `);
  function check(expect, origins, wait = 'ready') {
    const r = spawnSync(process.execPath, ['builds.mjs', 'a', 'b', root, 'css'], {
      cwd: import.meta.dirname, encoding: 'utf8', timeout: 15000,
      env: { ...process.env, PLAYWRIGHT: root, EXPECT: expect, WAIT: wait, ORIGINS: JSON.stringify(origins) },
    });
    assert.ifError(r.error);
    assert.equal(r.status, expect === 'same' ? 0 : 1, r.stderr);
    const counts = JSON.parse(r.stdout);
    assert.equal(counts[expect], 1, r.stderr);
    if (expect === 'unsupported') assert.equal(counts.same, 0);
  }
  const aliases = [null]; // Also exercise a relative request from the test document.
  for (const domain of ['web-platform.test', 'not-web-platform.test']) {
    for (const prefix of ['', 'www.', 'www1.', 'www2.', 'xn--lve-6lad.', 'xn--n8j6ds53lwwkrqhv28a.', 'www1.élève.']) {
      const host = prefix + domain;
      for (const port of ['', ':8000', ':8001', ':8002', ':8003']) aliases.push('http://' + host + port);
      for (const port of ['', ':8443', ':8444', ':8445', ':8446', ':9000']) aliases.push('https://' + host + port);
    }
  }
  check('same', aliases);
  check('unsupported', [], 'stuck');
  for (const origin of ['https://www.web-platform.test.invalid', 'http://www.web-platform.test:8443',
    'http://nonexistent.web-platform.test', 'https://www.www.www.not-web-platform.test']) {
    check('unsupported', [origin]);
  }
});

test('reftest events, module MIME and broken setup are handled before claiming equality', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ready-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const stub = path.join(root, 'node_modules/playwright');
  fs.mkdirSync(stub, { recursive: true });
  fs.mkdirSync(path.join(root, 'cases'));
  fs.writeFileSync(path.join(root, 'cases/page.html'), '<html class="reftest-wait">');
  fs.writeFileSync(path.join(root, 'setup.mjs'), 'export default 1');
  fs.writeFileSync(path.join(stub, 'index.js'), `
    exports.chromium = { launch: async () => ({
      close() {}, isConnected: () => true,
      async newPage() {
        let handle, events = {}, rendered = 0;
        const mode = process.env.MODE;
        const root = {
          classList: { contains: () => !rendered },
          dispatchEvent(e) { if (e.type === 'TestRendered' && e.bubbles) rendered++; }
        };
        global.document = { documentElement: root, fonts: { ready: Promise.resolve() } };
        global.requestAnimationFrame = cb => cb();
        const p = {
          context: () => ({ addInitScript() {}, route(pattern, fn) { handle = fn; }, routeWebSocket() {} }),
          on(k, fn) { events[k] = fn; }, close() {}, mainFrame: () => p,
          url: () => 'http://wpt.test/cases/page.html',
          async goto() {
            if (mode === 'module') await handle({
              request: () => ({ url: () => 'http://wpt.test/setup.mjs', resourceType: () => 'script' }),
              fulfill({ contentType }) { if (contentType !== 'text/javascript') throw Error('bad module MIME'); }
            });
            if (mode === 'throw') events.pageerror?.(Error('setup failed'));
            if (mode === 'reload') { events.framenavigated?.(p); events.framenavigated?.(p); }
            return { ok: () => true };
          },
          evaluateHandle() { return { dispose() {} }; },
          async evaluate(fn) {
            if (mode === 'event' && fn.constructor.name === 'AsyncFunction' && !fn.length) {
              const value = await Function('document', 'return (' + fn + ')()')({ documentElement: root, fonts: { ready: Promise.resolve() } });
              if (rendered !== 1) throw Error('missing or duplicate TestRendered');
              return value;
            }
            return fn.name === 'boxes' ? '[["html"]]' : false;
          },
          async waitForFunction() {}
        };
        return p;
      }
    }) };
  `);
  for (const mode of ['event', 'module', 'throw', 'reload']) {
    const r = spawnSync(process.execPath, ['builds.mjs', 'a', 'b', root, 'cases'], {
      cwd: import.meta.dirname, encoding: 'utf8', timeout: 15000,
      env: { ...process.env, PLAYWRIGHT: root, MODE: mode },
    });
    const good = ['module', 'event'].includes(mode);
    assert.equal(r.status, good ? 0 : 1, mode + r.stderr);
    assert.equal(JSON.parse(r.stdout)[good ? 'same' : 'unsupported'], 1);
  }
});

test('geometry waits for asynchronous testharness completion and rejects stuck runners', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const stub = path.join(root, 'node_modules/playwright');
  fs.mkdirSync(stub, { recursive: true });
  fs.mkdirSync(path.join(root, 'resources'));
  fs.writeFileSync(path.join(root, 'resources/testharnessreport.js'), '// vendor hook');
  fs.mkdirSync(path.join(root, 'cases'));
  fs.writeFileSync(path.join(root, 'cases/async.html'), '<p>text</p>');
  fs.writeFileSync(path.join(stub, 'index.js'), `
    exports.chromium = { launch: async () => ({
      close() {}, isConnected: () => true,
      async newPage() {
        let handle, complete, output = true, win = {};
        return {
          mainFrame: () => null,
          context: () => ({ addInitScript() {}, route(pattern, fn) { handle = fn; }, routeWebSocket() {} }),
          on() {}, close() {},
          async goto() {
            await handle({
              request: () => ({ frame: () => null, url: () => 'http://wpt.test/resources/testharnessreport.js' }),
              fulfill({body}) {
                Function('self','document','setup','add_completion_callback',body.toString())(
                  win, { querySelector: () => null }, o => output = o.output, cb => complete = cb);
              }
            });
            return { ok: () => true };
          },
          async waitForFunction(fn) {
            if (process.env.STUCK === 'yes') throw Object.assign(Error('stuck'), { name: 'TimeoutError' });
            complete([], { status: 0 });
            if (!Function('self', 'return (' + fn + ')()')(win)) throw Error('not ready');
          },
          evaluateHandle() { return { dispose() {} }; },
          async evaluate(fn) {
            if (fn.name !== 'boxes') return false;
            if (output || !win.__bbResult) throw Error('sampled before completion');
            return '[["html"]]';
          }
        };
      }
    }) };
  `);
  for (const stuck of ['no', 'yes']) {
    const r = spawnSync(process.execPath, ['builds.mjs', 'a', 'b', root, 'cases'], {
      cwd: import.meta.dirname, encoding: 'utf8', timeout: 15000,
      env: { ...process.env, PLAYWRIGHT: root, STUCK: stuck },
    });
    assert.equal(r.status, stuck === 'no' ? 0 : 1, r.stderr);
    assert.equal(JSON.parse(r.stdout)[stuck === 'no' ? 'same' : 'unsupported'], 1);
  }
});

test('large edits remove the largest subtree, replace all children and restore their identities', async () => {
  const { largeEdits } = await import('../../bench/sites/boxes.mjs');
  const small = { childNodes: [] }, text = { nodeType: 3, childNodes: [] };
  const big = { childNodes: [{ childNodes: [{ childNodes: [] }] }] };
  const body = {
    childNodes: [small, text, big],
    removeChild(node) { this.childNodes.splice(this.childNodes.indexOf(node), 1); },
    replaceChildren(node) { this.childNodes = node.fragment ?? [node]; },
  };
  const original = [...body.childNodes];
  globalThis.document = {
    body, createElementNS: () => ({}),
    createDocumentFragment: () => ({ fragment: [], appendChild(node) { this.fragment.push(node); } }),
  };
  try {
    const change = largeEdits();
    change('remove');
    assert.deepEqual(body.childNodes, [small, text]);
    change('replace');
    assert.equal(body.childNodes.length, 1);
    assert.ok(!original.includes(body.childNodes[0]));
    change('restore');
    assert.equal(body.childNodes.length, original.length);
    original.forEach((node, i) => assert.equal(body.childNodes[i], node));
  } finally { delete globalThis.document; }
});

test('standalone SVG retains the runner style throughout all three large edits', async () => {
  const { largeEdits } = await import('../../bench/sites/boxes.mjs');
  const circle = { childNodes: [], contains: () => false };
  const still = { childNodes: [{ childNodes: [] }] };
  const svg = {
    localName: 'svg', namespaceURI: 'http://www.w3.org/2000/svg',
    childNodes: [circle, still],
    removeChild(node) {
      assert.notEqual(node, still);
      this.childNodes.splice(this.childNodes.indexOf(node), 1);
    },
    insertBefore(node, anchor) {
      assert.equal(anchor, still);
      this.childNodes.splice(this.childNodes.indexOf(anchor), 0, node);
    },
    replaceChildren() { assert.fail('would disconnect the harness stylesheet'); },
  };
  globalThis.document = { body: null, head: null, documentElement: svg, createElementNS: () => ({}) };
  try {
    const change = largeEdits(still);
    change('remove');
    assert.deepEqual(svg.childNodes, [still]);
    change('replace');
    assert.equal(svg.childNodes.length, 2);
    assert.equal(svg.childNodes[1], still);
    change('restore');
    assert.deepEqual(svg.childNodes, [circle, still]);
  } finally { delete globalThis.document; }
});

test('seeded edits ignore the runner style but not a fixture style in SVG', async () => {
  const { edit } = await import('../../bench/sites/boxes.mjs');
  const still = { style: { cssText: '' }, contains: () => false }, authored = { style: { cssText: '' }, contains: () => false };
  const svg = { querySelectorAll: () => [still] };
  globalThis.document = { body: null, head: null, documentElement: svg };
  globalThis.window = {};
  try {
    assert.equal(edit({ index: 2, still }), 'empty');
    svg.querySelectorAll = () => [authored, still];
    assert.equal(edit({ index: 2, still }), 'style');
    assert.notEqual(authored.style.cssText, '');
    assert.equal(still.style.cssText, '');
  } finally { delete globalThis.document; delete globalThis.window; }
});
