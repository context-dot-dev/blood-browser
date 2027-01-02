(()=>{class A{f(x){return this.k+x}} class B extends A{f(x){return this.k*x}} const a=new A,b=new B;a.k=3;b.k=4;const v=[a,b];return ()=>{let s=0;for(let i=0;i<400;i++)s+=v[i&1].f(i);return s}})()
