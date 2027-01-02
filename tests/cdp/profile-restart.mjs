// node tests/cdp/profile-restart.mjs /path/to/blood-browser
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import puppeteer from 'puppeteer-core';

const userDataDir = await mkdtemp(join(tmpdir(), 'blood-profile-'));
const sites = Array.from({ length: 7 }, () => createServer((req, res) => {
  res.setHeader('content-type', 'text/html');
  res.end('<title>profile</title>');
}));

async function visit(write) {
  const browser = await puppeteer.launch({ executablePath: process.argv[2], userDataDir });
  try {
    for (const [i, site] of sites.entries()) {
      const page = await browser.newPage();
      await page.goto(`http://127.0.0.1:${site.address().port}/`);
      if (write) {
        await page.evaluate(index => {
          localStorage.data = String(index).repeat(2500000);
          sessionStorage.transient = 'yes';
        }, i);
        // Add the persistent cookie only after crossing 16 MiB in aggregate.
        if (i === sites.length - 1) await page.evaluate(() => { document.cookie = 'login=1; Max-Age=86400'; });
      } else {
        assert.deepEqual(await page.evaluate(index => [
          localStorage.data === String(index).repeat(2500000),
          document.cookie,
          sessionStorage.getItem('transient'),
        ], i), [true, 'login=1', null], `origin ${i}`);
      }
    }
  } finally {
    await browser.close();
  }
}

try {
  for (const site of sites) await once(site.listen(0, '127.0.0.1'), 'listening');
  await visit(true);
  await visit(false);
} finally {
  for (const site of sites) site.close();
  await rm(userDataDir, { recursive: true, force: true, maxRetries: 5 });
}
