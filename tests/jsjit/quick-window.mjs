// node tests/jsjit/quick-window.mjs BIN [--require-native]
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {resolve} from 'node:path';
const {chromium} = createRequire(new URL('../cdp/package.json', import.meta.url))('playwright-core');
const required = process.argv.includes('--require-native');
const binary=resolve(process.argv[2]);
function exercise() {
  let converted=0, errors=0, total=0;
  const object={valueOf(){ converted++; return 65; }};
  const bad={valueOf(){ converted++; throw 'forced'; }};
  const samples=[0,255,1,65,65536+66,-65533,256,55357,-1,42.7,NaN,null,'89',object,bad];
  const values=[];
  function apply(f,v){return f(v);}
  for(const x of samples){
    try { values.push(apply(String.fromCharCode,x).charCodeAt(0)); }
    catch(e){if(e!=='forced')throw e;errors++;}
  }
  for(const x of [-1,0,-0,1,4,2,9,1.25,Infinity,NaN,object,bad]){
    try { const v=apply(Math.sqrt,x); values.push(Object.is(v,-0)?'-0':String(v)); }
    catch(e){if(e!=='forced')throw e;errors++;}
  }
  let f=String.fromCharCode;
  const o={fn:f};
  const wrapped=new Proxy(f,{apply(target,receiver,args){converted++;return Reflect.apply(target,receiver,args)+'!';}});
  for(let i=0;i<2000;i++){
    if(i===500) o.fn=f.bind(null);
    if(i===1000)o.fn=wrapped;
    if(i===1500)o.fn=x=>String(x);
    total+=o.fn(i&255).length;
  }
  function roots(fn){
    const inputs=[-1,-0,0,9,2,1.25,Infinity,NaN];
    let count=0;
    for(let i=0;i<5000;i++){
      const v=fn(inputs[i&7]);
      if(v!==v)count++;
      if(Object.is(v,-0))count+=2;
      if(v===3)count+=4;
    }
    return count;
  }
  return [total,converted,errors,values,roots(Math.sqrt)];
}
function copies(){
  const sym=Symbol('own'), log=[];
  const data={first:9,[sym]:2,get a(){log.push('get');return 3},drop:1};
  delete data.drop;
  Object.defineProperty(data,'hidden',{value:4});
  const all=Object.getOwnPropertyDescriptors(data);
  const out=Object.defineProperties({},all);
  const keys=Object.getOwnPropertyNames(out);
  const syms=Object.getOwnPropertySymbols(out);
  log.push(out.a,out[sym]);
  const desc={enumerable:true,configurable:true,value:12,writable:false};
  const inherited=Object.create({get get(){log.push('inherited');return undefined}});
  Object.assign(inherited,desc);
  const dst={};
  try{Object.defineProperties(dst,{a:desc,b:inherited})}catch(e){log.push(e.name)}
  const wrapped=new Proxy(desc,{
    has:(o,k)=>{log.push('h:'+k);return k in o},
    get:(o,k)=>{log.push('g:'+k);return o[k]}
  });
  Object.defineProperty(dst,'x',wrapped);
  try{Object.assign(dst,{x:1})}catch(e){log.push(e.name)}
  const src={a:1,b:2};
  const target={set a(v){log.push(v);src.b=5}};
  Object.assign(target,src);
  const indexed={z:1,12:1,2:2};
  let sum=0;
  for(let i=0;i<500;i++){
    const obj=Object.assign({},src,{[sym]:i});
    const copy=Object.defineProperties({},Object.getOwnPropertyDescriptors(obj));
    sum+=copy[sym]+copy.b;
  }
  // An absence or transition learned before this setter was
  // installed is invalid afterwards, even with the same own shape.
  const proto={};
  let intercepted=0;
  function change(key) {
    for(let i=0;i<4000;i++){
      if(i===2000)Object.defineProperty(proto,key,{set(v){intercepted+=v}});
      const fresh=Object.create(proto);
      if(key in fresh)sum++;
      fresh[key]=1;
      if(fresh[key]===1)sum++;
    }
  }
  change('field');
  return [sum,intercepted,keys,syms[0]===sym,Object.keys(all.a),Object.keys(dst),
    dst.x,target.b,Object.getOwnPropertyNames(indexed),log];
}
for(const [mode,tuning] of [['0',''],['baseline',''],['baseline','heat=1 exit=0 poison=1'],['profile','heat=4 exit=0 poison=1']]){
 const b=await chromium.launch({executablePath:binary,env:{...process.env,BLOOD_JS_JIT:mode,BLOOD_JS_TIER:tuning}});
 try{
  const p=await b.newPage();
  const cdp=await p.context().newCDPSession(p);
  assert.deepEqual(await p.evaluate(exercise),exercise());
  assert.deepEqual(await p.evaluate(copies),copies());
  const a=await cdp.send('Blood.getJitStats');
  const answer=await p.evaluate(()=>{
    const fns=[String.fromCharCode,Math.sqrt,Math.abs];
    // Load through mutable storage, not a syntactically known call.
    function use(index,count) {
      let sum=0;
      for(let i=0;i<count;i++){
        const f=fns[index];
        const v=f(i&127);
        if(v!==undefined)sum++;
      }
      return sum;
    }
    return use(0,20000);
  });
  const z=await cdp.send('Blood.getJitStats');
  assert.equal(answer,20000);
  const entries = z.baselineEntries - a.baselineEntries;
  if (mode === '0') assert.equal(entries, 0);
  else if (required) assert(entries > 0, mode + ': no compiled entry');
  if(mode==='profile'&&(required||z.baselineEntries)){
    const exits=z.baselineCallExits-a.baselineCallExits;
    assert(z.baselineEntries>a.baselineEntries);
    console.log('late-bound call exits',exits);
    if(required) assert(exits<1000);
  }
  console.log(mode,tuning,'ok');
 }finally{await b.close()}
}
