// node tests/jsjit/native-pad.mjs BIN [--require-native] [--stress] (npm ci in tests/cdp)
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {resolve} from 'node:path';
const {chromium} = createRequire(new URL('../cdp/package.json', import.meta.url))('playwright-core');
const required = process.argv.includes('--require-native');

function forwardEmpty() {
  let total=0, reads=0;
  function size(){return this.n+arguments.length;}
  const self={n:7};
  for(let i=0;i<800;i++){
    const a=[2];
    total+=a.push.apply(a,i%5?[]:[1]);
    total+=size.apply(self,i%3?[]:{get length(){reads++;return 1;},0:1});
  }
  const frozen=Object.freeze([]);
  try { frozen.push.apply(frozen,[]); } catch(e) { if(e instanceof TypeError)total++; }
  return [total,reads];
}

function foldText() {
  let coerced=0, sum=0;
  const obj={toString(){coerced++;return 'x';}};
  const bad={toString(){coerced++;throw 7;}};
  for(let i=0;i<800;i++){
    const arg=i%3?'b':obj;
    sum+=('a'.concat('0','1',arg,'\u2603')).length;
    try { sum+=''.concat('prefix',i%5?'more':bad).length; }
    catch (e) { if(e!==7)throw e;sum++; }
    if (Object(obj)!==obj || Object(i).valueOf()!==i)throw Error('boxing');
    if (Object(null)===Object(null))throw Error('fresh object');
  }
  return [sum,coerced];
}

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
    assert.deepEqual(await page.evaluate(foldText),foldText());
    assert.deepEqual(await page.evaluate(forwardEmpty),forwardEmpty());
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
    if (mode === 'profile' && required) {
      const now = await stats();
      assert.equal(now.baselineNativePads, after.baselineNativePads);
      // Cross-world wrappers can be proxies rather than native objects.
      const foreign = s => s.baselineCallKinds[4] + s.baselineCallKinds[5];
      assert(foreign(now) - foreign(after) >= 490, 'foreign calls');
      // Change an already padded site without changing its bytecode.
      await page.evaluate(() => {
        globalThis.testCalls = [String, String.bind(null), new Proxy(String, {})];
        globalThis.useCall = function useCall(fn) { return fn(23); };
        globalThis.useMany = function useMany(k) {
          let count = 0;
          const fn = testCalls[k];
          for (let i = 0; i < 100; i++) if (useCall(fn) === '23') count++;
          return count;
        };
        useMany(0);
      });
      const plain = await stats();
      assert.equal(await page.evaluate(() => useMany(0)), 100);
      const warmed = await stats();
      assert(warmed.baselineNativePads >= plain.baselineNativePads + 100, 'native arm');
      assert.deepEqual(await page.evaluate(() => [useMany(1), useMany(2)]), [100,100]);
      const changed = await stats();
      assert(changed.baselineCallKinds[4] >= warmed.baselineCallKinds[4] + 200, 'bound and proxy');
    }
    console.log(mode, knobs, 'ok');
  } finally { await browser.close(); }
}

// Cross a publication boundary from the middle of a replace callback.
// The warm call has no native call except replace; establish a pad hit
// before trusting this as an invalidation test.
async function invalidate(reset, mode) {
  const env = {...process.env, BLOOD_JS_JIT:mode,
    BLOOD_JS_TIER:reset ? 'heat=4 exit=0 poison=1' : 'heat=4 exit=5000 window=64 trials=1'};
  const browser = await chromium.launch({executablePath: resolve(process.argv[2]), env});
  try {
    const page = await browser.newPage();
    const cdp = await page.context().newCDPSession(page);
    const stats = () => cdp.send('Blood.getJitStats');
    await page.evaluate(() => {
      let action = 0, calls = 0;
      const rx = /b/;
      function replacement() {
        calls++;
        const n = action;
        action = 0;
        if (n === 1) {
          for (let i = 0; i < 120; i++) run(0);
        } else if (n === 2) {
          // Fill 32 MiB before the bytecode ceiling. Calls carry extra
          // source-position words; use arithmetic with no such trailer.
          // Only the early return runs.
          const src = 'if(!x)return 7;' + 'x=x*x+x;'.repeat(1000) + 'return ';
          for (let i = 0; i < 200; i++) {
            const f = Function('x', src + i);
            for (let j = 0; j < 5; j++) if (f(0) !== 7) throw Error('publish');
          }
        }
        return '!';
      }
      function run(n) {
        action = n;
        return 'abc'.replace(rx, replacement);
      }
      globalThis.padRun = run;
      globalThis.padCount = () => calls;
      for (let i = 0; i < 8; i++) run(0);
    });
    const a = await stats();
    assert.equal(await page.evaluate(() => padRun(0)), 'a!c');
    const b = await stats();
    if (required && mode === 'profile') assert(b.baselineNativePads > a.baselineNativePads);
    assert.equal(await page.evaluate(n => padRun(n), reset ? 2 : 1), 'a!c');
    const c = await stats();
    assert.equal(await page.evaluate(() => padCount()), reset ? 10 : 130);
    assert.equal(await page.evaluate(() => padRun(0)), 'a!c');
    if (required && reset) assert(c.baselineBytes - b.baselineBytes > 32*1024*1024, `published ${c.baselineBytes-b.baselineBytes} bytes`);
    if (required && !reset) assert(c.baselineRetired > b.baselineRetired);
    console.log(mode, reset ? 'arena rollover' : 'recursive retirement', c.baselineBytes-b.baselineBytes,
      'bytes,', c.baselineRetired-b.baselineRetired, 'retirements');
  } finally { await browser.close(); }
}
for (const mode of ['profile', 'baseline']) {
  await invalidate(false, mode);
  if (process.argv.includes('--stress')) await invalidate(true, mode);
}
