(()=>{function counter(n0){let n=n0;return {inc:()=>++n,add:(k)=>(n+=k),get:()=>n}}return ()=>{let s=0;for(let i=0;i<300;i++){const c=counter(i);c.inc();c.add(i&7);s=(s+c.get())|0}return s}})()
