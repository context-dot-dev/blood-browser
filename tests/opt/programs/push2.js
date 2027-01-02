()=>{const a=Object.freeze([1,2]);let s=0;for(let i=0;i<40;i++){try{a.push(i);s+=1}catch(e){s+=10}}const b=[1.5,,'x'];for(let i=0;i<40;i++)b.push(i/2);return s+b.length+b[20]}
