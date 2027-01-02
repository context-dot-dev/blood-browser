// node tests/cdp/goto-memory.mjs BIN
// Keep a large object graph alive until the next navigation in the same tab.
import assert from 'node:assert/strict';
import http from 'node:http';
import {chromium} from 'playwright-core';

const server = http.createServer((req, res) => {
  res.setHeader('Content-Type', 'text/html');
  res.end(`<!doctype html><title>loading</title><script>
    window.keep = Array.from({length: 150000}, (_, i) => ({i, s: 'x' + i, a: [i, i + 1]}));
    document.title = 'ready';
  </script>`);
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const base = 'http://127.0.0.1:' + server.address().port;
let browser;
try {
  browser = await chromium.launch({executablePath: process.argv[2]});
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  for (let i = 0; i < 50; i++) {
    await page.goto(base + '/?' + i);
    assert.deepEqual(errors, [], 'script error on load ' + (i + 1));
    assert.deepEqual(await page.evaluate(() => [document.title, window.keep?.length, window.keep?.[149999]]),
      ['ready', 150000, {i: 149999, s: 'x149999', a: [149999, 150000]}], 'incomplete load ' + (i + 1));
  }
  console.log('50 navigations in one tab passed');
} finally {
  await browser?.close();
  server.closeAllConnections();
  server.close();
}
