(()=>{const bad=[new Set([1]),{},new WeakMap(),Object.create(new Map())];
function get(m,k){try{return m.get(k)}catch(e){return e.constructor.name}}
return()=>{const m=new Map([[1,'one'],['two',2]]);let s='';for(let i=0;i<300;i++){const r=get(i<250?m:bad[i%4],i%2?1:'two');if(i%50===0||i>250)s+=r+';'}return s}})()
