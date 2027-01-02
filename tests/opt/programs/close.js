()=>{const f=[];for(let i=0;i<20;i++)f.push(()=>i);let s=0;for(let i=0;i<20;i++)s=s*2+f[i]();return s}
