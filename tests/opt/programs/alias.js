(()=>{function P(){this.a=1}return ()=>{let s=0;for(let i=0;i<100;i++){const p=new P(),q=p;p.b=i;q.a=i;s+=p.a+q.b;const r=i&1?p:new P();r.a=5;s+=p.a}return s}})()
