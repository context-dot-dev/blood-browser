// node tests/cdp/timezone.mjs BIN
// `TZ` is the zone of every page a client opens, until the client sets another.
import assert from 'node:assert/strict';
import { withPage } from '../platform/browser.mjs';

const ZONE = '[Intl.DateTimeFormat().resolvedOptions().timeZone, new Date(0).getHours()]';
const TOKYO = ['Asia/Tokyo', 9];
const NEW_YORK = ['America/New_York', 19];
const UTC = ['UTC', 0];

async function started(tz, test) {
  const before = process.env.TZ;
  if (tz === undefined) delete process.env.TZ; else process.env.TZ = tz;
  try {
    await withPage('data:text/html,<p>zone', async o => {
      const evaluate = async (expression, on = o.sessionId) => {
        const r = await o.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }, on);
        assert.equal(r.exceptionDetails, undefined);
        return r.result.value;
      };
      await test({ ...o, evaluate });
    });
  } finally { if (before === undefined) delete process.env.TZ; else process.env.TZ = before; }
}

await started('Asia/Tokyo', async ({ page, send, evaluate }) => {
  assert.deepEqual(await evaluate(ZONE), TOKYO);

  // The first thing a new target runs, before any navigation.
  const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
  assert.deepEqual(await evaluate(ZONE, sessionId), TOKYO);

  const { browserContextId } = await send('Target.createBrowserContext');
  const other = await send('Target.createTarget', { url: 'about:blank', browserContextId });
  const attached = await send('Target.attachToTarget', { targetId: other.targetId, flatten: true });
  assert.deepEqual(await evaluate(ZONE, attached.sessionId), TOKYO);
  await send('Target.disposeBrowserContext', { browserContextId });

  assert.deepEqual(await evaluate(`(() => {
    const f = document.createElement('iframe');
    document.body.append(f);
    const win = f.contentWindow;
    return [win.Intl.DateTimeFormat().resolvedOptions().timeZone, new win.Date(0).getHours()];
  })()`), TOKYO);
  assert.deepEqual(await evaluate(`new Promise((ok, no) => {
    const w = new Worker(URL.createObjectURL(new Blob([
      'postMessage([Intl.DateTimeFormat().resolvedOptions().timeZone, new Date(0).getHours()])'
    ])));
    w.onmessage = e => ok(e.data);
    w.onerror = () => no(Error('worker'));
  })`), TOKYO);
  assert.deepEqual(await evaluate(`(() => {
    const win = open('about:blank');
    return [win.Intl.DateTimeFormat().resolvedOptions().timeZone, new win.Date(0).getHours()];
  })()`), TOKYO);

  // A client's zone wins, for its own page only, and clearing it brings the default back.
  await page('Emulation.setTimezoneOverride', { timezoneId: 'America/New_York' });
  assert.deepEqual(await evaluate(ZONE), NEW_YORK);
  assert.deepEqual(await evaluate(ZONE, sessionId), TOKYO);
  await assert.rejects(page('Emulation.setTimezoneOverride', { timezoneId: 'Not/AZone' }), /Invalid timezone/);
  assert.deepEqual(await evaluate(ZONE), NEW_YORK);
  await page('Emulation.setTimezoneOverride', { timezoneId: '' });
  assert.deepEqual(await evaluate(ZONE), TOKYO);
});
console.log('TZ is the default zone of pages OK');

for (const tz of [undefined, '', 'Not/AZone']) {
  await started(tz, async ({ page, evaluate }) => {
    assert.deepEqual(await evaluate(ZONE), UTC);
    await page('Emulation.setTimezoneOverride', { timezoneId: 'Asia/Tokyo' });
    assert.deepEqual(await evaluate(ZONE), TOKYO);
    await page('Emulation.setTimezoneOverride', { timezoneId: '' });
    assert.deepEqual(await evaluate(ZONE), UTC);
  });
}
console.log('without a usable TZ pages are in UTC OK');
