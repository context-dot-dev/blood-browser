(()=>{const log=[];const p=new Proxy({a:1,b:2},{ownKeys(t){log.push('k');return Reflect.ownKeys(t)},getOwnPropertyDescriptor(t,k){log.push('d'+k);return Reflect.getOwnPropertyDescriptor(t,k)}});
const vs=[[5,6,7],'xy',{b:1,2:3,1:4},null,undefined,9,p,new Uint8Array(3),Object.assign([1],{z:2})];
function keys(o){let s='';for(const k in o)s+=typeof k+k;return s}
return()=>{let s='';log.length=0;for(let i=0;i<360;i++){const r=keys(i<200?{u:1,v:2}:vs[i%9]);if(i>340||i%80===0)s+=r+';'}return s+log.length}})()
