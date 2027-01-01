// node tests/jsjit/native-pad.mjs BIN [--require-native] (npm ci in tests/cdp)
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {resolve} from 'node:path';
const {chromium} = createRequire(new URL('../cdp/package.json', import.meta.url))('playwright-core');
const required = process.argv.includes('--require-native');

// Each iteration commits a write before a call. A guard may retry an
// instruction, but never replay the write or the native after a callback.
function exercise() {
  let calls = 0, caught = 0, cleanup = 0, sum = 0;
  function replace(ch) {
    calls++;
    if (calls % 37 === 0) throw calls;
    return ch.toUpperCase();
  }
  const lines = ['aa', 'bc', 'de'];
  for (let i = 0; i < 1300; i++) {
    try {
      const text = lines[i % 3].replace(/[a-z]/g, replace);
      sum += text.charCodeAt(1);
      const n = Number(i);
      if ((n & 31) === 0) decodeURIComponent('%ff');
    } catch (e) {
      caught += typeof e === 'number' ? 1 : 2;
    } finally { cleanup++; }
  }
  const src = [1, 2, 3];
  function map(x, i) {
    // Publish a previously unseen callee partway through the native.
    if (calls++ === 3000) return Function('x', 'return x * 5')(x);
    return x + i;
  }
  for (let i = 0; i < 800; i++) sum += Array.from(src, map)[1];
  // Change a previously monomorphic callee to bound and proxy forms.
  const bound = String.bind(null);
  const wrapped = new Proxy(String, {apply(f, receiver, args) {
    calls++; return Reflect.apply(f, receiver, args) + '!';
  }});
  let convert = String;
  for (let i = 0; i < 800; i++) {
    if (i === 400) convert = bound;
    if (i === 600) convert = wrapped;
    sum += convert(i).length;
  }
  return [sum, calls, caught, cleanup];
}

for (const [mode, knobs] of [['0',''], ['baseline',''], ['baseline','heat=1 exit=0 poison=1'],
  ['baseline','heat=2 window=8 trials=1 cooldown=32'], ['profile','heat=4 exit=0 poison=1']]) {
  const browser = await chromium.launch({executablePath: resolve(process.argv[2]),
    env: {...process.env, BLOOD_JS_JIT:mode, BLOOD_JS_TIER:knobs}});
  try {
    const page = await browser.newPage();
    await page.goto('data:text/html,<body></body>');
    const cdp = await page.context().newCDPSession(page);
    const stats = () => cdp.send('Blood.getJitStats');
    const before = await stats();
    assert.deepEqual(await page.evaluate(exercise), exercise());
    const after = await stats();
    if (mode === 'profile' && (required || after.baselineEntries)) {
      const pads = after.baselineNativePads - before.baselineNativePads;
      assert(pads > 0 && pads < after.baselineCallExits - before.baselineCallExits, JSON.stringify({pads}));
      console.log('covered', pads, 'of', after.baselineCallExits - before.baselineCallExits);
    }
    const result = await page.evaluate(() => {
      const frame = document.body.appendChild(document.createElement('iframe'));
      const other = frame.contentWindow.String;
      let s = 0;
      for (let i = 0; i < 500; i++) s += other(i).length;
      return s;
    });
    assert.equal(result, 1390);
    if (mode === 'profile' && required) assert.equal((await stats()).baselineNativePads, after.baselineNativePads);
    console.log(mode, knobs, 'ok');
  } finally { await browser.close(); }
}
