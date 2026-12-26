// node tests/cdp/virtual-time.mjs BIN
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { withPage } from '../platform/browser.mjs';

await withPage('data:text/html,<p>ready', async ({ page, log, sessionId, send }) => {
  const policy = params => page('Emulation.setVirtualTimePolicy', params);
  const evaluate = async expression => {
    const { result, exceptionDetails } = await page('Runtime.evaluate', { expression, returnByValue: true });
    assert.equal(exceptionDetails, undefined);
    return result.value;
  };
  const expired = () => log.filter(e => e.method === 'Emulation.virtualTimeBudgetExpired');
  const { targetInfo } = await page('Target.getTargetInfo');
  await send('Target.attachToTarget', { targetId: targetInfo.targetId, flatten: true });
  for (const params of [
    { policy: 'pause', budget: 1 }, { policy: 'advance' }, { policy: 'advance', budget: -1 },
    { policy: 'advance', budget: 600001 }, { policy: 'pauseIfNetworkFetchesPending' },
    { policy: 'pause', initialVirtualTime: 1 },
  ]) await assert.rejects(policy(params));
  const { virtualTimeTicksBase } = await policy({ policy: 'pause' });
  assert.ok(Number.isFinite(virtualTimeTicksBase));
  const advance = async budget => {
    const before = expired().length;
    const result = await policy({ policy: 'advance', budget });
    assert.equal(result.virtualTimeTicksBase, virtualTimeTicksBase);
    assert.equal(expired().length, before + 1);
    assert.equal(expired().at(-1).sessionId, sessionId);
  };
  await evaluate(`
    var start = Date.now(), perf = performance.now(), hits = [], frames = 0;
    var mockRequest = () => hits.push(Date.now() - start);
    clearTimeout(setTimeout(mockRequest, 100));
    setTimeout(() => Promise.resolve().then(mockRequest), 300);
    requestAnimationFrame(() => frames++);
    var ticks = 0, interval = setInterval(() => {
      if (++ticks === 3) clearInterval(interval);
    }, 100);
    void 0
  `);
  const read = () => evaluate('[Date.now()-start, Math.round(performance.now()-perf), hits, ticks, frames]');
  // Pass the debounce boundary on the wall clock.
  await sleep(350);
  assert.deepEqual(await read(), [0, 0, [], 0, 0]);
  assert.equal(expired().length, 0);
  await advance(299);
  assert.deepEqual(await read(), [299, 299, [], 2, 1]);
  await advance(1);
  assert.deepEqual(await read(), [300, 300, [300], 3, 1]);
  await advance(1000);
  assert.deepEqual(await read(), [1300, 1300, [300], 3, 1]);

  await evaluate('function again() { setTimeout(again, 0) } again()');
  await assert.rejects(policy({ policy: 'advance', budget: 1 }), /before the budget expired/);
  assert.equal(expired().length, 3);
  assert.equal(await evaluate('Date.now()-start'), 1300);
});
console.log('bounded virtual time OK');
