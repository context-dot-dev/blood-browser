(()=>{function f(x){try{if(x>5)throw new TypeError('a');return x}catch(e){return e.name.length}}
return ()=>{let s=0;for(let i=0;i<10;i++)s+=f(i);return s}})()
