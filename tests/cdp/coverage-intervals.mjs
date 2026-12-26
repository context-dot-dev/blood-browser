// node tests/cdp/coverage-intervals.mjs BIN (Node 22+)
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { Connection } from '../lab/cdp.mjs';

const child = spawn(process.argv[2], ['--remote-debugging-port=0', 'about:blank']);
const timeout = setTimeout(() => child.kill(), 30000);
let c;
try {
  for await (const line of createInterface({ input: child.stderr })) {
    const match = /DevTools listening on (ws:\S+)/.exec(line);
    if (match) { c = await Connection.open(match[1]); break; }
  }
  assert.ok(c, 'No CDP endpoint');
  const { targetId } = await c.send('Target.createTarget', { url: 'about:blank' });
  const attach = async () => {
    const { sessionId } = await c.send('Target.attachToTarget', { targetId, flatten: true });
    await c.send('Profiler.enable', {}, sessionId);
    return (method, params) => c.send(method, params, sessionId);
  };
  const page = await attach();
  const run = async expression => {
    const { exceptionDetails } = await page('Runtime.evaluate', { expression });
    assert.equal(exceptionDetails, undefined);
  };
  const source = `/* 🩸 */ function render(n){return n+1}
function save(){window.saved=true}
function idle(){}
function* steps(){yield 1;yield 2}
render(1);var it=steps();it.next();
//# sourceURL=dashboard.js`;
  await run(source);

  const start = send => send('Profiler.startPreciseCoverage', { callCount: false, detailed: false });
  const hits = async (send, method = 'Profiler.takePreciseCoverage') => {
    const { result } = await send(method);
    const script = result.find(s => s.url === 'dashboard.js');
    assert.ok(script);
    const names = [];
    for (const { functionName, ranges, isBlockCoverage } of script.functions) {
      assert.equal(isBlockCoverage, false);
      const [{ count, startOffset, endOffset }] = ranges;
      assert.ok(count === 0 || count === 1);
      if (count) names.push(functionName);
      if (functionName === 'render') {
        assert.equal(source.slice(startOffset, endOffset), 'function render(n){return n+1}');
      }
    }
    return names;
  };
  await start(page);
  assert.deepEqual(await hits(page), []); // setup is outside the interval
  await run('render(2);render(3);save()');
  assert.deepEqual(await hits(page, 'Profiler.getBestEffortCoverage'), ['', 'render', 'save', 'steps']);
  assert.deepEqual(await hits(page), ['render', 'save']);
  await run('render(4)');
  assert.deepEqual(await hits(page), ['render']);
  assert.deepEqual(await hits(page), []);

  const other = await attach();
  await run('save()');
  await start(other);
  await run('[1, 2].map(render)');
  assert.deepEqual(await hits(other), ['render']);
  await other('Profiler.stopPreciseCoverage');
  await assert.rejects(hits(other), /not been started/);
  assert.deepEqual(await hits(page), ['render', 'save']);
  await run('it.next()');
  assert.deepEqual(await hits(page), ['steps']);
  await page('Profiler.disable');
  await assert.rejects(hits(page), /not been started/);
  await run('save()');
  await page('Profiler.enable');
  await start(page);
  assert.deepEqual(await hits(page), []);
  // An interval begun in the old document must include the new script's top level.
  await page('Page.enable');
  const loaded = new Promise(resolve => c.listeners.add(event => {
    if (event.method === 'Page.loadEventFired') resolve();
  }));
  const html = '<script>function warm(n){return n ? n * warm(n-1) : 1} function cold(){} warm(4);\n//# sourceURL=dashboard.js\n</script>';
  await page('Page.navigate', { url: 'data:text/html,' + encodeURIComponent(html) });
  await loaded;
  assert.deepEqual(await hits(page), ['', 'warm']);
  await run('warm(5)');
  assert.deepEqual(await hits(page), ['warm']);
  await page('Profiler.stopPreciseCoverage');
  console.log('Precise coverage intervals, warm calls, UTF-16 ranges and independent sessions passed');
} finally {
  clearTimeout(timeout);
  c?.ws.close();
  if (child.exitCode === null && !child.signalCode) {
    const done = once(child, 'exit');
    child.kill();
    await done;
  }
}
