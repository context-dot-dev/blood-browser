(()=>{const os=[{a:1,b:2,c:3},{x:1},{},{a:1,z:4},Object.create({p:7,q:8},{own:{value:1,enumerable:true},hid:{value:2}})];
function walk(o){let s='',n=0;for(const k in o){s+=k+':';n+=typeof o[k]==='number'?o[k]:0}return s+n}
return()=>{let s='';for(let i=0;i<400;i++){const r=walk(os[i%5]);if(i%97<5)s+=r+';'}return s}})()
