// Some conditional jumps have other predecessors; on some outgoing
// edges the boolean itself is live. Include a backedge and an exit
// from comparison/coercion under finally.
(() => {
  let k=0, caught=0;
  const obj={valueOf(){k++;return 3}}, bad={valueOf(){throw 1}};
  function t(x,y,z) {
    const log=[];
    const b=x===y;
    if(b) log.push('eq');
    log.push(b, x!==y || z, x===y && z, !x || z, !!x && z);
    log.push(typeof x === 'number' && y,typeof x!='object'||z, typeof x);
    let flag=true;
    if((flag = !x) && z)log.push('true');
    log.push(flag);
    try { if(x<y || x>=y)log.push('ordered'); else log.push('unordered') }
    catch(e){caught++} finally {k++}
    let q;try{q=(z?x==y:y===x)}catch(e){caught++}
    if(q) log.push(q);
    return log.join()
  }
  function u(x,b){let y;if(b)y=!x;else y=x;if(y)return y;return -1}
  function v(x) {let i=0;do{i++}while(!(i>x));return i}
  function w(x){return (Array.isArray(x)||x===null) && typeof x==='object'}
  function a(x) {return typeof x === 'function' || typeof x === 'undefined'}
  let n=0;
  for(let i=0;i<800;i++){
    n+=t(i,i&7,i&1).length;
    n+=v(i&7)+!!u(i,i&1)+w([])+a(u)
  }
  const r=Proxy.revocable([],{});r.revoke();
  let threw=false;
  try { w(r.proxy) } catch(e){threw=e instanceof TypeError}
  const out=[n,threw];
  for(const x of [0,-0,NaN,null,undefined,true,false,'','1',2,3n,{},obj,bad,Symbol(),u]) {
    out.push(t(x,3,7),u(x,true),w(x),a(x));
  }
  out.push(caught,k);
  return out.join('|')
})()
