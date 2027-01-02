(()=>{const o={m(i){const{slice,at}=Array.prototype;let r='';try{r+=slice(0)}catch(e){r+=e.name}try{r+=at(i)}catch(e){r+=e.name}return r},n(a,b){const k=a+b;const v=[a,b,k].slice(0,'2');const w=[k,a].at('1');return k+v.length+w+k}};
return()=>{let s='',t=0;for(let i=0;i<250;i++){t+=o.n(i,2);const r=o.m(i);if(i%80===0)s+=r+'|'}return s+t}})()
