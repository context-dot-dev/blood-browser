(()=>{function add(v){this.n+=v}function sloppy(v){return typeof this+(this===globalThis)}const a=[1,2,3,4];
return()=>{const o={n:0};let s='';for(let i=0;i<200;i++){a.forEach(add,o);if(i%50===0)s+=a.map(sloppy)+a.map(sloppy,5)}
return s+o.n+a.map(function(){'use strict';return typeof this}).join()}})()
