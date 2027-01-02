(()=>{const vs=[0,-0,NaN,1,1.0,'a','a',[],{},null,undefined,10n,10n,new Proxy([],{})];const r=Proxy.revocable([],{});r.revoke();
return()=>{let n=0,s='';for(let i=0;i<800;i++){const a=vs[i%14],b=vs[(i*3)%14];if(Object.is(a,b))n+=i;if(Array.isArray(a))n+=3}
try{Array.isArray(r.proxy)}catch(e){s=e.name}return s+n}})()
