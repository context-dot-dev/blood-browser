(()=>{function f(o){var k='none';for(k in o){}return k}
function g(o){var last;for(var k in o){last=o[k];o=last}return k+String(last)}
function h(o){const t={};for(t.k in o){t[t.k]=o[t.k]}return JSON.stringify(t)}
return()=>{let s='';for(let i=0;i<260;i++){const r=f(i%7?{a:1,b:i}:{})+g({q:i,r:2})+h({m:1,n:2});if(i%60<3)s+=r+','}return s}})()
