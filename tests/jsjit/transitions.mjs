// node tests/jsjit/transitions.mjs BIN [--require-native]
// Includes intermediate heat thresholds: a long warm-up must end.
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {resolve} from 'node:path';
const {chromium} = createRequire(new URL('../cdp/package.json', import.meta.url))('playwright-core');
const required = process.argv.includes('--require-native');
const binary = resolve(process.argv[2]);
function conversions() {
  const values = ['1','000','-0','999999999','-30','1234567890','12.5','', ' 4', '2x','0x10','\u2002\u30003',-0,1.25,NaN,null,true,undefined];
  let calls = 0, errors = 0;
  values.push({valueOf() { calls++; return 6; }}, {valueOf() { calls++; throw 42; }});
  function convert(x) { return Number(x); }
  const seen = [];
  for (let i=0;i<800;i++) {
    try {
      const n = convert(values[i % values.length]);
      if (i >= 760) seen.push(Object.is(n,-0) ? '-0' : String(n));
    } catch (e) {
      if (e !== 42) throw e;
      errors++;
    }
  }
  return [calls, errors, seen];
}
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
function keys() {
  let total=0, writes=0, reads=0;
  const proto = {set flag(v){ writes++; }, get flag(){reads++; return 71;}};
  const d = Object.create(proto);
  Object.defineProperty(d,'fixed',{value:4});
  const p = new Proxy(d, {has(t,k) {return k==='virtual'||k in t;}});
  const forms = [d,p], names = ['flag','fixed','virtual','a','00','0','__not_here'];
  for(let i=0;i<2400;i++){
    const o=forms[i&1], k=names[i%names.length];
    if(k!=='fixed')o[k]=i;
    if(k in o)total+=o[k] || 0;
    if(k!=='fixed'&&delete o[k])total++;
  }
  return [total,writes,reads,d.fixed];
}
function capturedIndex() {
  let obj={a:1,b:2}, key='a', reads=0, sum=0;
  const get=()=>obj[key];
  const wrapper={};
  Object.defineProperty(wrapper,'value',{get});
  for (let i=0;i<800;i++) {
    key=i%2?'a':'b';
    if (i===250) Object.defineProperty(obj,'b',{get(){ reads++; return 3; }});
    if (i===500) obj=new Proxy({a:5,b:6},{get(t,k){reads++;return t[k];}});
    sum+=wrapper.value;
  }
  key={toString(){ reads++; return 'a'; }};
  sum+=wrapper.value;
  return [sum,reads];
}
function dom() {
  const parent = document.createElement('main');
  const el = parent.appendChild(document.createElement('section'));
  el.setAttribute('title','hello');
  let n=0, calls=0, errors=0;
  const names=['title','Title', 'none', {toString(){ calls++; return 'title'; }}];
  function has(x,k){ return x.hasAttribute(k); }
  function inside(x,y){ return x.contains(y); }
  for (let i=0;i<800;i++) {
    if(has(el,names[i%4]))n++;
    if(inside(parent,i&1?el:null))n++;
    if(parent.hasChildNodes()&&el.hasAttributes()&&el.isSameNode(el))n++;
  }
  try { inside(el,{}); } catch(e) { if(e.name==='TypeError') errors++; }
  try { has({hasAttribute:el.hasAttribute},'x'); } catch(e) { if(e.name==='TypeError') errors++; }
  el.hasAttribute=()=>false;
  parent.removeChild(el);
  return [n,calls,errors,has(el,'title'),inside(parent,el)];
}
function mutate() {
  const x = document.createElement('span');
  let i = 0, calls = 0;
  function change(name) { x.setAttribute('data-a', '42'); x.removeAttribute(name); return x.hasAttribute('data-a'); }
  for (;i<600;i++) if (change('data-a')) throw Error('remove');
  if (change({toString(){ calls++; return 'DATA-A'; }})) throw Error('conversion');
  const observer = new MutationObserver(()=>{});
  observer.observe(x,{attributes:true,attributeOldValue:true});
  if (change('data-a')) throw Error('observed remove');
  const records = observer.takeRecords();
  observer.disconnect();
  return [calls,records.length,records[1].oldValue];
}
// Function constructs sloppy code even in this module. Keep references
// past return, including duplicate names, absent actuals and severed maps.
function mappedArguments() {
  const make = Function('x', 'x', 'y', `
    return [arguments, () => [x,y], (v) => { x=v; y=v+1; }, arguments.callee];
  `);
  const zero = Function('return arguments');
  function get(a,k) { return a[k]; }
  let sum = 0;
  for (let i=0;i<800;i++) {
    const [args, read, change, fn] = i%5 ? make(i,2,3,4) : make(i);
    if (fn!==make || args.callee!==fn || args[0]!==i) throw Error('callee or duplicate');
    args[1]=7;
    sum += read()[0] || 0;
    change(10);
    sum += (args[1] || 0) + (args[2] || 0) + (args[3] || 0);
    delete args[1];
    Object.defineProperty(args,2,{value:12,writable:false});
    change(20);
    if (args[1]!==undefined || args[2]!==12) throw Error('severed mapping');
    Object.defineProperty(args,1,{get(){return 31;}});
    if (get(args,1)!==31 || get(args,2)!==12) throw Error('redefined argument');
    const a=zero(i,1,2);
    for (let k=0;k<3;k++) sum += get(a,k);
    sum += a[0]+a[2]+a.length+args.length;
  }
  return sum;
}
let ref, removed;
for (const mode of ['0','baseline','profile']) {
  const env = {...process.env,BLOOD_JS_JIT:mode,BLOOD_JS_TIER:'heat=4 exit=0 poison=1'};
  const browser=await chromium.launch({executablePath:binary,env});
  try {
    const page=await browser.newPage();
    await page.goto('data:text/html,<body>');
    assert.equal(await page.evaluate(mappedArguments),mappedArguments());
    assert.deepEqual(await page.evaluate(conversions),conversions());
    assert.deepEqual(await page.evaluate(keys),keys());
    assert.deepEqual(await page.evaluate(dictionaryNames),dictionaryNames());
    assert.deepEqual(await page.evaluate(capturedIndex),capturedIndex());
    const sum=await page.evaluate(deletions);
    if (mode==='0') removed=sum;
    assert.equal(sum,removed);
    const result=await page.evaluate(dom);
    assert.deepEqual(await page.evaluate(mutate),[1,2,"42"]);
    if (mode==='0') ref=result;
    assert.deepEqual(result,ref);
    assert.deepEqual(result,[1800,200,2,false,false]);
    console.log(mode, 'conversions, key operations and projections ok');
  } finally { await browser.close(); }
}
for (const heat of [1024,32768,2000000000]) {
  const env={...process.env,BLOOD_JS_JIT:'baseline',BLOOD_JS_TIER:'heat='+heat+' poison=1'};
  const browser=await chromium.launch({executablePath:binary,env});
  try {
    const page=await browser.newPage();
    const cdp=await page.context().newCDPSession(page);
    const count=async()=> (await cdp.send('Blood.getJitStats')).baselineEntries;
    const before=await count();
    await page.evaluate(()=>{globalThis.compute=function(n){
      let out={x:1,y:0};
      for(let i=0;i<n;i++){out.y=(out.x+out.y+i)|0;if((i&1)!==0)out.x=(out.x+3)&127;}
      return out.y;
    };});
    assert.equal(await page.evaluate(()=>compute(10)),115);
    const cold=await count();
    assert.equal(cold,before);
    // Evaluate the frame under test as the script itself rather than
    // as a callback of Playwright's injected utility script.
    const evalResult=await cdp.send('Runtime.evaluate',{expression:'compute(500000)',returnByValue:true});
    assert.equal(evalResult.result.value,477447136);
    const hot=await count();
    if(heat===2000000000)assert.equal(hot,cold);
    else if(required) assert(hot>cold, 'never heated: '+heat);
    assert.deepEqual(await page.evaluate(dictionaryNames),dictionaryNames());
    console.log('heat',heat,'entries',hot-cold);
  } finally { await browser.close(); }
}
