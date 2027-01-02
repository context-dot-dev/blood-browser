(()=>{'use strict';function sum(){let t=0;for(let i=0;i<arguments.length;i++)t+=arguments[i];return t}
function pass(){return sum.apply(null,arguments)+arguments.length}
function wide(a,b){const g=arguments;return(g[0]|0)+(b|0)+g.length}
return()=>{let t=0;for(let i=0;i<500;i++){t+=sum(i,1,2)+sum()+pass(i,i)+wide(i)+wide(1,2,3,4)}const many=Array.from({length:90},(_,i)=>i);for(let i=0;i<40;i++)t+=sum(...many)+pass.apply(null,many);return t}})()
