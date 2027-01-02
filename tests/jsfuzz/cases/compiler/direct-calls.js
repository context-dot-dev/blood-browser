// Feed the same non-tail site a changing environment, then a different
// kind of function. Keep parameters and the arguments object alive.
(() => {
  function run(f, x) { let r = f(x, 2, 3); return r + 1 }
  function method(o, x) { return o.f(x) + 1 }
  function make(k) { return x => k + x }
  const a = make(10), b = make(90), out = [], keep = [];
  function args(x) {
    if (x === 88) keep.push([arguments, () => x]);
    x += arguments[2]; return x + arguments.length
  }
  function defaults(x = 10, ...r) { return x + r.length }
  function boxed(x) { return (this === globalThis ? 1 : this.k) + x }
  function strict(x) { 'use strict'; return (this === undefined ? 1 : this.k) + x }
  const o = {k: 8, f: boxed};
  for (let i=0; i<500; ++i) {
    if (run(i&1?a:b,i) !== (i&1?11:91)+i) throw 'environment';
    if (method(o,i) !== 9+i) throw 'receiver';
  }
  function toNative(f,x){return f(x,2)+1}
  function toProxy(f,x){return f(x,3)+1}
  for(let i=0;i<500;i++){toNative(a,i);toProxy(b,i)}
  out.push(run(a.bind(null,7),8),toNative(Math.max,7),toProxy(new Proxy(b,{}),9));
  o.f = strict; out.push(method(o,11),run(strict,1),run(boxed,1));
  function warm(f) { let a=0; for(let i=0;i<500;i++)a+=f(i,2,3); return a }
  out.push(warm(args));
  keep[0][0][0]=42; out.push(keep[0][1]());
  function rest(x) { const y=defaults(x,3,4); return y+1 }
  for (let i=0;i<500;i++) rest(i);
  out.push(rest(undefined),rest(3));
  function C(x) { if(new.target) return {v:x}; return x }
  function plain(x){ const y=C(x); return y+1 }
  function construct(x){return new C(x).v}
  for(let i=0;i<500;i++) if(plain(i)!==i+1||construct(i)!==i)throw 'construct';
  // A new receiver class at the same INVOKE, with sloppy boxing.
  const rec={f:function(){return this.valueOf()},valueOf(){return 5}};
  function invoke(x){return x.f()+1}
  for(let i=0;i<500;i++)invoke(rec);
  Number.prototype.f=rec.f;
  try {out.push(invoke(37),invoke(rec))}finally{delete Number.prototype.f}
  function init(a,b,c){var u,v;return [a,b,c,u,v,arguments.length].join(':')}
  function normal(x){return init(x,2,3)+'!'}
  for(let i=0;i<500;i++)normal(i);
  out.push(normal(1),init(1),init(1,2,3,4));
  function tdz(a=b,b=2){return a+b}
  function testTDZ(x){return tdz(x)+1}
  for(let i=0;i<500;i++)testTDZ(i);
  try{testTDZ(undefined)}catch(e){out.push(e.name)}
  let count=0;
  function inner(x) { try { if(x===800)throw x; return x } finally { count++ } }
  function outer(x) { try { return inner(x)+1 } catch(e) { return -e } finally { count++ } }
  for(let i=0;i<900;i++)if(outer(i)!==(i===800?-800:i+1)) throw 'unwind';
  function tail(x){'use strict';return x===0?8:tail(x-1)}
  out.push(count,run(tail,200));
  return out.join()
})()
