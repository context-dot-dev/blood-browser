(()=>{function P(a,b){this.a=a;this.b=b} P.prototype.s=function(){return this.a+this.b};return ()=>{let s=0;for(let i=0;i<200;i++)s+=new P(i,2).s();return s}})()
