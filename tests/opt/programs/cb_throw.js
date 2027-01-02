(()=>{const a=[5,4,3,2,1,0];return()=>{let t=0,s='';for(let k=0;k<300;k++){try{a.forEach((v,i)=>{t+=v;if(v===k%9)throw i;if(k===211&&i===2)null.x})}catch(e){t+=typeof e==='number'?e*100:1e6}}
for(const f of[()=>a.map(1),()=>a.forEach(),()=>[].reduce((x,y)=>x),()=>Array.prototype.map.call(null,x=>x)])try{f()}catch(e){s+=e.name}return s+t}})()
