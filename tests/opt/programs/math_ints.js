(()=>{const v=[0,-0,1,-1,2147483647,-2147483648,0.5,-0.5,1e10,NaN,Infinity,'3',null,undefined];
return()=>{let s='',t=0;for(let i=0;i<700;i++){const a=i<350?i-170:v[i%14],b=i<350?7-i:v[(i*5)%14];const r=[Math.abs(a),Math.min(a,b),Math.max(a,b),Math.floor(a),Math.ceil(a)];
if(i>640||i===170)for(const x of r)s+=Object.is(x,-0)?'-0,':x+',';else t+=r[0]+r[1]+r[2]+r[3]+r[4]}return s+t}})()
