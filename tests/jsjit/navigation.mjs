// Linux x64; use the browser-only platform harness.
import assert from 'node:assert/strict';
import { withPage } from '../platform/browser.mjs';
assert(process.argv[2], 'node tests/jsjit/navigation.mjs /path/to/blood-browser');
// Run past the cold fuel-sampling window before checking native counters.
const source = '<script>function f(i){return i+1}let s=0;for(let i=0;i<20000;i++)s+=f(i);document.title=String(s)</script>';
process.env.BLOOD_JS_JIT = 'baseline';
delete process.env.BLOOD_JS_TIER;

for (const read of [false, true]) {
  await withPage('data:text/html,' + encodeURIComponent(source), async ({ page, log, event }) => {
    const attempts = async () => (await page('Blood.getJitStats')).baselineAttempts;
    assert.equal((await page('Runtime.evaluate', { expression: 'document.title' })).result.value, '200010000');
    const before = read && await attempts();
    if (read) assert.ok(before > 0, 'test did not reach native code before navigation');
    log.length = 0;
    await page('Page.navigate', { url: 'data:text/html,new' });
    await event('Page.loadEventFired');
    const after = await attempts();
    assert.ok(after > 0, 'navigation lost the previous script’s work');
    if (read) assert.equal(after, before);
    assert.equal(await attempts(), after);
  });
}
