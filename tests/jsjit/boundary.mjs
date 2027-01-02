// End-to-end return floor, continuation and origin checks. Run after npm ci in tests/cdp:
//   node tests/jsjit/boundary.mjs BROWSER [--require-native]
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {resolve} from 'node:path';

const {chromium} = createRequire(new URL('../cdp/package.json', import.meta.url))('playwright-core');
const required = process.argv.includes('--require-native');
const executablePath = resolve(process.argv[2]);

function exercise() {
  'use strict';
  const data = new Array(600).fill(3);
  const out = [];
  let calls = 0, finallyCount = 0;
  function callback(x, i) {
    calls++;
    // First return without a side exit. Later leave after committing
    // a write: the driver must consume the packet, not restart the call.
    if (i < 200) return x + i;
    if (i === 200) return -0;
    if (i === 201) return NaN;
    if (i === 202) return {n: calls};
    return String(i).replace(/./g, c => String((Number(c) + x) % 10));
  }
  const values = Reflect.apply(Array.prototype.map, data, [callback]);
  out.push(calls, values[150], Object.is(values[200], -0), Number.isNaN(values[201]),
    values[202].n, values[203], values[599]);

  function twice(n) { return n + n; }
  function change(x, i) {
    calls++;
    try {
      if (i === 450) throw i;
      return i < 128 ? x : twice(i);
    } finally {
      finallyCount++;
    }
  }
  try {
    Reflect.apply(Array.prototype.forEach, data, [change]);
  } catch (e) {
    out.push(e);
  }
  out.push(calls, finallyCount);
  let sum = 0;
  for (let i = 0; i < 2000; i++) sum += twice(i);
  out.push(sum);
  return out;
}

for (const [mode, knobs] of [['0', ''], ['baseline', ''], ['baseline', 'heat=1 poison=1 exit=0'], ['profile', '']]) {
  const env = {...process.env, BLOOD_JS_JIT:mode, BLOOD_JS_TIER:knobs};
  const browser = await chromium.launch({executablePath, env});
  try {
    const page = await browser.newPage();
    const cdp = await page.context().newCDPSession(page);
    const stats = () => cdp.send('Blood.getJitStats');
    const before = await stats();
    assert.deepEqual(await page.evaluate(exercise), exercise());
    const after = await stats();
    const delta = k => after[k] - before[k];
    const entries = delta('baselineEntries');
    if (mode === '0') assert.equal(entries, 0);
    else if (required) assert(entries > 0);
    if (mode === 'profile' && entries) {
      const host = delta('baselineFromHost');
      const interpreter = delta('baselineFromInterpreter');
      assert(host > 0 && interpreter > 0);
      assert.equal(host + interpreter + delta('baselineFromStep') + delta('baselineResumes'), entries);
      assert(delta('baselineCalls') > 0 && delta('baselineDirectReturns') > 0);
    }
    console.log(mode, knobs, entries);
  } finally {
    await browser.close();
  }
}
