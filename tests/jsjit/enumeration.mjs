// Differential and seeded mutation tests for compiled for-in.
// node tests/jsjit/enumeration.mjs BIN [--require-native]
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {resolve} from 'node:path';
const {chromium}=createRequire(new URL('../cdp/package.json',import.meta.url))('playwright-core');

// Short snapshots can finish at setup, but an empty walk must not
// assign its target. A nested walk has its own cursor.
function shortWalks() {
  let total=0;
  const empty={}, single={'':1}, parent=Object.create({z:1});
  for(let i=0;i<800;i++){
    let last='start';
    for(last in empty)throw Error('empty');
    if(last!=='start')throw Error('target');
    for(last in single){
      single.late=1;
      for(const inner in parent)total+=inner.length;
      delete single.late;
    }
    if(last!=='')throw Error('empty string key');
    for(const k in parent)for(const j in parent)total+=k===j?1:0;
  }
  return total;
}

function exercise() {
  let out=[], calls=0;
  function walk(o,change) {
    let a='';
    for (const k in o) {
      a+=k+'|';
      if(change)change(o,k);
    }
    return a;
  }
  const p={5:true,1:true,shared:7,tail:3,hidden:42,[Symbol()]:9};
  const x=Object.create(p);
  x.b=1; x[8]=2; x[2]=3; x[1]=0; x.shared=4; x['01']=5; x[Symbol()]=9;
  Object.defineProperty(x,'hidden',{value:1});
  Object.defineProperty(x,'access',{enumerable:true,get(){calls++;}});
  for(let i=0;i<400;i++) out.push(walk(x));
  delete p[5]; p[4]=1;
  out.push(walk(x)); delete x[8]; x[0]=1; out.push(walk(x));
  const proto={a:1,b:2};
  for(let i=0;i<300;i++){
    const obj=Object.create(proto);
    obj.c=4; obj.d=5;
    if(i===100)proto.e=6;
    if(i===200)delete proto.a;
    out.push(walk(obj));
  }
  const add={a:1,b:2,c:3};
  out.push(walk(add,(o,k)=>{if(k==='a'){delete o.b;o.d=4;}}),walk(add));
  const indexed={1:1,3:3,5:5,z:0};
  out.push(walk(indexed,(o,k)=>{if(k==='1'){delete o[3];o[2]=2;}}),walk(indexed));
  out.push(walk('abc'),walk(null),walk(undefined),walk(7),walk(false),walk(Symbol()),walk([2,,7]));
  let traps=0;
  out.push(walk(new Proxy({p:2,q:1},{ownKeys(t){traps++;return ['q','p'];}})));
  return [out.join(';'),calls,traps];
}

// Use the interpreter as oracle for mutation orders that can vary
// between engines. Alternate shapes, holes, descriptors and prototypes.
function fuzz() {
  let seed=0x5de451;
  function rand(n){seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed%n;}
  const keys=['x','a','b','0','9','3','01','4294967294',Symbol('s')];
  let out='';
  function walk(o,p,drop,add,mode){
    let n=0;
    for(const k in o){
      out+=k+',';
      if (++n===2) {
        const target=mode&1?p:o;
        if(mode&2)delete target[drop];
        if(mode&4)target[add]=0;
      }
    }
    out+=';';
  }
  for(let i=0;i<300;i++){
    const p={first:0,last:0}, o=Object.create(p);
    for(let j=0;j<12;j++){
      const obj=rand(7)<3?p:o;
      const key=keys[rand(keys.length)];
      Object.defineProperty(obj,key,{enumerable:rand(5)!==0,configurable:true,writable:true,value:j});
    }
    for(let j=0;j<4;j++)walk(o,p,keys[rand(keys.length)],keys[rand(keys.length)],j===0?0:rand(8));
  }
  return out;
}

// Captures in an outer scope are predictions only. Replace both
// the target and its call property after a long stable run.
function captured(){
  let target=Object.prototype.hasOwnProperty;
  function collect(o){
    let n=0;
    for(const k in o)if(target.call(o,k))n+=arguments.length;
    return n;
  }
  const o=Object.create({a:1});o.b=1;o.c=2;
  let sum=0;
  for(let i=0;i<800;i++){
    if(i===400)target=function(k){return this[k]===1;};
    if(i===600)target.call=function(){return false;};
    sum+=collect(o);
  }
  return sum;
}

// The projection must not share arrays with its caller, invoke
// accessors, or apply a shape learned from an ordinary object to a proxy.
function projections() {
  const x={a:1,b:2,[Symbol('s')]:3};
  let reads=0, traps=0, sum=0;
  Object.defineProperty(x,'secret',{get(){reads++;}});
  function consume(o) {
    const keys=Object.keys(o);
    const names=Object.getOwnPropertyNames(o);
    const symbols=Object.getOwnPropertySymbols(o);
    const s=keys.join()+':'+names.join()+':'+symbols.map(String).join();
    keys.splice(0,1); names[0]='changed'; symbols.length=0;
    return s;
  }
  for(let i=0;i<800;i++){
    if(i===400)x[1]=5;
    sum+=consume(x).length;
  }
  const proxy=new Proxy(x,{ownKeys(t){traps++;return Reflect.ownKeys(t).reverse();}});
  const s=consume(proxy);
  const old=Object.keys;
  try {
    Object.keys=()=>['replacement'];
    return [sum,reads,traps,s,consume(x)];
  } finally { Object.keys=old; }
}

// Beyond the first spill list: some additions need to grow the list,
// while the next additions can reuse it. Prototype changes invalidate
// both a cached absence and the ability to add an own property.
function spilledAdditions(){
  const proto={};
  const names=Array.from({length:24},(_,i)=>'p'+i);
  let stores=0, sum=0;
  function fill(o){
    for(let i=0;i<names.length;i++){
      const k=names[i];
      if(k in o)sum++;
      o[k]=i;
    }
  }
  for(let pass=0;pass<800;pass++){
    if(pass===300)Object.defineProperty(proto,'p12',{configurable:true,set(v){stores+=v;}});
    if(pass===600)delete proto.p12;
    const o=Object.create(proto);
    fill(o);
    for(const k of names)sum+=o[k]||0;
  }
  return [stores,sum];
}

function lateNames() {
  let hits=0;
  const form=document.createElement('form');
  form.name='lateProbe';
  for(let i=0;i<800;i++){
    if(i===300)document.body.appendChild(form);
    if(i===600)form.remove();
    if('lateProbe' in document)hits++;
  }
  return hits;
}

let expected;
for(const [mode,knobs] of [['0',''],['baseline',''],['baseline','heat=1 exit=0 poison=1'],['profile','heat=2 exit=0 poison=1']]){
  const browser=await chromium.launch({executablePath:resolve(process.argv[2]),
    env:{...process.env,BLOOD_JS_JIT:mode,BLOOD_JS_TIER:knobs}});
  try {
    const page=await browser.newPage();
    await page.goto('data:text/html,<body>');
    const cdp=await page.context().newCDPSession(page);
    const stats=()=>cdp.send('Blood.getJitStats');
    const before=await stats();
    assert.deepEqual(await page.evaluate(exercise),exercise());
    assert.equal(await page.evaluate(shortWalks),shortWalks());
    assert.deepEqual(await page.evaluate(projections),projections());
    assert.equal(await page.evaluate(captured),captured());
    assert.deepEqual(await page.evaluate(spilledAdditions),spilledAdditions());
    assert.equal(await page.evaluate(lateNames),300);
    const got=await page.evaluate(fuzz);
    if(mode==='0')expected=got;
    else assert.equal(got,expected);
    const after=await stats();
    if(mode!=='0' && process.argv.includes('--require-native'))assert(after.baselineEntries>before.baselineEntries);
    if(mode==='profile' && process.argv.includes('--require-native')){
      const evaluate=async expression=>{
        const {result,exceptionDetails}=await cdp.send('Runtime.evaluate',{expression,returnByValue:true});
        assert(!exceptionDetails,JSON.stringify(exceptionDetails));
        return result.value;
      };
      // Count the two enumeration opcodes separately. No exit per
      // walk, even with indexes on both objects in the chain.
      const exits=s=>s.baselineSites.filter(r=>r[1]===76 || r[1]===113).reduce((a,r)=>a+r[3],0);
      await evaluate(`
        const proto={2:1, z:1, covered:1}, sample=Object.create(proto);
        sample[5]=1; sample.a=1; sample.covered=1;
        function countKeys(obj,n){
          let total=0;
          while(n-->0)for(let k in obj)total++;
          return total;
        }
        countKeys(sample,200);`);
      const warm=await stats();
      assert.equal(await evaluate('countKeys(sample,1000)'),5000);
      const hot=await stats();
      assert(hot.baselineAttempts>warm.baselineAttempts);
      const misses=exits(hot)-exits(warm);
      assert(misses<10,'enumeration exits: '+misses);
      await cdp.send('HeapProfiler.collectGarbage');
      assert.equal(await evaluate('countKeys(sample,1000)'),5000);
    }
    console.log(mode,knobs,'enumeration and seeded mutations ok');
  } finally {await browser.close();}
}
