(()=>{function f(i){const o={a:1,b:2,c:3,d:4};let s='';for(const k in o){s+=k;if(k==='a'&&i%3===1)delete o.c;if(k==='b'&&i%3===2)o.e=5;if(i===211)o[k+k]=1}return s}
return()=>{let s='';for(let i=0;i<300;i++){const r=f(i);if(i%50<4||i===211)s+=r+'|'}return s}})()
