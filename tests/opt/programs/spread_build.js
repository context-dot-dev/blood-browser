(()=>{function f(n){const a=[n,...[1,2],n+1];const b=[...a,9];return b.length+b[4]+a[3]}
return()=>{let t=0;for(let i=0;i<500;i++)t+=f(i)+Math.max(...[i,3,4]);return t}})()
