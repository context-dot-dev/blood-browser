(()=>{function P(a){this.a=a;if(a===77)throw new Error('x');this.b=1}return ()=>{let s=0;for(let i=0;i<100;i++){try{const p=new P(i);s+=p.a+p.b}catch(e){s+=1000}}return s}})()
