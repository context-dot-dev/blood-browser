// One call instruction, progressively different Funcs. Exercise each
// arm both before and after the successor was encountered, and re-enter
// the same site from the callee (including across a finally).
(() => {
  const events = [], keep = [];
  function invoke(f, x) {
    try { return f(x, 6, 8) + 1 }
    catch (e) { return e === "stop" ? -5 : -8 }
  }
  function factory(k) {
    return function a(x) {
      if (x === 500) keep.push([arguments, () => x]);
      return x === 601 ? invoke(b, 502) : (x += k);
    }
  }
  const a = factory(2), same = factory(20);
  function b(x, y=4, ...rest) {
    return x === 502 ? invoke(c, 503) : x + y + rest[0] + (this === globalThis);
  }
  function c(x) {
    try {
      if (x === 503) return invoke(d, 1);
      if (x === 504) throw "stop";
      return this === globalThis ? x - 1 : 7
    } finally { if (x >= 503) events.push(x) }
  }
  function d(x) { return x * 2 }
  for (const f of [a,b,c]) {
    for(let i=0;i<500;i++) invoke(f,i);
    events.push(invoke(a,1),invoke(same,1),invoke(f,8))
  }
  events.push(invoke(a,500));
  keep[0][0][0] = 77;
  events.push(keep[0][1](),invoke(c,504),invoke(a,601));
  for (let i=0;i<500;i++) invoke([a,b,c,d][i&3], i);
  events.push(invoke(d,3),invoke(Math.max,3),invoke(a.bind(null,7),3));

  // The method site uses a separate argument source. Use a strict
  // function, a sloppy one and an arrow with a lexical receiver.
  function method(o,x){return o.f(x)+1}
  function strict(x){'use strict';return this.k + x}
  function sloppy(x){return this.k * x}
  const owner={k:7,make(){return x=>this.k-x}}, o={k:3};
  for (const f of [strict,sloppy,owner.make()]) {
    o.f=f;
    for(let i=0;i<500;i++)method(o,i);
    events.push(method(o,12));
  }
  o.f = new Proxy(strict, {});
  events.push(method(o,4));
  // Independent sites so each parameter/receiver shape is used in
  // every position, not just at an already generic site.
  const calls = [
    function first(f,x) { try { return f(x,6,8)+1 } catch(e) { return e } },
    function second(f,x) { try { return f(x,6,8)+2 } catch(e) { return e } },
    function third(f,x) { try { return f(x,6,8)+3 } catch(e) { return e } }
  ];
  const methods = [(o,x)=>o.f(x)+1, (o,x)=>o.f(x)+2, (o,x)=>o.f(x)+3];
  const plain=[a,b,c], receivers=[strict,sloppy,owner.make()];
  for (let k=0;k<3;k++) {
    const call=calls[k], get=methods[k];
    for(let arm=0;arm<3;arm++) {
      const t=(k+arm)%3;
      o.f=receivers[t];
      for(let i=0;i<500;i++){ call(plain[t],i); get(o,i) }
      events.push(call(plain[t],8),get(o,3));
    }
    events.push(call(a,500),call(same,1),call(b,2),call(c,504));
    const [args,read]=keep[keep.length-1];
    args[0]=100+k;
    events.push(read(),call(k?Math.max:a.bind(null,9),4),call(a,2));
    o.f=new Proxy(strict,{});
    events.push(get(o,4));
  }
  return events.join();
})()
