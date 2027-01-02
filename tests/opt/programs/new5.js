(()=>{function L(v,n){this.v=v;this.n=n}return ()=>{let h=null;for(let i=0;i<50;i++)h=new L(i,h);let s=0;for(let p=h;p!==null;p=p.n)s=s*3%1009+p.v;return s}})()
