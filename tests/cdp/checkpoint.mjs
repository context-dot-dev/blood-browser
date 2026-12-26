// node tests/cdp/checkpoint.mjs BIN
import assert from 'node:assert/strict';
import path from 'node:path';
import { chromium } from 'playwright-core';

const browser = await chromium.launch({ executablePath: path.resolve(process.argv[2]) });
try {
  const page = await browser.newPage();
  const session = await page.context().newCDPSession(page);
  const restore = () => session.send('Blood.restore');
  await assert.rejects(restore, /checkpoint/);
  await page.setContent('<button>Seed</button>');
  await page.evaluate(() => {
    const button = document.querySelector('button');
    const bytes = new Uint8Array([7]);
    let count = 0;
    button.onclick = () => {
      bytes[0] += ++count;
      button.textContent = count + ':' + bytes[0];
    };
  });
  await session.send('Blood.checkpoint');
  const other = await page.context().newCDPSession(page);
  await assert.rejects(other.send('Blood.restore'), /checkpoint/);
  await other.detach();
  const branches = [];
  for (const n of [3, 1, 2]) {
    await restore();
    const result = await page.evaluate((n) => {
      const button = document.querySelector('button');
      const labels = [button.textContent];
      for (let i = 0; i < n; i++) {
        button.click();
        labels.push(button.textContent);
      }
      return labels.join(',');
    }, n);
    branches.push(result);
  }
  assert.deepEqual(branches, ['Seed,1:8,2:10,3:13', 'Seed,1:8', 'Seed,1:8,2:10']);
  await page.goto('data:text/html,<p>new document</p>');
  await assert.rejects(restore, /checkpoint/);
  console.log(JSON.stringify({ branches, crossSession: 'rejected', afterNavigation: 'rejected' }));
} finally {
  await browser.close();
}
