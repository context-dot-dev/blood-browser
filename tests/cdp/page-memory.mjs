// #1370: timeout 40 node tests/cdp/page-memory.mjs BIN (requires ~1 GiB)
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { Cdp } from './cases-protocol.mjs';

await run(process.env);
if (process.platform === 'linux' && process.report.getReport().header.glibcVersionRuntime) {
  // Keep large allocations in glibc arenas and disable automatic trimming.
  // The pressure poll can trim before GC, while the backing stores are live.
  await run({ ...process.env, MALLOC_MMAP_MAX_: '0', MALLOC_TRIM_THRESHOLD_: '2147483647' });
}

async function run(env) {
  const browser = spawn(process.argv[2], ['--headless', '--remote-debugging-port=0'], { env });
  let cdp;
  try {
    for await (const line of createInterface({ input: browser.stderr })) {
      const match = /DevTools listening on (ws:\S+)/.exec(line);
      if (match) { cdp = await Cdp.open(match[1]); break; }
    }
    const { send } = await cdp.page();
    const evaluate = expression => send('Runtime.evaluate', { expression, returnByValue: true });
    const check = async (expression, expected) => {
      const { result, exceptionDetails } = await evaluate(expression);
      assert.equal(result.value, expected, exceptionDetails?.exception.description);
      await send('HeapProfiler.collectGarbage');
    };
    const small = '(() => { const a = []; for (let i = 0; i < 20000; i++) a.push({ i }); return a.length })()';
    await check(small, 20000);
    await check('(() => { const a = []; for (let i = 0; i < 1e7; i++) a.push(i); return a.length })()', 1e7);
    await check('"x".repeat(2.6e8).toUpperCase().length', 2.6e8);
    for (let i = 0; i < 3; i++) await check(small, 20000);
    assert.ok((await send('Runtime.getHeapUsage')).usedSize < 1e7);

    // Materialize both strings: repeat alone can leave compact ropes.
    await check('(globalThis.keep = "x".repeat(3e8).toUpperCase()).length', 3e8);
    await check('(globalThis.more = "y".repeat(3e8).toUpperCase()).length', 3e8);
    assert.ok((await send('Runtime.getHeapUsage')).usedSize >= 6e8);
    const { exceptionDetails } = await evaluate('JSON.stringify(keep).length');
    assert.match(exceptionDetails.exception.description, /^RangeError: Page memory limit exceeded/);
    console.log('page memory: temporary allocations reclaimed, live allocation guarded');
  } finally {
    cdp?.ws.terminate();
    browser.kill();
  }
}
