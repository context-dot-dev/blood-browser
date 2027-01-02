(() => {
  const w=document.body.appendChild(document.createElement('iframe')).contentWindow;
  const p=new w.Array(), q=[], log=[];
  p.x=1; p.y=2; q.y=4; q.x=3;
  function read(o){return o.x+o.y}
  for(let i=0;i<800;i++)if(read(i&1?p:q)!==(i&1?3:7))throw 'foreign';
  delete p.x;
  w.Array.prototype.x=10;
  log.push(read(p),read(q));
  Object.defineProperty(w.Array.prototype,'x',{get(){this.y++;return 20},configurable:true});
  log.push(read(p),read(q),read(p));
  return log.join()
})()
