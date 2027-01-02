(()=>{function fill(a,n){for(let i=0;i<n;i++)a.push(i);return a}
class Sub extends Array{}
return()=>{let s='',seen=[];for(let i=0;i<60;i++)s=fill([],40).length;
s+=fill(new Sub,5).length+fill(Array.prototype,3).length+Array.prototype.length;Array.prototype.length=0;
const o=Object.prototype;Object.defineProperty(o,'7',{set(v){seen.push(v)},get(){return 'got'},configurable:true});
try{const b=[];for(let i=0;i<20;i++){try{b.push(i)}catch(e){s+=e.name}}s+=b.length+','+b[7]+','+b[8]+','+seen.length}finally{delete o[7]}
const c={__proto__:null};Object.setPrototypeOf(Array.prototype,c);try{s+=fill([],9).length}finally{Object.setPrototypeOf(Array.prototype,o)}
return s+fill([1],300).length}})()
