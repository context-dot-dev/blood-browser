(()=>{'use strict';function sum(a){return a.reduce(plus,0)}function plus(x,y){return x+y}function each(a,f){return a.map(f)}function deep(a,n){return n?deep(a.map(v=>v+1),n-1):sum(a)}
return()=>{let t=0;for(let k=0;k<200;k++){t+=sum([k,1,2])+each([1,2,3],v=>v*k).length+deep([1,2,3],k%6)}return t}})()
