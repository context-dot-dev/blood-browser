(()=>{function f(a,b,c,d){return a+(b===undefined?10:b)+(c||3)+(d===undefined?1:d)} return ()=>{let s=0;for(let i=0;i<200;i++)s+=f(i)+f(i,1)+f(i,1,2,3);return s}})()
