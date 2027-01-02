(()=>{const o={};for(let i=0;i<20;i++)o['k'+i]=i;function f(x){let n=0,s='';for(const k in x){n=n*3%1009+x[k];s+=k.length}return n+s}
return()=>{let t='';for(let i=0;i<300;i++)t=f(o);return t+Object.keys(o).length}})()
