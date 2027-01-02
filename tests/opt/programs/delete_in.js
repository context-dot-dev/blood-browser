(()=>{class A{};class B extends A{};const os=[new A,new B,{k:1},[],Object.create(null)];
return()=>{let t=0;for(let i=0;i<600;i++){const o=os[i%5];if(o instanceof A)t++;if('k' in o)t+=2;if(delete o.nothing)t+=3;const q={k:1,j:2};if(i%9===0)delete q.k;t+=q.k===undefined?5:q.k;if('k' in q)t+=7}
let s='';try{'a' in 5}catch(e){s=e.name}return s+t}})()
