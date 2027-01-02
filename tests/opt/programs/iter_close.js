(()=>{let closed=0;const it=()=>({n:0,[Symbol.iterator](){return this},next(){return{value:this.n++,done:this.n>5}},return(){closed++;return{}}});
function two(x){const[a,b]=x;return a+b}
return()=>{closed=0;let t=0;for(let i=0;i<400;i++){t+=two([i,1]);if(i%50===0)t+=two(it());for(const v of[1,2,3]){if(v===3)break;t+=v}const[p,q=7,...r]=[i,,3,4];t+=q+r.length}return t+closed*1000}})()
