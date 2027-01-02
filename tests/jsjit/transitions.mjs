// node tests/jsjit/transitions.mjs BIN
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {resolve} from 'node:path';
const {chromium} = createRequire(new URL('../cdp/package.json', import.meta.url))('playwright-core');
const binary = resolve(process.argv[2]);
// Repeat a deletion across objects with the same layout. Exercise inline
// and spilled tails, their boundary, and ordinary expandos on DOM wrappers.
function deletions() {
  function drop(o,k) { 'use strict'; return delete o[k]; }
  const names = ['a','b','c','d','e','f','g',Symbol('last')];
  let total = 0;
  for (let i=0;i<1200;i++) {
    const o = i%2 ? {} : document.createElement('span');
    const n = i%3 ? names.length : 3;
    for (let j=0;j<n;j++) o[names[j]]=i+j;
    const pos = (i>>1)%n;
    if (!drop(o,names[pos])) throw Error('delete');
    for (let j=0;j<n;j++) {
      if (j===pos) {
        if (Object.hasOwn(o,names[j])) throw Error('still present');
      } else {
        if (o[names[j]]!==i+j) throw Error('wrong slot');
        total+=o[names[j]];
      }
    }
  }
  return total;
}
// The same accesses while warming, in native code and in the fallback
// loop. Presence must not invoke a getter; reading must keep the receiver.
function dictionaryNames() {
  const keys = Array.from({length: 80}, (_, i) => 'slot' + i);
  let reads = 0, traps = 0, sum = 0;
  const proto = { get field() { reads++; return this.slot1; } };
  const obj = Object.create(proto);
  for (let i=0;i<keys.length;i++) obj[keys[i]]=i;
  for (let i=0;i<1600;i++) {
    const k=keys[i%keys.length];
    if (k in obj) { sum+=obj[k]; delete obj[k]; }
    else obj[k]=i;
  }
  const name=Object.keys(proto)[0];
  const present=name in obj;
  const before=reads;
  const value=obj[name];
  Object.setPrototypeOf(obj,new Proxy({}, {
    has() { traps++; return true; },
    get() { traps++; return 42; }
  }));
  const inherited=name in obj && obj[name];
  Object.setPrototypeOf(obj,null);
  return [sum,present,before,value,reads,inherited,traps,name in obj,obj[name]===undefined];
}
let ref, removed;
for (const mode of ['0','baseline','profile']) {
  const env = {...process.env,BLOOD_JS_JIT:mode,BLOOD_JS_TIER:'heat=4 exit=0 poison=1'};
  const browser=await chromium.launch({executablePath:binary,env});
  try {
    const page=await browser.newPage();
    await page.goto('data:text/html,<body>');
    assert.deepEqual(await page.evaluate(dictionaryNames),dictionaryNames());
    const sum=await page.evaluate(deletions);
    if (mode==='0') removed=sum;
    assert.equal(sum,removed);
  } finally { await browser.close(); }
}
