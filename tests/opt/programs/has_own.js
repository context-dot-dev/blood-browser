(()=>{const has=Object.prototype.hasOwnProperty;const os=[{a:1,b:2},{b:3},Object.create({a:1}),[1,2],'str',function(){},Object.create(null,{a:{value:1}})];
return()=>{let n=0,s='';for(let i=0;i<700;i++){const o=os[i<400?i%3:i%7],k=i%2?'a':i%5?'length':'0';const r=has.call(o,k);if(r)n+=i;if(i%7<6&&o.hasOwnProperty(k)!==r)s+='!'}
try{has.call(null,'a')}catch(e){s+=e.name}return s+n}})()
