(()=>{class C extends Object{constructor(){try{return}finally{super()}}}
class D extends Object{constructor(k){try{if(k)return;super()}finally{if(k)super()}}}
return()=>{let n=0;for(let i=0;i<60;i++){if(typeof new C==='object')n++;if(new D(i&1)instanceof D)n+=2}return n}})()
