// Distinct data slots, a displaced hit and a changing receiver.
// Keep side effects observable after a cold miss or a side exit.
(() => {
  const log = [];
  function read(o) { return o.x + o.y }
  function change(o,f) { const x=o.x; f(o); return x+o.y }
  function store(o) { const x=o.x; o.y=30; return x+o.y }
  const a = {x:1,y:2}, b = {v:0,y:8,x:4};
  for(let i=0;i<800;i++) {
    if(read(i%10 ? b : a)!==(i%10 ? 12 : 3)) throw 'order';
    if(change(a,()=>{})!==3) throw 'warm';
    store({x:1,y:2});
  }
  const late={z:1,x:10,y:15};
  for(let i=0;i<900;i++)if(read(late)!==25)throw 'late';
  log.push(change(a,o=>{delete o.y; o.z=41; o.y=7}));
  const proto={y:5}, child=Object.create(proto);
  child.x=4;
  for(let i=0;i<300;i++) if(read(child)!==9)throw 'inherited';
  log.push(change(child,o=>{o.y=11}),change(child,o=>delete o.y));
  Object.defineProperty(proto,'y',{get(){log.push('proto');return 80}});
  log.push(read(child));
  const get={get x(){log.push('get');delete this.y;this.y=22;return 3},y:1};
  const p=new Proxy(a,{get(t,k,r){log.push(k);if(k==='x')t.y++;return Reflect.get(t,k,r)}});
  log.push(read(get),read(p));
  const dict={x:2,y:3};
  for(let i=0;i<600;i++)dict['k'+i]=i;
  for(let i=0;i<300;i++) if(read(dict)!==5)throw 'dict';
  log.push(change(dict,o=>{delete o.y;o.y=24}));
  Object.defineProperty(dict,'y',{get(){return 78}});
  log.push(read(dict));
  const setter={x:9,set y(v){this.x=v;log.push(v)},get y(){return this.x}};
  log.push(store(setter));
  function adjacent(o){return [o.x,o.y,o.x]}
  for(let i=0;i<800;i++) adjacent(a);
  log.push(adjacent(get).join(),adjacent(p).join());
  return log.join('|')
})()
