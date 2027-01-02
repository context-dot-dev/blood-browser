(()=>{
  const sum=(a,...r)=>{let s=a|0;for(let i=0;i<r.length;i++)s=(s+r[i]*(i+1))|0;return s};
  const none=(a,b,...r)=>r.length;
  const keep=(...r)=>r;
  const again=(x,...r)=>sum(x,r[0],r[1],r.length);
  const grow=(...r)=>{r.push(1);r[5]=2;return r};
  const node=(t,p,...kids)=>({t,p:p||null,kids});
  class K{constructor(...r){this.r=r}m(...r){return this.r.length+r.length}}
  return ()=>{let s=0;const held=[];
    for(let i=0;i<400;i++){
      s=(s+sum(i,1,2.5,i)+none(i)+none(1,2)+none(1,2,3)+again(i,2,3)+sum())|0;
      const a=keep(i,'x'+i,{i}),b=keep();if(i%50===0){held.push(a,b)}
      a[0]=7;s=(s+a[0]+a.length+b.length+a[2].i)|0;
      const g=grow(i,2);s=(s+g.length+(g[3]===undefined?1:0)+(3 in g?5:0))|0;
      const n=node('a',null,node('b',{i},i),i,'t');s=(s+n.kids.length+n.kids[0].kids[0])|0;
      const k=new K(1,i);s=(s+k.m(1,2,3)+k.r[1])|0;
    }
    return s+':'+held.map(h=>h.length+String(h[1])+Array.isArray(h)).join();
  }})()
