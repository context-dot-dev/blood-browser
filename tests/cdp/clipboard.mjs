// node tests/cdp/clipboard.mjs BIN
import assert from 'node:assert/strict';
import path from 'node:path';
import { chromium } from 'playwright-core';

const browser = await chromium.launch({ executablePath: path.resolve(process.argv[2]) });
try {
  const page = await browser.newPage();
  const session = await page.context().newCDPSession(page);
  const control = await browser.newBrowserCDPSession();
  const { targetInfo: { browserContextId } } = await session.send('Target.getTargetInfo');
  const origin = 'http://localhost';
  await page.route(origin + '/', route => route.fulfill({
    contentType: 'text/html', body: '<button>Copy</button>',
  }));
  await page.goto(origin + '/');

  // Use a raw evaluation so the first write has no implicit Playwright user gesture.
  const { result, exceptionDetails } = await session.send('Runtime.evaluate', {
    expression: `(async () => {
      window.permission = await navigator.permissions.query({ name: 'clipboard-write' });
      window.changes = [];
      permission.onchange = () => changes.push(permission.state);
      window.outcome = promise => promise.then(
        () => 'allowed', e => e instanceof DOMException ? e.name : String(e));
      document.querySelector('button').onclick = () => {
        window.clicked = outcome(navigator.clipboard.writeText('a'));
      };
      return {
        state: permission.state,
        writeText: await outcome(navigator.clipboard.writeText('a')),
        write: await outcome(navigator.clipboard.write([new ClipboardItem({'text/plain': 'a'})])),
      };
    })()`,
    userGesture: false, awaitPromise: true, returnByValue: true,
  });
  assert.equal(exceptionDetails, undefined, exceptionDetails?.exception?.description);
  await page.click('button');
  const initial = { ...result.value, click: await page.evaluate(() => window.clicked) };
  console.log(JSON.stringify(initial));
  assert.deepEqual(initial, {
    state: 'prompt', writeText: 'NotAllowedError', write: 'NotAllowedError', click: 'NotAllowedError',
  });

  const grant = permissions => control.send('Browser.grantPermissions', { browserContextId, origin, permissions });
  const set = (name, setting) => control.send('Browser.setPermission', {
    browserContextId, origin, permission: { name }, setting,
  });
  const state = () => page.evaluate(async () => (await navigator.permissions.query({ name: 'clipboard-write' })).state);
  const write = text => page.evaluate(value => outcome(navigator.clipboard.write([
    new ClipboardItem({ 'text/plain': value }),
  ])), text);
  const writeText = () => page.evaluate(() => outcome(navigator.clipboard.writeText('text')));
  const read = () => page.evaluate(() => navigator.clipboard.readText());

  await grant(['clipboardReadWrite']);
  assert.equal(await state(), 'granted');
  assert.equal(await writeText(), 'allowed');
  assert.equal(await read(), 'text');
  assert.equal(await write('item'), 'allowed');
  assert.equal(await read(), 'item');

  await set('clipboard-write', 'denied');
  assert.equal(await state(), 'denied');
  assert.equal(await writeText(), 'NotAllowedError');
  assert.equal(await write('changed'), 'NotAllowedError');
  assert.equal(await read(), 'item');

  await set('clipboardSanitizedWrite', 'prompt');
  assert.equal(await state(), 'prompt');
  assert.equal(await writeText(), 'NotAllowedError');
  await grant(['clipboardSanitizedWrite']);
  assert.equal(await state(), 'granted');
  assert.equal(await writeText(), 'allowed');
  assert.equal(await page.evaluate(() => outcome(navigator.clipboard.readText())), 'NotAllowedError');
  await set('clipboardReadWrite', 'denied');
  assert.equal(await state(), 'denied');
  assert.equal(await write('changed'), 'NotAllowedError');
  await grant(['clipboard-read', 'clipboard-write']);
  assert.equal(await read(), 'text');
  assert.deepEqual(await page.evaluate(() => changes), ['granted', 'denied', 'prompt', 'granted', 'denied', 'granted']);
} finally {
  await browser.close();
}
