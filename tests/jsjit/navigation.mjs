// Linux x64; use the same Playwright installation as the DevTools suite.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const { chromium } = createRequire(new URL('../cdp/package.json', import.meta.url))('playwright-core');
const executablePath = process.argv[2];
assert(executablePath, 'node tests/jsjit/navigation.mjs /path/to/blood-browser');
const source = '<script>function f(i){return i+1}let s=0;for(let i=0;i<1000;i++)s+=f(i);document.title=String(s)</script>';

for (const read of [false, true]) {
  const browser = await chromium.launch({ executablePath,
    env: { ...process.env, BLOOD_JS_JIT: 'baseline', BLOOD_JS_TIER: '' } });
  try {
    const page = await browser.newPage();
    const session = await page.context().newCDPSession(page);
    const attempts = async () => (await session.send('Blood.getJitStats')).baselineAttempts;
    await page.goto('data:text/html,' + encodeURIComponent(source));
    assert.equal(await page.title(), '500500');
    const before = read && await attempts();
    await page.goto('data:text/html,new');
    const after = await attempts();
    assert.ok(after > 0, 'navigation lost the previous script’s work');
    if (read) assert.equal(after, before);
    assert.equal(await attempts(), after);
  } finally { await browser.close(); }
}
